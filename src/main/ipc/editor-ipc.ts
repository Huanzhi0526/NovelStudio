import { BrowserWindow, ipcMain } from "electron";
import type {
  BookIndexData,
  BookPreferences,
  BookWritingStats,
  ExpansionGenerateRequest,
  ExpansionGenerateResponse,
  ExpansionStreamEvent,
  ExpansionSyntaxOptions,
  IpcResult,
  ResolvedMaterial
} from "../../shared/types";
import { BookConfigValidationError } from "../book/book-config-schema";
import {
  buildBookIndex,
  listBookMaterialsList,
  resolveBookExpansionMaterials
} from "../book/book-index";
import { SandboxError } from "../book/book-sandbox-fs";
import { VaultBookAdapter } from "../book/vault-book-adapter";
import { listWorkspaceBooks, resolveExistingDir } from "../book/workspace-scope";
import { getBookWritingStats } from "../book/writing-stats";
import {
  cancelExpansionGeneration,
  ExpansionContractError,
  runExpansionGeneration
} from "../llm/expansion-contract";
import type { KnowledgeBaseStore } from "../reference/kb-mount-manager";
import { samePathString } from "../utils/path-utils";
import type { AppSettingsStore } from "../workspace/app-settings-store";
import { assertTrustedIpcSender } from "./ipc-guard";
import { assertStoredDirUnredirected } from "./workspace-request-helpers";

export interface AuthorizedBookScopeDeps {
  getMainWindow?: () => BrowserWindow | null;
  getWorkspaceRootForSender: (senderId: number) => string | null;
  getBoundBookRootForSender?: (senderId: number) => string | null;
}

export interface EditorIpcDeps extends AuthorizedBookScopeDeps {
  statsDir: string;
  settingsStore?: AppSettingsStore;
  kbStore?: KnowledgeBaseStore | null;
  sendExpansionChunkToSender?: (senderId: number, event: ExpansionStreamEvent) => void;
}

export interface BookScopePayload {
  bookId?: string;
  bookRoot?: string;
}

function toIpcError<T>(err: unknown): IpcResult<T> {
  if (
    err instanceof SandboxError ||
    err instanceof BookConfigValidationError ||
    err instanceof ExpansionContractError
  ) {
    return { ok: false, error: err.message, code: err.code };
  }
  if (err instanceof Error) {
    const maybeCode = "code" in err && typeof err.code === "string" ? err.code : undefined;
    return { ok: false, error: err.message, ...(maybeCode ? { code: maybeCode } : {}) };
  }
  return { ok: false, error: String(err) };
}

export function wrapIpc<T>(fn: () => T | Promise<T>): Promise<IpcResult<T>> {
  return Promise.resolve()
    .then(fn)
    .then((data): IpcResult<T> => ({ ok: true, data }))
    .catch((err) => toIpcError<T>(err));
}

export function resolveScopedBook(
  getActiveRoot: () => string | null,
  payload?: BookScopePayload
): {
  workspaceRoot: string;
  bookRoot: string;
  bookId: string;
  mode: "vault" | "single-book";
  vaultDir: string | null;
} {
  const active = getActiveRoot();
  if (!active) {
    throw new SandboxError("NO_WORKSPACE_OPEN", "请先打开一个小说工作区文件夹");
  }
  const workspaceRoot = resolveExistingDir(active, "工作区根目录");
  const { mode, books } = listWorkspaceBooks(workspaceRoot);
  const requestedBookId = payload?.bookId?.trim() || "";
  const requestedBookRootRaw = payload?.bookRoot?.trim() || "";
  const requestedBookRoot = requestedBookRootRaw
    ? resolveExistingDir(requestedBookRootRaw, "作品根目录")
    : null;

  if (mode === "single-book") {
    if (requestedBookId && requestedBookId !== ".") {
      throw new SandboxError("BOOK_NOT_FOUND", `单书工作区不存在作品标识: ${requestedBookId}`);
    }
    if (requestedBookRoot && !samePathString(requestedBookRoot, workspaceRoot)) {
      throw new SandboxError("PATH_TRAVERSAL", "单书模式下作品目录必须为当前工作区根目录");
    }
    return {
      workspaceRoot,
      bookRoot: workspaceRoot,
      bookId: ".",
      mode,
      vaultDir: null
    };
  }

  let matched =
    requestedBookId && requestedBookId !== "."
      ? books.find((b) => b.id === requestedBookId)
      : undefined;

  if (requestedBookId && requestedBookId !== "." && !matched) {
    throw new SandboxError("BOOK_NOT_FOUND", `当前工作区不存在合法作品: ${requestedBookId}`);
  }

  if (requestedBookRoot) {
    const byRoot = books.find((b) => samePathString(b.bookRoot, requestedBookRoot));
    if (!byRoot) {
      throw new SandboxError("PATH_TRAVERSAL", "作品目录必须为当前书库中已注册的顶层作品目录");
    }
    if (matched && !samePathString(matched.bookRoot, byRoot.bookRoot)) {
      throw new SandboxError("PATH_TRAVERSAL", "传入的 bookId 与 bookRoot 不匹配");
    }
    matched = byRoot;
  }

  if (!matched) {
    throw new SandboxError("NO_BOOK_SELECTED", "当前多书总书库尚未选择具体作品目录");
  }

  return {
    workspaceRoot,
    bookRoot: matched.bookRoot,
    bookId: matched.id,
    mode,
    vaultDir: workspaceRoot
  };
}

export function resolveAuthorizedScopedBook(
  deps: AuthorizedBookScopeDeps,
  senderId: number,
  payload?: BookScopePayload
) {
  const boundBook = deps.getBoundBookRootForSender?.(senderId) ?? null;
  if (!boundBook && deps.getMainWindow) {
    const mainWin = deps.getMainWindow();
    if (!mainWin || mainWin.isDestroyed() || mainWin.webContents.id !== senderId) {
      throw new SandboxError("FORBIDDEN_BOOK_SCOPE", "未绑定作品的副窗口禁止访问作品数据");
    }
  }
  const scoped = resolveScopedBook(() => deps.getWorkspaceRootForSender(senderId), payload);
  if (boundBook) {
    const verifiedBound = assertStoredDirUnredirected(boundBook, "作品根目录");
    if (!samePathString(scoped.bookRoot, verifiedBound)) {
      throw new SandboxError("FORBIDDEN_BOOK_SCOPE", "副窗口仅允许访问其绑定的作品数据");
    }
  }
  return scoped;
}

export function registerEditorIpcHandlers(deps: EditorIpcDeps): void {
  const activeExpansionByRequestId = new Map<string, { senderId: number; token: symbol }>();
  ipcMain.handle(
    "book:getIndex",
    (event, payload: BookScopePayload): Promise<IpcResult<BookIndexData>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const scoped = resolveAuthorizedScopedBook(deps, event.sender.id, payload);
        const ep = deps.settingsStore?.load().expansionPrefs;
        const expansionOptions: ExpansionSyntaxOptions = ep
          ? { syntax: ep.syntax, prefix: ep.prefix }
          : { syntax: "double", prefix: "AI" };
        return buildBookIndex(scoped.workspaceRoot, scoped.bookRoot, scoped.mode, scoped.bookId, {
          expansionOptions
        });
      })
  );

  ipcMain.handle(
    "book:getWritingStats",
    (event, payload: BookScopePayload): Promise<IpcResult<BookWritingStats>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const scoped = resolveAuthorizedScopedBook(deps, event.sender.id, payload);
        return getBookWritingStats({
          workspaceRoot: scoped.workspaceRoot,
          bookRoot: scoped.bookRoot,
          bookId: scoped.bookId,
          statsDir: deps.statsDir
        });
      })
  );

  ipcMain.handle(
    "book:getPrefs",
    (event, payload: BookScopePayload): Promise<IpcResult<BookPreferences>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const scoped = resolveAuthorizedScopedBook(deps, event.sender.id, payload);
        const adapter = new VaultBookAdapter({
          bookRoot: scoped.bookRoot,
          vaultDir: scoped.vaultDir
        });
        return adapter.readBookPrefs();
      })
  );

  ipcMain.handle(
    "book:savePrefs",
    (
      event,
      payload: BookScopePayload & { prefs: BookPreferences }
    ): Promise<IpcResult<BookPreferences>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const scoped = resolveAuthorizedScopedBook(deps, event.sender.id, payload);
        const adapter = new VaultBookAdapter({
          bookRoot: scoped.bookRoot,
          vaultDir: scoped.vaultDir
        });
        const existing = adapter.readBookPrefs();
        const incoming = payload?.prefs;
        if (!incoming || typeof incoming !== "object") {
          throw new BookConfigValidationError("INVALID_BOOK_PREFS_SCHEMA", "prefs payload must be an object");
        }
        const whitelistedPrefs: BookPreferences = {
          version: 1,
          dailyWordGoal: incoming.dailyWordGoal,
          firstLineIndent: incoming.firstLineIndent,
          entityHighlightEnabled: incoming.entityHighlightEnabled,
          typewriterMode: incoming.typewriterMode,
          ...(incoming.theme !== undefined
            ? { theme: incoming.theme }
            : existing.theme
              ? { theme: existing.theme }
              : {}),
          ...(incoming.coverPresetId !== undefined
            ? { coverPresetId: incoming.coverPresetId }
            : existing.coverPresetId
              ? { coverPresetId: existing.coverPresetId }
              : {})
        };
        adapter.writeBookPrefs(whitelistedPrefs);
        return adapter.readBookPrefs();
      })
  );

  ipcMain.handle(
    "book:resolveExpansionMaterials",
    (
      event,
      payload: BookScopePayload & {
        prompt: string;
        before: string;
        after: string;
        maxTotalChars?: number;
        maxNoteChars?: number;
        maxNotes?: number;
      }
    ): Promise<IpcResult<ResolvedMaterial[]>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const scoped = resolveAuthorizedScopedBook(deps, event.sender.id, payload);
        return resolveBookExpansionMaterials(scoped.workspaceRoot, scoped.bookRoot, {
          prompt: payload?.prompt ?? "",
          before: payload?.before ?? "",
          after: payload?.after ?? "",
          maxTotalChars: payload?.maxTotalChars,
          maxNoteChars: payload?.maxNoteChars,
          maxNotes: payload?.maxNotes
        });
      })
  );

  ipcMain.handle(
    "book:listAllMaterials",
    (event, payload: BookScopePayload): Promise<IpcResult<ResolvedMaterial[]>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const scoped = resolveAuthorizedScopedBook(deps, event.sender.id, payload);
        return listBookMaterialsList(scoped.workspaceRoot, scoped.bookRoot);
      })
  );

  ipcMain.handle(
    "expansion:generate",
    (event, payload: ExpansionGenerateRequest): Promise<IpcResult<ExpansionGenerateResponse>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        // Never trust renderer-supplied "写作技巧卡" content; always resolve kbCardDocIds in main with book scope enforcement
        const sanitizedBookMaterials = (Array.isArray(payload?.materials) ? payload.materials : []).filter(
          (m) => m?.type !== "写作技巧卡"
        );
        const resolvedKbCards: ExpansionGenerateRequest["materials"] = [];
        const docIds = Array.isArray(payload?.kbCardDocIds)
          ? Array.from(
              new Set(
                payload.kbCardDocIds
                  .filter((id): id is string => typeof id === "string" && id.trim().length > 0 && id.length <= 128)
                  .map((id) => id.trim())
              )
            ).slice(0, 3)
          : [];
        if (docIds.length > 0 && deps.kbStore) {
          const boundBook = deps.getBoundBookRootForSender?.(event.sender.id) ?? null;
          const authorizedBookRoot =
            payload?.bookRoot?.trim() || payload?.bookId?.trim() || boundBook
              ? resolveAuthorizedScopedBook(deps, event.sender.id, {
                  bookRoot: payload?.bookRoot?.trim() || boundBook || undefined,
                  bookId: payload?.bookId?.trim() || undefined
                }).bookRoot
              : null;
          if (!authorizedBookRoot && deps.getMainWindow) {
            const mainWin = deps.getMainWindow();
            if (!mainWin || mainWin.isDestroyed() || mainWin.webContents.id !== event.sender.id) {
              throw new SandboxError("FORBIDDEN_BOOK_SCOPE", "未绑定作品的副窗口禁止读取知识库技巧卡");
            }
          }
          for (const docId of docIds) {
            const doc = deps.kbStore.readDoc(docId, {
              bookKey: authorizedBookRoot,
              enforceBookScope: true
            });
            if (doc.docKind !== "note") continue;
            resolvedKbCards.push({
              type: "写作技巧卡",
              title: `${doc.title} (${doc.mountName})`,
              text: doc.content
            });
          }
        }
        const sender = event.sender;
        const senderId = sender.id;
        const cleanReqId = typeof payload?.requestId === "string" ? payload.requestId.trim() : "";
        if (!cleanReqId) {
          throw new ExpansionContractError("INVALID_REQUEST", "扩写请求缺少有效的 requestId");
        }
        const existing = activeExpansionByRequestId.get(cleanReqId);
        if (existing && existing.senderId !== senderId) {
          throw new SandboxError("FORBIDDEN_WINDOW", "扩写请求标识已被其他窗口占用");
        }
        const reqToken = Symbol("expansion-req");
        activeExpansionByRequestId.set(cleanReqId, { senderId, token: reqToken });
        const sendChunk = (chunkEvent: ExpansionStreamEvent) => {
          if (deps.sendExpansionChunkToSender) {
            deps.sendExpansionChunkToSender(senderId, chunkEvent);
          } else if (!sender.isDestroyed()) {
            sender.send("expansion:chunk", chunkEvent);
          }
        };
        const hasExplicitStylePrompt = typeof payload?.stylePrompt === "string";
        const fallbackStyleRaw = deps.settingsStore?.load().expansionPrefs?.stylePrompt;
        const effectiveStylePrompt = hasExplicitStylePrompt
          ? payload.stylePrompt!.trim().slice(0, 300)
          : typeof fallbackStyleRaw === "string"
            ? fallbackStyleRaw.trim().slice(0, 300)
            : undefined;
        return runExpansionGeneration(
          {
            ...payload,
            requestId: cleanReqId,
            stylePrompt: effectiveStylePrompt,
            materials: [...sanitizedBookMaterials, ...resolvedKbCards]
          },
          sendChunk
        ).finally(() => {
          if (activeExpansionByRequestId.get(cleanReqId)?.token === reqToken) {
            activeExpansionByRequestId.delete(cleanReqId);
          }
        });
      })
  );

  ipcMain.handle(
    "expansion:cancel",
    (event, requestId: string): Promise<IpcResult<{ cancelled: boolean }>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const cleanReqId = typeof requestId === "string" ? requestId.trim() : "";
        if (!cleanReqId) return { cancelled: false };
        const active = activeExpansionByRequestId.get(cleanReqId);
        if (!active) return { cancelled: false };
        const mainWin = deps.getMainWindow?.() ?? null;
        const isMain = Boolean(
          mainWin && !mainWin.isDestroyed() && mainWin.webContents.id === event.sender.id
        );
        if (active.senderId !== event.sender.id && !isMain) {
          throw new SandboxError("FORBIDDEN_WINDOW", "禁止取消其他窗口的扩写请求");
        }
        return cancelExpansionGeneration(cleanReqId);
      })
  );
}

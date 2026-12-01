import { ipcMain } from "electron";
import type {
  BookIndexData,
  BookPreferences,
  BookWritingStats,
  ExpansionGenerateRequest,
  ExpansionGenerateResponse,
  ExpansionStreamEvent,
  IpcResult,
  ResolvedMaterial
} from "../../shared/types";
import { BookConfigValidationError } from "../book/book-config-schema";
import {
  buildBookIndex,
  listBookMaterialsList,
  resolveBookExpansionMaterials,
  resolveBookRootFromSnapshotBook
} from "../book/book-index";
import { isSameOrInside, SandboxError } from "../book/book-sandbox-fs";
import { VaultBookAdapter } from "../book/vault-book-adapter";
import { detectWorkspaceMode, resolveExistingDir } from "../book/workspace-scope";
import { getBookWritingStats } from "../book/writing-stats";
import {
  cancelExpansionGeneration,
  ExpansionContractError,
  runExpansionGeneration
} from "../llm/expansion-contract";
import type { KnowledgeBaseStore } from "../reference/kb-mount-manager";
import { assertTrustedIpcSender } from "./ipc-guard";

export interface EditorIpcDeps {
  getWorkspaceRootForSender: (senderId: number) => string | null;
  statsDir: string;
  kbStore?: KnowledgeBaseStore | null;
  broadcastExpansionChunk?: (event: ExpansionStreamEvent) => void;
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
  const mode = detectWorkspaceMode(workspaceRoot);
  const bookId = payload?.bookId?.trim() || ".";

  let bookRoot: string;
  if (payload?.bookRoot?.trim()) {
    bookRoot = resolveExistingDir(payload.bookRoot.trim(), "作品根目录");
    if (!isSameOrInside(workspaceRoot, bookRoot)) {
      throw new SandboxError("PATH_TRAVERSAL", "作品目录越界，不在当前工作区内");
    }
  } else {
    bookRoot = resolveBookRootFromSnapshotBook(workspaceRoot, bookId);
  }

  if (mode === "vault" && bookRoot === workspaceRoot) {
    throw new SandboxError("NO_BOOK_SELECTED", "当前多书总书库尚未选择具体作品目录");
  }

  return {
    workspaceRoot,
    bookRoot,
    bookId,
    mode,
    vaultDir: mode === "vault" ? workspaceRoot : null
  };
}

export function registerEditorIpcHandlers(deps: EditorIpcDeps): void {
  ipcMain.handle(
    "book:getIndex",
    (event, payload: BookScopePayload): Promise<IpcResult<BookIndexData>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const scoped = resolveScopedBook(() => deps.getWorkspaceRootForSender(event.sender.id), payload);
        return buildBookIndex(scoped.workspaceRoot, scoped.bookRoot, scoped.mode, scoped.bookId);
      })
  );

  ipcMain.handle(
    "book:getWritingStats",
    (event, payload: BookScopePayload): Promise<IpcResult<BookWritingStats>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const scoped = resolveScopedBook(() => deps.getWorkspaceRootForSender(event.sender.id), payload);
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
        const scoped = resolveScopedBook(() => deps.getWorkspaceRootForSender(event.sender.id), payload);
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
        const scoped = resolveScopedBook(() => deps.getWorkspaceRootForSender(event.sender.id), payload);
        const adapter = new VaultBookAdapter({
          bookRoot: scoped.bookRoot,
          vaultDir: scoped.vaultDir
        });
        adapter.writeBookPrefs(payload.prefs);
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
        const scoped = resolveScopedBook(() => deps.getWorkspaceRootForSender(event.sender.id), payload);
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
        const scoped = resolveScopedBook(() => deps.getWorkspaceRootForSender(event.sender.id), payload);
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
          const authorizedBookRoot =
            payload?.bookRoot?.trim() || payload?.bookId?.trim()
              ? resolveScopedBook(() => deps.getWorkspaceRootForSender(event.sender.id), payload).bookRoot
              : null;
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
        return runExpansionGeneration(
          {
            ...payload,
            materials: [...sanitizedBookMaterials, ...resolvedKbCards]
          },
          deps.broadcastExpansionChunk
        );
      })
  );

  ipcMain.handle(
    "expansion:cancel",
    (event, requestId: string): Promise<IpcResult<{ cancelled: boolean }>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        return cancelExpansionGeneration(requestId);
      })
  );
}

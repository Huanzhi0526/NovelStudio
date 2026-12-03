import { BrowserWindow, dialog, ipcMain } from "electron";
import { existsSync, lstatSync } from "node:fs";
import { resolve } from "node:path";
import type {
  IpcResult,
  KbDocKind,
  KbMountStatus,
  KbOverview,
  KbPickMountResult,
  KbReadDocResult,
  KbReadRangeResult,
  KbSearchResult,
  KbTreeResult
} from "../../shared/types";
import { assertSafePathInput, isSameOrInside, SandboxError } from "../book/book-sandbox-fs";
import { resolveExistingDir } from "../book/workspace-scope";
import type { KnowledgeBaseStore } from "../reference/kb-mount-manager";
import type { AppSettingsStore } from "../workspace/app-settings-store";
import { assertRegisteredBookshelfBook } from "../workspace/bookshelf-catalog";
import { wrapIpc } from "./editor-ipc";
import { assertTrustedIpcSender } from "./ipc-guard";

export interface KbIpcDeps {
  kbStore: KnowledgeBaseStore | null;
  settingsStore?: AppSettingsStore;
  getMainWindow: () => BrowserWindow | null;
  getWorkspaceRootForSender: (senderId: number) => string | null;
  getBoundBookRootForSender?: (senderId: number) => string | null;
  onKbChanged?: () => Promise<void> | void;
}

function sameBookRootPath(a: string, b: string): boolean {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export function stripKbOverviewBookScopesForPopout(overview: KbOverview): KbOverview {
  return {
    ...overview,
    mounts: overview.mounts.map((m) => ({
      ...m,
      bookScopes: {}
    }))
  };
}

/**
 * Authorizes an optional bookKey supplied by renderer IPC against the sender's
 * bound popout book root, active workspace root, or (main-window only) registered
 * bookshelf catalog so a renderer cannot spoof or probe another book's KB scope.
 */
export function resolveAuthorizedKbBookKey(
  getWorkspaceRoot: () => string | null,
  raw: unknown,
  options?: {
    allowBookshelfCatalog?: AppSettingsStore | null;
    boundBookRoot?: string | null;
  }
): string | null {
  if (options?.boundBookRoot) {
    const boundRoot = resolveExistingDir(options.boundBookRoot, "绑定作品根目录");
    if (typeof raw !== "string") return boundRoot;
    const trimmed = raw.trim();
    if (!trimmed || trimmed === "__global__") return boundRoot;
    if (trimmed.includes("\0")) {
      throw new SandboxError("INVALID_ARGUMENT", "作品路径无效");
    }
    const requestedBook = resolveExistingDir(trimmed, "作品根目录");
    if (!sameBookRootPath(requestedBook, boundRoot)) {
      throw new SandboxError("PATH_TRAVERSAL", "副窗口仅允许访问所属作品的知识库");
    }
    return boundRoot;
  }

  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "__global__") return null;
  if (trimmed.includes("\0")) {
    throw new SandboxError("INVALID_ARGUMENT", "作品路径无效");
  }
  const active = getWorkspaceRoot();
  if (active) {
    const workspaceRoot = resolveExistingDir(active, "工作区根目录");
    const bookRoot = resolveExistingDir(trimmed, "作品根目录");
    if (isSameOrInside(workspaceRoot, bookRoot)) {
      return bookRoot;
    }
    if (options?.allowBookshelfCatalog) {
      return assertRegisteredBookshelfBook(options.allowBookshelfCatalog, bookRoot);
    }
    throw new SandboxError("PATH_TRAVERSAL", "作品目录越界，不在当前工作区内");
  }
  if (options?.allowBookshelfCatalog) {
    return assertRegisteredBookshelfBook(options.allowBookshelfCatalog, trimmed);
  }
  throw new SandboxError("NO_WORKSPACE_OPEN", "请先打开一个小说工作区文件夹");
}

function sanitizeDocKind(raw: unknown): KbDocKind | undefined {
  return raw === "note" || raw === "long_work" ? raw : undefined;
}

function sanitizePositiveInt(raw: unknown, fallback: number, max: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(1, Math.trunc(raw)));
}

function assertValidId(raw: unknown, label: string): string {
  if (typeof raw !== "string" || !raw.trim() || raw.includes("\0") || raw.length > 128) {
    throw new SandboxError("INVALID_ARGUMENT", `${label}无效`);
  }
  return raw.trim();
}

export function registerKbIpcHandlers(deps: KbIpcDeps): void {
  const requireKbStore = (): KnowledgeBaseStore => {
    if (!deps.kbStore) {
      throw new SandboxError(
        "SERVICE_UNAVAILABLE",
        "本地参考书架索引库初始化失败，请检查数据目录权限后重启应用"
      );
    }
    return deps.kbStore;
  };

  const isMainSender = (senderId: number): boolean => {
    const mainWin = deps.getMainWindow();
    return Boolean(mainWin && !mainWin.isDestroyed() && mainWin.webContents.id === senderId);
  };

  const resolveBookForSender = (senderId: number, rawBookKey: unknown): string | null => {
    const main = isMainSender(senderId);
    const boundBookRoot = main ? null : deps.getBoundBookRootForSender?.(senderId) ?? null;
    return resolveAuthorizedKbBookKey(() => deps.getWorkspaceRootForSender(senderId), rawBookKey, {
      allowBookshelfCatalog: main ? deps.settingsStore ?? null : null,
      boundBookRoot
    });
  };

  const formatOverviewForSender = (senderId: number, overview: KbOverview): KbOverview =>
    isMainSender(senderId) ? overview : stripKbOverviewBookScopesForPopout(overview);

  ipcMain.handle(
    "kb:getOverview",
    (event, bookKey?: string | null): Promise<IpcResult<KbOverview>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const overview = requireKbStore().getOverview(resolveBookForSender(event.sender.id, bookKey));
        return formatOverviewForSender(event.sender.id, overview);
      })
  );

  ipcMain.handle(
    "kb:pickAndAddMount",
    (
      event,
      payload?: {
        bookKey?: string | null;
        rootPath?: string;
        name?: string;
        enabledByDefault?: boolean;
        enableForBook?: boolean;
      }
    ): Promise<IpcResult<KbPickMountResult>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const kbStore = requireKbStore();
        const bookKey = resolveBookForSender(event.sender.id, payload?.bookKey);
        const enableForBook = Boolean(payload?.enableForBook === true && bookKey);
        const parent = deps.getMainWindow();
        let chosenPath = "";

        if (typeof payload?.rootPath === "string" && payload.rootPath.trim()) {
          const rawDropped = payload.rootPath.trim();
          assertSafePathInput(rawDropped, "本地参考书架目录");
          const resolvedDropped = resolve(rawDropped);
          if (!existsSync(resolvedDropped)) {
            throw new SandboxError("DIR_NOT_FOUND", `找不到拖入目录：${rawDropped}`);
          }
          const isSymlink = lstatSync(resolvedDropped).isSymbolicLink();
          const canonicalPath = resolveExistingDir(resolvedDropped, "本地参考书架目录");
          const redirected =
            isSymlink ||
            (process.platform === "win32"
              ? canonicalPath.toLowerCase() !== resolvedDropped.toLowerCase()
              : canonicalPath !== resolvedDropped);

          const confirmOpts: Electron.MessageBoxOptions = {
            type: "question",
            title: "确认挂载参考书架目录",
            message: "确定将此本地文件夹以只读方式挂载到参考书架吗？",
            detail: redirected
              ? `实际目标目录（已解析符号链接/挂载点）：\n${canonicalPath}\n\n仅建立本地只读速查索引，绝不改动原目录内任何文件。`
              : `目标目录：\n${canonicalPath}\n\n仅建立本地只读速查索引，绝不改动原目录内任何文件。`,
            buttons: ["取消", "确认挂载"],
            defaultId: 1,
            cancelId: 0
          };
          const confirmed = parent
            ? await dialog.showMessageBox(parent, confirmOpts)
            : await dialog.showMessageBox(confirmOpts);
          if (confirmed.response !== 1) {
            return { canceled: true, overview: kbStore.getOverview(bookKey) };
          }
          chosenPath = canonicalPath;
        } else {
          const opts: Electron.OpenDialogOptions = {
            title: "挂载本地参考书架文件夹（只读，不改动原目录）",
            properties: ["openDirectory"]
          };
          const picked = parent
            ? await dialog.showOpenDialog(parent, opts)
            : await dialog.showOpenDialog(opts);

          if (picked.canceled || picked.filePaths.length === 0) {
            return { canceled: true, overview: kbStore.getOverview(bookKey) };
          }
          chosenPath = picked.filePaths[0];
        }

        const mount = await kbStore.addMount(
          {
            rootPath: chosenPath,
            name: typeof payload?.name === "string" ? payload.name.trim() || undefined : undefined,
            enabledByDefault: enableForBook
              ? false
              : typeof payload?.enabledByDefault === "boolean"
                ? payload.enabledByDefault
                : false
          },
          { syncNow: true, bookKey, enableForBookKey: enableForBook ? bookKey : null }
        );
        await deps.onKbChanged?.();
        return {
          canceled: false,
          mount,
          overview: kbStore.getOverview(bookKey)
        };
      })
  );

  ipcMain.handle(
    "kb:removeMount",
    (
      event,
      payload: { mountId: string; bookKey?: string | null }
    ): Promise<IpcResult<KbOverview>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const kbStore = requireKbStore();
        const mountId = assertValidId(payload?.mountId, "mountId");
        const bookKey = resolveBookForSender(event.sender.id, payload?.bookKey);
        await kbStore.removeMount(mountId);
        await deps.onKbChanged?.();
        return kbStore.getOverview(bookKey);
      })
  );

  ipcMain.handle(
    "kb:updateMountScope",
    (
      event,
      payload: {
        mountId: string;
        enabledByDefault?: boolean;
        bookKey?: string | null;
        bookEnabled?: boolean | null;
        name?: string;
      }
    ): Promise<IpcResult<KbOverview>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const kbStore = requireKbStore();
        const mountId = assertValidId(payload?.mountId, "mountId");
        const bookKey = resolveBookForSender(event.sender.id, payload?.bookKey);
        const bookEnabled =
          payload?.bookEnabled === null
            ? null
            : typeof payload?.bookEnabled === "boolean"
              ? payload.bookEnabled
              : undefined;
        kbStore.updateMountScope({
          mountId,
          enabledByDefault:
            typeof payload?.enabledByDefault === "boolean" ? payload.enabledByDefault : undefined,
          bookKey,
          bookEnabled,
          name: typeof payload?.name === "string" ? payload.name : undefined
        });
        await deps.onKbChanged?.();
        return kbStore.getOverview(bookKey);
      })
  );

  ipcMain.handle(
    "kb:syncMount",
    (
      event,
      payload: { mountId: string; bookKey?: string | null }
    ): Promise<IpcResult<KbMountStatus>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event);
        const kbStore = requireKbStore();
        const mountId = assertValidId(payload?.mountId, "mountId");
        const bookKey = resolveBookForSender(event.sender.id, payload?.bookKey);
        const status = await kbStore.syncMount(mountId, bookKey);
        await deps.onKbChanged?.();
        return isMainSender(event.sender.id) ? status : { ...status, bookScopes: {} };
      })
  );

  ipcMain.handle(
    "kb:syncAll",
    (event, bookKey?: string | null): Promise<IpcResult<KbOverview>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event);
        const kbStore = requireKbStore();
        const authorizedBookKey = resolveBookForSender(event.sender.id, bookKey);
        const overview = await kbStore.syncAll(authorizedBookKey);
        await deps.onKbChanged?.();
        return formatOverviewForSender(event.sender.id, overview);
      })
  );

  ipcMain.handle(
    "kb:listTree",
    (
      event,
      payload?: {
        bookKey?: string | null;
        mountId?: string;
        folderPrefix?: string;
        docKind?: KbDocKind;
        limit?: number;
      }
    ): Promise<IpcResult<KbTreeResult>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const kbStore = requireKbStore();
        const bookKey = resolveBookForSender(event.sender.id, payload?.bookKey);
        return kbStore.listTree({
          bookKey,
          mountId:
            typeof payload?.mountId === "string" && payload.mountId.trim()
              ? assertValidId(payload.mountId, "mountId")
              : undefined,
          folderPrefix:
            typeof payload?.folderPrefix === "string"
              ? payload.folderPrefix.replace(/[\0\r\n]/g, "").trim()
              : undefined,
          docKind: sanitizeDocKind(payload?.docKind),
          limit: sanitizePositiveInt(payload?.limit, 200, 500)
        });
      })
  );

  ipcMain.handle(
    "kb:search",
    (
      event,
      payload: {
        query: string;
        bookKey?: string | null;
        mountId?: string;
        folderPrefix?: string;
        docKind?: KbDocKind;
        limit?: number;
      }
    ): Promise<IpcResult<KbSearchResult>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const kbStore = requireKbStore();
        const query = typeof payload?.query === "string" ? payload.query.trim() : "";
        if (query.length > 1000) {
          throw new SandboxError("INVALID_ARGUMENT", "检索词过长");
        }
        const bookKey = resolveBookForSender(event.sender.id, payload?.bookKey);
        return kbStore.search(query, {
          bookKey,
          mountId:
            typeof payload?.mountId === "string" && payload.mountId.trim()
              ? assertValidId(payload.mountId, "mountId")
              : undefined,
          folderPrefix:
            typeof payload?.folderPrefix === "string"
              ? payload.folderPrefix.replace(/[\0\r\n]/g, "").trim()
              : undefined,
          docKind: sanitizeDocKind(payload?.docKind),
          limit: sanitizePositiveInt(payload?.limit, 20, 40)
        });
      })
  );

  ipcMain.handle(
    "kb:readDoc",
    (
      event,
      payload: string | { docId: string; bookKey?: string | null }
    ): Promise<IpcResult<KbReadDocResult>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const kbStore = requireKbStore();
        const rawDocId = typeof payload === "string" ? payload : payload?.docId;
        const rawBookKey = typeof payload === "string" ? null : payload?.bookKey;
        const docId = assertValidId(rawDocId, "docId");
        const bookKey = resolveBookForSender(event.sender.id, rawBookKey);
        return kbStore.readDoc(docId, {
          bookKey,
          enforceBookScope: true
        });
      })
  );

  ipcMain.handle(
    "kb:readRange",
    (
      event,
      payload: {
        docId: string;
        bookKey?: string | null;
        startIdx?: number;
        endIdx?: number;
        beforeCount?: number;
        afterCount?: number;
      }
    ): Promise<IpcResult<KbReadRangeResult>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const kbStore = requireKbStore();
        const docId = assertValidId(payload?.docId, "docId");
        const bookKey = resolveBookForSender(event.sender.id, payload?.bookKey);
        return kbStore.readRange(
          docId,
          typeof payload?.startIdx === "number" && Number.isFinite(payload.startIdx)
            ? Math.max(1, Math.trunc(payload.startIdx))
            : undefined,
          typeof payload?.endIdx === "number" && Number.isFinite(payload.endIdx)
            ? Math.max(1, Math.trunc(payload.endIdx))
            : undefined,
          typeof payload?.beforeCount === "number" && Number.isFinite(payload.beforeCount)
            ? Math.max(0, Math.min(40, Math.trunc(payload.beforeCount)))
            : undefined,
          typeof payload?.afterCount === "number" && Number.isFinite(payload.afterCount)
            ? Math.max(0, Math.min(40, Math.trunc(payload.afterCount)))
            : undefined,
          {
            bookKey,
            enforceBookScope: true
          }
        );
      })
  );
}

import { BrowserWindow, dialog, ipcMain } from "electron";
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
import { isSameOrInside, SandboxError } from "../book/book-sandbox-fs";
import { resolveExistingDir } from "../book/workspace-scope";
import type { KnowledgeBaseStore } from "../reference/kb-mount-manager";
import { wrapIpc } from "./editor-ipc";
import { assertTrustedIpcSender } from "./ipc-guard";

export interface KbIpcDeps {
  kbStore: KnowledgeBaseStore;
  getMainWindow: () => BrowserWindow | null;
  getWorkspaceRootForSender: (senderId: number) => string | null;
  onKbChanged?: () => Promise<void> | void;
}

/**
 * Authorizes an optional bookKey supplied by renderer IPC against the sender's
 * active workspace root so a renderer cannot spoof or probe another workspace's book scope.
 */
export function resolveAuthorizedKbBookKey(
  getWorkspaceRoot: () => string | null,
  raw: unknown
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "__global__") return null;
  if (trimmed.includes("\0")) {
    throw new SandboxError("INVALID_ARGUMENT", "作品路径无效");
  }
  const active = getWorkspaceRoot();
  if (!active) {
    throw new SandboxError("NO_WORKSPACE_OPEN", "请先打开一个小说工作区文件夹");
  }
  const workspaceRoot = resolveExistingDir(active, "工作区根目录");
  const bookRoot = resolveExistingDir(trimmed, "作品根目录");
  if (!isSameOrInside(workspaceRoot, bookRoot)) {
    throw new SandboxError("PATH_TRAVERSAL", "作品目录越界，不在当前工作区内");
  }
  return bookRoot;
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
  const resolveBookForSender = (senderId: number, rawBookKey: unknown): string | null =>
    resolveAuthorizedKbBookKey(() => deps.getWorkspaceRootForSender(senderId), rawBookKey);

  ipcMain.handle(
    "kb:getOverview",
    (event, bookKey?: string | null): Promise<IpcResult<KbOverview>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        return deps.kbStore.getOverview(resolveBookForSender(event.sender.id, bookKey));
      })
  );

  ipcMain.handle(
    "kb:pickAndAddMount",
    (
      event,
      payload?: { bookKey?: string | null; name?: string; enabledByDefault?: boolean }
    ): Promise<IpcResult<KbPickMountResult>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps.getMainWindow()
        });
        const bookKey = resolveBookForSender(event.sender.id, payload?.bookKey);
        const parent = deps.getMainWindow();
        const opts: Electron.OpenDialogOptions = {
          title: "挂载本地知识库文件夹（只读，不改动原目录）",
          properties: ["openDirectory"]
        };
        const picked = parent
          ? await dialog.showOpenDialog(parent, opts)
          : await dialog.showOpenDialog(opts);

        if (picked.canceled || picked.filePaths.length === 0) {
          return { canceled: true, overview: deps.kbStore.getOverview(bookKey) };
        }

        const mount = await deps.kbStore.addMount(
          {
            rootPath: picked.filePaths[0],
            name: typeof payload?.name === "string" ? payload.name.trim() || undefined : undefined,
            enabledByDefault:
              typeof payload?.enabledByDefault === "boolean" ? payload.enabledByDefault : true
          },
          { syncNow: true, bookKey }
        );
        await deps.onKbChanged?.();
        return {
          canceled: false,
          mount,
          overview: deps.kbStore.getOverview(bookKey)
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
        assertTrustedIpcSender(event);
        const mountId = assertValidId(payload?.mountId, "mountId");
        const bookKey = resolveBookForSender(event.sender.id, payload?.bookKey);
        await deps.kbStore.removeMount(mountId);
        await deps.onKbChanged?.();
        return deps.kbStore.getOverview(bookKey);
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
        assertTrustedIpcSender(event);
        const mountId = assertValidId(payload?.mountId, "mountId");
        const bookKey = resolveBookForSender(event.sender.id, payload?.bookKey);
        const bookEnabled =
          payload?.bookEnabled === null
            ? null
            : typeof payload?.bookEnabled === "boolean"
              ? payload.bookEnabled
              : undefined;
        deps.kbStore.updateMountScope({
          mountId,
          enabledByDefault:
            typeof payload?.enabledByDefault === "boolean" ? payload.enabledByDefault : undefined,
          bookKey,
          bookEnabled,
          name: typeof payload?.name === "string" ? payload.name : undefined
        });
        await deps.onKbChanged?.();
        return deps.kbStore.getOverview(bookKey);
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
        const mountId = assertValidId(payload?.mountId, "mountId");
        const bookKey = resolveBookForSender(event.sender.id, payload?.bookKey);
        const status = await deps.kbStore.syncMount(mountId, bookKey);
        await deps.onKbChanged?.();
        return status;
      })
  );

  ipcMain.handle(
    "kb:syncAll",
    (event, bookKey?: string | null): Promise<IpcResult<KbOverview>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event);
        const authorizedBookKey = resolveBookForSender(event.sender.id, bookKey);
        const overview = await deps.kbStore.syncAll(authorizedBookKey);
        await deps.onKbChanged?.();
        return overview;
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
        const bookKey = resolveBookForSender(event.sender.id, payload?.bookKey);
        return deps.kbStore.listTree({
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
        const query = typeof payload?.query === "string" ? payload.query.trim() : "";
        if (query.length > 1000) {
          throw new SandboxError("INVALID_ARGUMENT", "检索词过长");
        }
        const bookKey = resolveBookForSender(event.sender.id, payload?.bookKey);
        return deps.kbStore.search(query, {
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
        const rawDocId = typeof payload === "string" ? payload : payload?.docId;
        const rawBookKey = typeof payload === "string" ? null : payload?.bookKey;
        const docId = assertValidId(rawDocId, "docId");
        const bookKey = resolveBookForSender(event.sender.id, rawBookKey);
        return deps.kbStore.readDoc(docId, {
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
        const docId = assertValidId(payload?.docId, "docId");
        const bookKey = resolveBookForSender(event.sender.id, payload?.bookKey);
        return deps.kbStore.readRange(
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

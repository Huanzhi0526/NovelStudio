import { BrowserWindow, dialog, ipcMain } from "electron";
import { realpathSync } from "node:fs";
import { basename, resolve } from "node:path";
import type {
  AppSettings,
  BookContextInfo,
  IpcResult,
  NormalizeChaptersResult,
  ReadWorkspaceFileResult,
  RenameWorkspaceEntryResult,
  ThemeMode,
  WorkspaceChangeEvent,
  WorkspaceSearchMatch,
  WorkspaceSnapshot,
  WriteWorkspaceFileResult
} from "../../shared/types";
import { SandboxError } from "../book/book-sandbox-fs";
import {
  buildWorkspaceSnapshot,
  createDemoVaultWorkspace,
  createWorkspaceFile,
  createWorkspaceFolder,
  deleteWorkspaceEntry,
  normalizeChapterPrefixes,
  readWorkspaceFile,
  renameWorkspaceEntry,
  reorderBookDirectory,
  searchWorkspaceFiles,
  writeWorkspaceFile
} from "../book/workspace-fs";
import { createNewBook, resolveExistingDir } from "../book/workspace-scope";
import { AppSettingsStore } from "../workspace/app-settings-store";
import { WorkspaceFileWatcher } from "../workspace/file-watcher";
import { assertTrustedIpcSender } from "./ipc-guard";

export interface PopoutFileBinding {
  workspaceRoot: string;
  relPath: string;
}

export interface WorkspaceIpcControllerDeps {
  settingsStore: AppSettingsStore;
  getAllWindows: () => BrowserWindow[];
  getMainWindow: () => BrowserWindow | null;
  openPopoutWindow: (workspaceRoot: string, relPath: string, title?: string) => number;
  getPopoutFileBinding?: (senderId: number) => PopoutFileBinding | null;
  onEntryRenamed?: (info: { workspaceRoot: string; oldRelPath: string; newRelPath: string }) => void;
  onChaptersNormalized?: (info: {
    bookRoot: string;
    dirRelPath: string;
    renamed: ReadonlyArray<{ from: string; to: string }>;
  }) => void;
}

function toIpcError<T>(err: unknown): IpcResult<T> {
  if (err instanceof SandboxError) {
    return { ok: false, error: err.message, code: err.code };
  }
  if (err instanceof Error) {
    const maybeCode = "code" in err && typeof err.code === "string" ? err.code : undefined;
    return { ok: false, error: err.message, ...(maybeCode ? { code: maybeCode } : {}) };
  }
  return { ok: false, error: String(err) };
}

function wrapIpc<T>(fn: () => T | Promise<T>): Promise<IpcResult<T>> {
  return Promise.resolve()
    .then(fn)
    .then((data): IpcResult<T> => ({ ok: true, data }))
    .catch((err) => toIpcError<T>(err));
}

export class WorkspaceRuntimeController {
  private activeRoot: string | null = null;
  private watcher: WorkspaceFileWatcher | null = null;
  private readonly recentSelfWrites = new Map<string, number>();
  private readonly deps: WorkspaceIpcControllerDeps;

  constructor(deps: WorkspaceIpcControllerDeps) {
    this.deps = deps;
  }

  private normalizeSelfWriteKey(workspaceRoot: string, relPath: string): string {
    const candidate = resolve(workspaceRoot, ...relPath.split(/[\\/]+/).filter(Boolean));
    let canonical = candidate;
    try {
      canonical = realpathSync(candidate);
    } catch {
      canonical = candidate;
    }
    return process.platform === "win32" ? canonical.toLowerCase() : canonical;
  }

  private recordSelfWrite(workspaceRoot: string, relPath: string): void {
    const now = Date.now();
    for (const [k, exp] of this.recentSelfWrites.entries()) {
      if (exp <= now) this.recentSelfWrites.delete(k);
    }
    this.recentSelfWrites.set(this.normalizeSelfWriteKey(workspaceRoot, relPath), now + 1200);
  }

  private isSuppressedSelfWrite(workspaceRoot: string, ev: WorkspaceChangeEvent): boolean {
    if (ev.type !== "change") return false;
    const now = Date.now();
    const key = this.normalizeSelfWriteKey(workspaceRoot, ev.relPath);
    const exp = this.recentSelfWrites.get(key);
    if (exp === undefined) return false;
    if (exp <= now) {
      this.recentSelfWrites.delete(key);
      return false;
    }
    return true;
  }

  private resolveFileRequestRoot(
    senderId: number,
    relPath: string,
    requestedWorkspaceRoot?: string
  ): string {
    const normalizedRel = String(relPath ?? "")
      .replace(/\\/g, "/")
      .split("/")
      .filter(Boolean)
      .join("/");
    const binding = this.deps.getPopoutFileBinding?.(senderId) ?? null;
    if (binding) {
      const boundRel = binding.relPath
        .replace(/\\/g, "/")
        .split("/")
        .filter(Boolean)
        .join("/");
      if (normalizedRel !== boundRel) {
        throw new SandboxError("FORBIDDEN_PATH", "副窗口仅允许访问绑定的文件");
      }
      if (requestedWorkspaceRoot?.trim()) {
        const reqReal = resolveExistingDir(requestedWorkspaceRoot.trim(), "工作区根目录");
        const boundReal = resolveExistingDir(binding.workspaceRoot, "工作区根目录");
        if (reqReal !== boundReal) {
          throw new SandboxError("STALE_WORKSPACE", "工作区已切换，请求已过期");
        }
      }
      return binding.workspaceRoot;
    }

    const active = this.requireActiveRoot();
    if (requestedWorkspaceRoot?.trim()) {
      const reqReal = resolveExistingDir(requestedWorkspaceRoot.trim(), "工作区根目录");
      if (reqReal !== active) {
        throw new SandboxError("STALE_WORKSPACE", "工作区已切换，请求已过期");
      }
    }
    return active;
  }

  getActiveRoot(): string | null {
    return this.activeRoot;
  }

  private broadcast(channel: string, payload: unknown): void {
    for (const win of this.deps.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send(channel, payload);
      }
    }
  }

  private async stopWatcher(): Promise<void> {
    if (this.watcher) {
      const w = this.watcher;
      this.watcher = null;
      await w.close();
    }
  }

  private async openWorkspaceInternal(targetPath: string): Promise<WorkspaceSnapshot> {
    const realRoot = resolveExistingDir(targetPath, "工作区根目录");
    const snapshot = buildWorkspaceSnapshot(realRoot);

    if (this.activeRoot !== realRoot) {
      await this.stopWatcher();
      this.activeRoot = realRoot;
      this.watcher = new WorkspaceFileWatcher(realRoot, (events: WorkspaceChangeEvent[]) => {
        const filtered = events
          .filter((ev) => !this.isSuppressedSelfWrite(realRoot, ev))
          .map((ev) => ({ ...ev, workspaceRoot: realRoot }));
        if (filtered.length > 0) {
          this.broadcast("workspace:changed", filtered);
        }
      });
      this.watcher.start();
    }

    this.deps.settingsStore.recordRecentWorkspace({
      path: snapshot.workspaceRoot,
      name: snapshot.workspaceName,
      mode: snapshot.mode
    });

    return snapshot;
  }

  private requireActiveRoot(): string {
    if (!this.activeRoot) {
      throw new SandboxError("NO_WORKSPACE_OPEN", "请先打开一个小说工作区文件夹");
    }
    return this.activeRoot;
  }

  registerHandlers(): void {
    ipcMain.handle("workspace:getSettings", (event): Promise<IpcResult<AppSettings>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        return this.deps.settingsStore.load();
      })
    );

    ipcMain.handle("workspace:setTheme", (event, theme: ThemeMode): Promise<IpcResult<AppSettings>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const updated = this.deps.settingsStore.setTheme(theme);
        this.broadcast("workspace:themeChanged", updated.theme);
        return updated;
      })
    );

    ipcMain.handle(
      "workspace:pickFolder",
      (event): Promise<IpcResult<{ canceled: boolean; path?: string }>> =>
        wrapIpc(async () => {
          assertTrustedIpcSender(event);
          const parent = this.deps.getMainWindow();
          const result = parent
            ? await dialog.showOpenDialog(parent, {
                title: "选择小说工作区或单书文件夹",
                properties: ["openDirectory", "createDirectory"]
              })
            : await dialog.showOpenDialog({
                title: "选择小说工作区或单书文件夹",
                properties: ["openDirectory", "createDirectory"]
              });
          if (result.canceled || result.filePaths.length === 0) {
            return { canceled: true };
          }
          return { canceled: false, path: result.filePaths[0] };
        })
    );

    ipcMain.handle(
      "workspace:open",
      (event, workspaceRoot?: string): Promise<IpcResult<WorkspaceSnapshot | null>> =>
        wrapIpc(async () => {
          assertTrustedIpcSender(event);
          const target = workspaceRoot?.trim() || this.deps.settingsStore.load().lastWorkspacePath;
          if (!target) return null;
          try {
            return await this.openWorkspaceInternal(target);
          } catch (err) {
            if (!workspaceRoot) {
              this.deps.settingsStore.setLastWorkspacePath(null);
              return null;
            }
            throw err;
          }
        })
    );

    ipcMain.handle(
      "workspace:createDemoVault",
      (event, parentDir?: string): Promise<IpcResult<WorkspaceSnapshot | null>> =>
        wrapIpc(async () => {
          assertTrustedIpcSender(event);
          let targetParent = parentDir?.trim();
          if (!targetParent) {
            const parentWin = this.deps.getMainWindow();
            const picked = parentWin
              ? await dialog.showOpenDialog(parentWin, {
                  title: "选择示例书库存放目录",
                  properties: ["openDirectory", "createDirectory"]
                })
              : await dialog.showOpenDialog({
                  title: "选择示例书库存放目录",
                  properties: ["openDirectory", "createDirectory"]
                });
            if (picked.canceled || picked.filePaths.length === 0) {
              return null;
            }
            targetParent = picked.filePaths[0];
          }
          const demoPath = createDemoVaultWorkspace(targetParent);
          return this.openWorkspaceInternal(demoPath);
        })
    );

    ipcMain.handle("workspace:refresh", (event): Promise<IpcResult<WorkspaceSnapshot | null>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        if (!this.activeRoot) return null;
        return buildWorkspaceSnapshot(this.activeRoot);
      })
    );

    ipcMain.handle("workspace:close", (event): Promise<IpcResult<null>> =>
      wrapIpc(async () => {
        assertTrustedIpcSender(event);
        await this.stopWatcher();
        this.activeRoot = null;
        this.deps.settingsStore.setLastWorkspacePath(null);
        return null;
      })
    );

    ipcMain.handle(
      "workspace:removeRecent",
      (event, targetPath: string): Promise<IpcResult<AppSettings>> =>
        wrapIpc(() => {
          assertTrustedIpcSender(event);
          return this.deps.settingsStore.removeRecentWorkspace(targetPath);
        })
    );

    ipcMain.handle(
      "workspace:createBook",
      (
        event,
        title: string
      ): Promise<IpcResult<{ book: BookContextInfo; snapshot: WorkspaceSnapshot }>> =>
        wrapIpc(() => {
          assertTrustedIpcSender(event);
          const root = this.requireActiveRoot();
          const book = createNewBook(root, title);
          const snapshot = buildWorkspaceSnapshot(root);
          return { book, snapshot };
        })
    );

    ipcMain.handle(
      "workspace:search",
      (event, payload: { query: string; bookId?: string }): Promise<IpcResult<WorkspaceSearchMatch[]>> =>
        wrapIpc(() => {
          assertTrustedIpcSender(event);
          const root = this.requireActiveRoot();
          return searchWorkspaceFiles(root, payload?.query ?? "", payload?.bookId);
        })
    );

    ipcMain.handle(
      "workspace:reorderDirectory",
      (
        event,
        payload: { bookRoot: string; dirRelPath: string; orderedNames: string[] }
      ): Promise<IpcResult<WorkspaceSnapshot>> =>
        wrapIpc(() => {
          assertTrustedIpcSender(event);
          const root = this.requireActiveRoot();
          reorderBookDirectory(root, payload.bookRoot, payload.dirRelPath, payload.orderedNames);
          return buildWorkspaceSnapshot(root);
        })
    );

    ipcMain.handle(
      "workspace:normalizeChapters",
      (
        event,
        payload: { bookRoot: string; dirRelPath: string }
      ): Promise<IpcResult<{ result: NormalizeChaptersResult; snapshot: WorkspaceSnapshot }>> =>
        wrapIpc(() => {
          assertTrustedIpcSender(event);
          const root = this.requireActiveRoot();
          const result = normalizeChapterPrefixes(root, payload.bookRoot, payload.dirRelPath);
          if (result.renamed.length > 0) {
            this.deps.onChaptersNormalized?.({
              bookRoot: payload.bookRoot,
              dirRelPath: result.dirRelPath,
              renamed: result.renamed
            });
          }
          const snapshot = buildWorkspaceSnapshot(root);
          return { result, snapshot };
        })
    );

    ipcMain.handle(
      "file:read",
      (
        event,
        payloadOrRelPath: string | { relPath: string; workspaceRoot?: string }
      ): Promise<IpcResult<ReadWorkspaceFileResult>> =>
        wrapIpc(() => {
          assertTrustedIpcSender(event);
          const relPath =
            typeof payloadOrRelPath === "string" ? payloadOrRelPath : payloadOrRelPath?.relPath;
          const requestedRoot =
            typeof payloadOrRelPath === "string" ? undefined : payloadOrRelPath?.workspaceRoot;
          const root = this.resolveFileRequestRoot(event.sender.id, relPath, requestedRoot);
          return readWorkspaceFile(root, relPath);
        })
    );

    ipcMain.handle(
      "file:write",
      (
        event,
        payload: {
          relPath: string;
          content: string;
          expectedHash?: string;
          workspaceRoot?: string;
        }
      ): Promise<IpcResult<WriteWorkspaceFileResult>> =>
        wrapIpc(() => {
          assertTrustedIpcSender(event);
          const root = this.resolveFileRequestRoot(
            event.sender.id,
            payload.relPath,
            payload.workspaceRoot
          );
          this.recordSelfWrite(root, payload.relPath);
          const res = writeWorkspaceFile(root, payload.relPath, payload.content, {
            expectedHash: payload.expectedHash
          });
          this.recordSelfWrite(root, payload.relPath);
          return res;
        })
    );

    ipcMain.handle(
      "file:create",
      (
        event,
        payload: { relPath: string; content?: string }
      ): Promise<IpcResult<{ relPath: string; snapshot: WorkspaceSnapshot }>> =>
        wrapIpc(() => {
          assertTrustedIpcSender(event);
          const root = this.requireActiveRoot();
          const created = createWorkspaceFile(root, payload.relPath, payload.content);
          return { relPath: created.relPath, snapshot: buildWorkspaceSnapshot(root) };
        })
    );

    ipcMain.handle(
      "file:createFolder",
      (event, relPath: string): Promise<IpcResult<{ relPath: string; scaffolded: boolean; snapshot: WorkspaceSnapshot }>> =>
        wrapIpc(() => {
          assertTrustedIpcSender(event);
          const root = this.requireActiveRoot();
          const created = createWorkspaceFolder(root, relPath);
          return { ...created, snapshot: buildWorkspaceSnapshot(root) };
        })
    );

    ipcMain.handle(
      "file:rename",
      (
        event,
        payload: { relPath: string; newName: string }
      ): Promise<IpcResult<RenameWorkspaceEntryResult & { snapshot: WorkspaceSnapshot }>> =>
        wrapIpc(() => {
          assertTrustedIpcSender(event);
          const root = this.requireActiveRoot();
          const res = renameWorkspaceEntry(root, payload.relPath, payload.newName);
          this.deps.onEntryRenamed?.({
            workspaceRoot: root,
            oldRelPath: res.oldRelPath,
            newRelPath: res.newRelPath
          });
          return { ...res, snapshot: buildWorkspaceSnapshot(root) };
        })
    );

    ipcMain.handle(
      "file:delete",
      (event, relPath: string): Promise<IpcResult<{ relPath: string; snapshot: WorkspaceSnapshot }>> =>
        wrapIpc(() => {
          assertTrustedIpcSender(event);
          const root = this.requireActiveRoot();
          const res = deleteWorkspaceEntry(root, relPath);
          return { relPath: res.relPath, snapshot: buildWorkspaceSnapshot(root) };
        })
    );

    ipcMain.handle(
      "window:openPopout",
      (event, payload: { relPath: string; title?: string }): Promise<IpcResult<{ windowId: number }>> =>
        wrapIpc(() => {
          assertTrustedIpcSender(event);
          const root = this.requireActiveRoot();
          const file = readWorkspaceFile(root, payload.relPath);
          const title = payload.title?.trim() || basename(file.relPath);
          const windowId = this.deps.openPopoutWindow(root, file.relPath, title);
          return { windowId };
        })
    );
  }

  async dispose(): Promise<void> {
    await this.stopWatcher();
  }
}

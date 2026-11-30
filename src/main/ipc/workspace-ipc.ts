import { BrowserWindow, dialog, ipcMain } from "electron";
import { basename } from "node:path";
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

export interface WorkspaceIpcControllerDeps {
  settingsStore: AppSettingsStore;
  getAllWindows: () => BrowserWindow[];
  getMainWindow: () => BrowserWindow | null;
  openPopoutWindow: (relPath: string, title?: string) => number;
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
  private readonly deps: WorkspaceIpcControllerDeps;

  constructor(deps: WorkspaceIpcControllerDeps) {
    this.deps = deps;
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
        this.broadcast("workspace:changed", events);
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
    ipcMain.handle("workspace:getSettings", (): Promise<IpcResult<AppSettings>> =>
      wrapIpc(() => this.deps.settingsStore.load())
    );

    ipcMain.handle("workspace:setTheme", (_event, theme: ThemeMode): Promise<IpcResult<AppSettings>> =>
      wrapIpc(() => {
        const updated = this.deps.settingsStore.setTheme(theme);
        this.broadcast("workspace:themeChanged", updated.theme);
        return updated;
      })
    );

    ipcMain.handle(
      "workspace:pickFolder",
      (): Promise<IpcResult<{ canceled: boolean; path?: string }>> =>
        wrapIpc(async () => {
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
      (_event, workspaceRoot?: string): Promise<IpcResult<WorkspaceSnapshot | null>> =>
        wrapIpc(async () => {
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
      (_event, parentDir?: string): Promise<IpcResult<WorkspaceSnapshot | null>> =>
        wrapIpc(async () => {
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

    ipcMain.handle("workspace:refresh", (): Promise<IpcResult<WorkspaceSnapshot | null>> =>
      wrapIpc(() => {
        if (!this.activeRoot) return null;
        return buildWorkspaceSnapshot(this.activeRoot);
      })
    );

    ipcMain.handle("workspace:close", (): Promise<IpcResult<null>> =>
      wrapIpc(async () => {
        await this.stopWatcher();
        this.activeRoot = null;
        this.deps.settingsStore.setLastWorkspacePath(null);
        return null;
      })
    );

    ipcMain.handle(
      "workspace:removeRecent",
      (_event, targetPath: string): Promise<IpcResult<AppSettings>> =>
        wrapIpc(() => this.deps.settingsStore.removeRecentWorkspace(targetPath))
    );

    ipcMain.handle(
      "workspace:createBook",
      (
        _event,
        title: string
      ): Promise<IpcResult<{ book: BookContextInfo; snapshot: WorkspaceSnapshot }>> =>
        wrapIpc(() => {
          const root = this.requireActiveRoot();
          const book = createNewBook(root, title);
          const snapshot = buildWorkspaceSnapshot(root);
          return { book, snapshot };
        })
    );

    ipcMain.handle(
      "workspace:search",
      (_event, payload: { query: string; bookId?: string }): Promise<IpcResult<WorkspaceSearchMatch[]>> =>
        wrapIpc(() => {
          const root = this.requireActiveRoot();
          return searchWorkspaceFiles(root, payload?.query ?? "", payload?.bookId);
        })
    );

    ipcMain.handle(
      "workspace:reorderDirectory",
      (
        _event,
        payload: { bookRoot: string; dirRelPath: string; orderedNames: string[] }
      ): Promise<IpcResult<WorkspaceSnapshot>> =>
        wrapIpc(() => {
          const root = this.requireActiveRoot();
          reorderBookDirectory(root, payload.bookRoot, payload.dirRelPath, payload.orderedNames);
          return buildWorkspaceSnapshot(root);
        })
    );

    ipcMain.handle(
      "workspace:normalizeChapters",
      (
        _event,
        payload: { bookRoot: string; dirRelPath: string }
      ): Promise<IpcResult<{ result: NormalizeChaptersResult; snapshot: WorkspaceSnapshot }>> =>
        wrapIpc(() => {
          const root = this.requireActiveRoot();
          const result = normalizeChapterPrefixes(root, payload.bookRoot, payload.dirRelPath);
          const snapshot = buildWorkspaceSnapshot(root);
          return { result, snapshot };
        })
    );

    ipcMain.handle("file:read", (_event, relPath: string): Promise<IpcResult<ReadWorkspaceFileResult>> =>
      wrapIpc(() => {
        const root = this.requireActiveRoot();
        return readWorkspaceFile(root, relPath);
      })
    );

    ipcMain.handle(
      "file:write",
      (_event, payload: { relPath: string; content: string }): Promise<IpcResult<WriteWorkspaceFileResult>> =>
        wrapIpc(() => {
          const root = this.requireActiveRoot();
          return writeWorkspaceFile(root, payload.relPath, payload.content);
        })
    );

    ipcMain.handle(
      "file:create",
      (
        _event,
        payload: { relPath: string; content?: string }
      ): Promise<IpcResult<{ relPath: string; snapshot: WorkspaceSnapshot }>> =>
        wrapIpc(() => {
          const root = this.requireActiveRoot();
          const created = createWorkspaceFile(root, payload.relPath, payload.content);
          return { relPath: created.relPath, snapshot: buildWorkspaceSnapshot(root) };
        })
    );

    ipcMain.handle(
      "file:createFolder",
      (_event, relPath: string): Promise<IpcResult<{ relPath: string; scaffolded: boolean; snapshot: WorkspaceSnapshot }>> =>
        wrapIpc(() => {
          const root = this.requireActiveRoot();
          const created = createWorkspaceFolder(root, relPath);
          return { ...created, snapshot: buildWorkspaceSnapshot(root) };
        })
    );

    ipcMain.handle(
      "file:rename",
      (
        _event,
        payload: { relPath: string; newName: string }
      ): Promise<IpcResult<RenameWorkspaceEntryResult & { snapshot: WorkspaceSnapshot }>> =>
        wrapIpc(() => {
          const root = this.requireActiveRoot();
          const res = renameWorkspaceEntry(root, payload.relPath, payload.newName);
          return { ...res, snapshot: buildWorkspaceSnapshot(root) };
        })
    );

    ipcMain.handle(
      "file:delete",
      (_event, relPath: string): Promise<IpcResult<{ relPath: string; snapshot: WorkspaceSnapshot }>> =>
        wrapIpc(() => {
          const root = this.requireActiveRoot();
          const res = deleteWorkspaceEntry(root, relPath);
          return { relPath: res.relPath, snapshot: buildWorkspaceSnapshot(root) };
        })
    );

    ipcMain.handle(
      "window:openPopout",
      (_event, payload: { relPath: string; title?: string }): Promise<IpcResult<{ windowId: number }>> =>
        wrapIpc(() => {
          const root = this.requireActiveRoot();
          const file = readWorkspaceFile(root, payload.relPath);
          const title = payload.title?.trim() || basename(file.relPath);
          const windowId = this.deps.openPopoutWindow(file.relPath, title);
          return { windowId };
        })
    );
  }

  async dispose(): Promise<void> {
    await this.stopWatcher();
  }
}

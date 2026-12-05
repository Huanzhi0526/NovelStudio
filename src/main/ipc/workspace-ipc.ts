import { BrowserWindow, dialog, ipcMain } from "electron";
import type {
  AppSettings, BookContextInfo, IpcResult, NormalizeChaptersResult,
  ThemeMode, WorkspaceChangeEvent, WorkspaceRenamedPair, WorkspaceSearchMatch, WorkspaceSnapshot
} from "../../shared/types";
import { SandboxError } from "../book/book-sandbox-fs";
import {
  buildScopedWorkspaceSnapshot,
  buildWorkspaceSnapshot,
  createDemoVaultWorkspace,
  normalizeChapterPrefixes,
  reorderBookDirectory,
  searchWorkspaceFiles
} from "../book/workspace-fs";
import { createNewBook, resolveExistingDir } from "../book/workspace-scope";
import { sameCanonicalPath } from "../utils/path-utils";
import type { AppSettingsStore } from "../workspace/app-settings-store";
import { resolvePrimaryVaultPath } from "../workspace/bookshelf-roots";
import { seedDemoBookInDefaultPrimaryVault } from "../workspace/default-vault-path";
import { WorkspaceFileWatcher } from "../workspace/file-watcher";
import { registerBookshelfIpcHandlers } from "./bookshelf-ipc";
import { registerFileCrudIpcHandlers } from "./file-crud-ipc";
import { assertTrustedIpcSender } from "./ipc-guard";
import { wrapIpc } from "./ipc-wrap";
import {
  assertStoredDirUnredirected,
  broadcastWorkspaceChangedToWindows,
  buildNormalizedRelPathPairs,
  isPathInsideKnownVault,
  resolveAuthorizedFileAccess,
  WorkspaceSelfWriteTracker,
  type AuthorizedFileTarget,
  type FileAccessMode,
  type PopoutBoardBinding,
  type PopoutFileBinding
} from "./workspace-request-helpers";

export type { FileAccessMode, PopoutBoardBinding, PopoutFileBinding };

export interface WorkspaceIpcControllerDeps {
  settingsStore: AppSettingsStore;
  getAllWindows: () => BrowserWindow[];
  getMainWindow: () => BrowserWindow | null;
  openPopoutWindow: (
    workspaceRoot: string,
    relPath: string,
    title?: string,
    authorizedBookRoot?: string
  ) => number;
  getPopoutFileBinding?: (senderId: number) => PopoutFileBinding | null;
  getPopoutBoardBinding?: (senderId: number) => PopoutBoardBinding | null;
  getBoundPopoutRoot?: (senderId: number) => string | null;
  getBoundBookRootForSender?: (senderId: number) => string | null;
  onEntryRenamed?: (info: { workspaceRoot: string; oldRelPath: string; newRelPath: string }) => void;
  onEntriesBatchRenamed?: (info: { workspaceRoot: string; pairs: WorkspaceRenamedPair[] }) => void;
  onChaptersNormalized?: (info: {
    workspaceRoot: string;
    bookRoot: string;
    dirRelPath: string;
    renamed: ReadonlyArray<{ from: string; to: string }>;
  }) => void;
  onThemeChanged?: (theme: ThemeMode) => void;
  onWorkspaceClosed?: () => Promise<void> | void;
  getProtectedPaths?: () => readonly string[];
  beforeDeleteBook?: (bookRoot: string) => Promise<void> | void;
  afterDeleteBook?: (bookRoot: string) => Promise<void> | void;
  onBookCreatedBindKbs?: (
    bookRoot: string,
    kbMountIds?: string[],
    kbConnectorIds?: string[]
  ) => Promise<void> | void;
}

export class WorkspaceRuntimeController {
  private activeRoot: string | null = null;
  private watcher: WorkspaceFileWatcher | null = null;
  private transitionQueue: Promise<unknown> = Promise.resolve();
  private readonly selfWriteTracker = new WorkspaceSelfWriteTracker();
  private readonly deps: WorkspaceIpcControllerDeps;

  constructor(deps: WorkspaceIpcControllerDeps) {
    this.deps = deps;
  }

  private enqueueTransition<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.transitionQueue.then(fn, fn);
    this.transitionQueue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  private mainOnly() {
    return { requireMainWindow: true, mainWindow: this.deps.getMainWindow() };
  }

  private isMainSender(senderId: number): boolean {
    const mainWin = this.deps.getMainWindow();
    return Boolean(mainWin && !mainWin.isDestroyed() && mainWin.webContents.id === senderId);
  }

  private getPopoutScope(senderId: number): { root: string; bookRoot: string | null } | null {
    const root =
      this.deps.getBoundPopoutRoot?.(senderId) ??
      this.deps.getPopoutFileBinding?.(senderId)?.workspaceRoot ??
      this.deps.getPopoutBoardBinding?.(senderId)?.workspaceRoot ??
      null;
    if (!root) return null;
    const bookRoot =
      this.deps.getBoundBookRootForSender?.(senderId) ??
      this.deps.getPopoutBoardBinding?.(senderId)?.bookRoot ??
      this.deps.getPopoutFileBinding?.(senderId)?.bookRoot ??
      null;
    return { root, bookRoot };
  }

  private assertExpectedActiveRoot(expectedWorkspaceRoot?: string): string {
    const active = this.requireActiveRoot();
    if (expectedWorkspaceRoot?.trim()) {
      const reqReal = resolveExistingDir(expectedWorkspaceRoot.trim(), "工作区根目录");
      if (!sameCanonicalPath(reqReal, active)) {
        throw new SandboxError("STALE_WORKSPACE", "工作区已切换，操作已取消");
      }
    }
    return active;
  }

  private resolveFileRequestAccess(
    senderId: number,
    relPath: string,
    mode: FileAccessMode,
    requestedWorkspaceRoot?: string
  ): AuthorizedFileTarget {
    return resolveAuthorizedFileAccess({
      relPath,
      mode,
      requestedWorkspaceRoot,
      isMainWindow: this.isMainSender(senderId),
      popoutBinding: this.deps.getPopoutFileBinding?.(senderId) ?? null,
      popoutBoardBinding: this.deps.getPopoutBoardBinding?.(senderId) ?? null,
      boundBookRoot: this.deps.getBoundBookRootForSender?.(senderId) ?? null,
      requireActiveRoot: () => this.requireActiveRoot()
    });
  }

  private buildSnapshotForSender(senderId: number, workspaceRoot: string): WorkspaceSnapshot {
    const popoutScope = this.getPopoutScope(senderId);
    if (popoutScope) {
      return buildScopedWorkspaceSnapshot(
        assertStoredDirUnredirected(popoutScope.root, "工作区根目录"),
        popoutScope.bookRoot
      );
    }
    return buildWorkspaceSnapshot(workspaceRoot);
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

  private broadcastWorkspaceChanged(
    events: readonly WorkspaceChangeEvent[],
    excludeSenderId?: number
  ): void {
    broadcastWorkspaceChangedToWindows({
      windows: this.deps.getAllWindows(),
      events,
      excludeSenderId,
      isMainSender: (id) => this.isMainSender(id),
      activeRoot: this.activeRoot,
      getPopoutFileBinding: this.deps.getPopoutFileBinding,
      getPopoutBoardBinding: this.deps.getPopoutBoardBinding
    });
  }

  private async stopWatcher(): Promise<void> {
    if (this.watcher) {
      const w = this.watcher;
      this.watcher = null;
      await w.close();
    }
  }

  private startWatcherForActiveRoot(realRoot: string): void {
    this.watcher = new WorkspaceFileWatcher(realRoot, (events: WorkspaceChangeEvent[]) => {
      const filtered = events
        .filter((ev) => !this.selfWriteTracker.isSuppressed(realRoot, ev))
        .map((ev) => ({ ...ev, workspaceRoot: realRoot }));
      if (filtered.length > 0) {
        this.broadcastWorkspaceChanged(filtered);
      }
    });
    this.watcher.start();
  }

  private async openWorkspaceInternal(targetPath: string): Promise<WorkspaceSnapshot> {
    const realRoot = resolveExistingDir(targetPath, "工作区根目录");
    const snapshot = buildWorkspaceSnapshot(realRoot);

    if (!this.activeRoot || !sameCanonicalPath(this.activeRoot, realRoot)) {
      const hadActiveRoot = Boolean(this.activeRoot);
      await this.stopWatcher();
      this.activeRoot = realRoot;
      this.startWatcherForActiveRoot(realRoot);
      if (hadActiveRoot) await this.deps.onWorkspaceClosed?.();
    }

    const currentSettings = this.deps.settingsStore.load();
    if (!isPathInsideKnownVault(currentSettings, realRoot)) {
      this.deps.settingsStore.recordRecentWorkspace({
        path: snapshot.workspaceRoot,
        name: snapshot.workspaceName,
        mode: snapshot.mode
      });
    }

    return snapshot;
  }

  private requireActiveRoot(): string {
    if (!this.activeRoot) {
      throw new SandboxError("NO_WORKSPACE_OPEN", "请先打开一个小说工作区文件夹");
    }
    return this.activeRoot;
  }

  private async pickDirectory(title: string): Promise<string | null> {
    const parent = this.deps.getMainWindow();
    const opts = { title, properties: ["openDirectory", "createDirectory"] as ("openDirectory" | "createDirectory")[] };
    const result = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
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
        this.deps.onThemeChanged?.(updated.theme);
        this.broadcast("workspace:themeChanged", updated.theme);
        return updated;
      })
    );

    ipcMain.handle(
      "workspace:pickFolder",
      (event): Promise<IpcResult<{ canceled: boolean; path?: string }>> =>
        wrapIpc(async () => {
          assertTrustedIpcSender(event, this.mainOnly());
          const path = await this.pickDirectory("选择小说工作区或单书文件夹");
          return path ? { canceled: false, path } : { canceled: true };
        })
    );

    ipcMain.handle(
      "workspace:open",
      (event, workspaceRoot?: string): Promise<IpcResult<WorkspaceSnapshot | null>> =>
        wrapIpc(async () => {
          assertTrustedIpcSender(event);
          const popoutScope = this.getPopoutScope(event.sender.id);
          if (popoutScope) {
            const realBound = assertStoredDirUnredirected(popoutScope.root, "工作区根目录");
            if (workspaceRoot?.trim()) {
              const realReq = resolveExistingDir(workspaceRoot.trim(), "工作区根目录");
              if (!sameCanonicalPath(realReq, realBound)) {
                throw new SandboxError("STALE_WORKSPACE", "副窗口已绑定工作区，无法切换到其他工作区");
              }
            }
            return buildScopedWorkspaceSnapshot(realBound, popoutScope.bookRoot);
          }
          if (!this.isMainSender(event.sender.id)) {
            throw new SandboxError("FORBIDDEN_WINDOW", "此操作仅允许从主窗口发起");
          }

          const target = workspaceRoot?.trim() || this.deps.settingsStore.load().lastWorkspacePath;
          if (!target) return null;
          return this.enqueueTransition(async () => {
            try {
              return await this.openWorkspaceInternal(target);
            } catch (err) {
              if (!workspaceRoot) {
                this.deps.settingsStore.setLastWorkspacePath(null);
                return null;
              }
              throw err;
            }
          });
        })
    );

    ipcMain.handle(
      "workspace:createDemoVault",
      (event, parentDir?: string): Promise<IpcResult<WorkspaceSnapshot | null>> =>
        wrapIpc(async () => {
          assertTrustedIpcSender(event, this.mainOnly());
          const explicitParent = parentDir?.trim();
          if (!explicitParent && !resolvePrimaryVaultPath(this.deps.settingsStore.load())) {
            const vaultPath = seedDemoBookInDefaultPrimaryVault(this.deps.settingsStore);
            return this.enqueueTransition(() => this.openWorkspaceInternal(vaultPath));
          }
          const targetParent = explicitParent || (await this.pickDirectory("选择示例书库存放目录"));
          if (!targetParent) return null;
          const demoPath = createDemoVaultWorkspace(targetParent);
          return this.enqueueTransition(() => this.openWorkspaceInternal(demoPath));
        })
    );

    ipcMain.handle("workspace:refresh", (event): Promise<IpcResult<WorkspaceSnapshot | null>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const popoutScope = this.getPopoutScope(event.sender.id);
        if (popoutScope) {
          return buildScopedWorkspaceSnapshot(
            assertStoredDirUnredirected(popoutScope.root, "工作区根目录"),
            popoutScope.bookRoot
          );
        }
        if (!this.isMainSender(event.sender.id)) {
          throw new SandboxError("FORBIDDEN_WINDOW", "此操作仅允许从主窗口发起");
        }
        if (!this.activeRoot) return null;
        return buildWorkspaceSnapshot(this.activeRoot);
      })
    );

    ipcMain.handle("workspace:close", (event): Promise<IpcResult<null>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event, this.mainOnly());
        return this.enqueueTransition(async () => {
          await this.stopWatcher();
          this.activeRoot = null;
          this.deps.settingsStore.setLastWorkspacePath(null);
          await this.deps.onWorkspaceClosed?.();
          return null;
        });
      })
    );

    ipcMain.handle(
      "workspace:removeRecent",
      (event, targetPath: string): Promise<IpcResult<AppSettings>> =>
        wrapIpc(() => {
          assertTrustedIpcSender(event, this.mainOnly());
          return this.deps.settingsStore.removeRecentWorkspace(targetPath);
        })
    );

    ipcMain.handle(
      "workspace:createBook",
      (event, title: string): Promise<IpcResult<{ book: BookContextInfo; snapshot: WorkspaceSnapshot }>> =>
        wrapIpc(() => {
          assertTrustedIpcSender(event, this.mainOnly());
          const root = this.requireActiveRoot();
          const book = createNewBook(root, title);
          return { book, snapshot: buildWorkspaceSnapshot(root) };
        })
    );

    ipcMain.handle(
      "workspace:search",
      (event, payload: { query: string; bookId?: string }): Promise<IpcResult<WorkspaceSearchMatch[]>> =>
        wrapIpc(() => {
          assertTrustedIpcSender(event, this.mainOnly());
          return searchWorkspaceFiles(this.requireActiveRoot(), payload?.query ?? "", payload?.bookId);
        })
    );

    ipcMain.handle("workspace:reorderDirectory", (
      event,
      payload: { bookRoot: string; dirRelPath: string; orderedNames: string[] }
    ): Promise<IpcResult<WorkspaceSnapshot>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event, this.mainOnly());
        const root = this.requireActiveRoot();
        reorderBookDirectory(root, payload.bookRoot, payload.dirRelPath, payload.orderedNames);
        return buildWorkspaceSnapshot(root);
      })
    );

    ipcMain.handle("workspace:normalizeChapters", (
      event,
      payload: { bookRoot: string; dirRelPath: string }
    ): Promise<IpcResult<{ result: NormalizeChaptersResult; snapshot: WorkspaceSnapshot; renamedRelPaths: WorkspaceRenamedPair[] }>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event, this.mainOnly());
        const root = this.requireActiveRoot();
        const result = normalizeChapterPrefixes(root, payload.bookRoot, payload.dirRelPath);
        const { realBook, renamedRelPaths } = buildNormalizedRelPathPairs(root, payload.bookRoot, result.dirRelPath, result.renamed);
        if (result.renamed.length > 0) {
          this.deps.onChaptersNormalized?.({ workspaceRoot: root, bookRoot: realBook, dirRelPath: result.dirRelPath, renamed: result.renamed });
          this.deps.onEntriesBatchRenamed?.({ workspaceRoot: root, pairs: renamedRelPaths });
        }
        return { result, snapshot: buildWorkspaceSnapshot(root), renamedRelPaths };
      })
    );

    registerFileCrudIpcHandlers({
      getMainWindow: this.deps.getMainWindow,
      assertExpectedActiveRoot: (expected) => this.assertExpectedActiveRoot(expected),
      resolveFileRequestAccess: (senderId, relPath, mode, reqRoot) =>
        this.resolveFileRequestAccess(senderId, relPath, mode, reqRoot),
      buildSnapshotForSender: (senderId, root) => this.buildSnapshotForSender(senderId, root),
      recordSelfWrite: (wsRoot, relPath, hash) => this.selfWriteTracker.record(wsRoot, relPath, hash),
      broadcastExcept: (excludeId, channel, payload) => {
        if (channel === "workspace:changed" && Array.isArray(payload)) {
          this.broadcastWorkspaceChanged(payload as WorkspaceChangeEvent[], excludeId);
        }
      },
      openPopoutWindow: this.deps.openPopoutWindow,
      onEntryRenamed: this.deps.onEntryRenamed,
      onEntriesBatchRenamed: this.deps.onEntriesBatchRenamed
    });

    registerBookshelfIpcHandlers({
      settingsStore: this.deps.settingsStore,
      getMainWindow: this.deps.getMainWindow,
      getActiveRoot: () => this.activeRoot,
      setActiveRoot: (root) => {
        this.activeRoot = root;
      },
      enqueueTransition: (fn) => this.enqueueTransition(fn),
      stopWatcher: () => this.stopWatcher(),
      startWatcherForActiveRoot: (realRoot) => this.startWatcherForActiveRoot(realRoot),
      getProtectedPaths: this.deps.getProtectedPaths,
      beforeDeleteBook: this.deps.beforeDeleteBook,
      afterDeleteBook: this.deps.afterDeleteBook,
      onBookCreatedBindKbs: this.deps.onBookCreatedBindKbs
    });
  }

  async dispose(): Promise<void> {
    await this.stopWatcher();
  }
}

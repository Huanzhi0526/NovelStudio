import { BrowserWindow, dialog, ipcMain, shell } from "electron";
import { realpathSync } from "node:fs";
import { basename, relative, resolve } from "node:path";
import { stripDocExtension } from "../../shared/doc-templates";
import type {
  AppSettings,
  BookContextInfo,
  BookshelfCatalogState,
  DeleteBookshelfBookResult,
  IpcResult,
  NormalizeChaptersResult,
  ReadWorkspaceFileResult,
  RenameWorkspaceEntryResult,
  ThemeMode,
  WorkspaceChangeEvent,
  WorkspaceRenamedPair,
  WorkspaceSearchMatch,
  WorkspaceSnapshot,
  WriteWorkspaceFileResult
} from "../../shared/types";
import { isStrictlyInside, SandboxError } from "../book/book-sandbox-fs";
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
import {
  assertRegisteredBookshelfBook,
  clearBookCover,
  createBookshelfBook,
  deleteBook,
  importLocalBookFolder,
  listBookshelfCatalog,
  removeBookFromBookshelf,
  setBookCoverFromFile,
  setBookCoverPreset,
  setPrimaryVaultFolder,
  validateDeletableBookshelfBook
} from "../workspace/bookshelf-catalog";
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
  getBoundPopoutRoot?: (senderId: number) => string | null;
  onEntryRenamed?: (info: { workspaceRoot: string; oldRelPath: string; newRelPath: string }) => void;
  onEntriesBatchRenamed?: (info: { workspaceRoot: string; pairs: WorkspaceRenamedPair[] }) => void;
  onChaptersNormalized?: (info: {
    workspaceRoot: string;
    bookRoot: string;
    dirRelPath: string;
    renamed: ReadonlyArray<{ from: string; to: string }>;
  }) => void;
  onThemeChanged?: (theme: ThemeMode) => void;
  getProtectedPaths?: () => readonly string[];
  beforeDeleteBook?: (bookRoot: string) => Promise<void> | void;
  afterDeleteBook?: (bookRoot: string) => Promise<void> | void;
  onBookCreatedBindKbs?: (
    bookRoot: string,
    kbMountIds?: string[],
    kbConnectorIds?: string[]
  ) => Promise<void> | void;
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
  private transitionQueue: Promise<unknown> = Promise.resolve();
  private readonly recentSelfWrites = new Map<string, { expiresAt: number; contentHash: string }>();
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

  private assertExpectedActiveRoot(expectedWorkspaceRoot?: string): string {
    const active = this.requireActiveRoot();
    if (expectedWorkspaceRoot?.trim()) {
      const reqReal = resolveExistingDir(expectedWorkspaceRoot.trim(), "工作区根目录");
      const same =
        process.platform === "win32"
          ? reqReal.toLowerCase() === active.toLowerCase()
          : reqReal === active;
      if (!same) {
        throw new SandboxError("STALE_WORKSPACE", "工作区已切换，操作已取消");
      }
    }
    return active;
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

  private recordSelfWrite(workspaceRoot: string, relPath: string, contentHash: string): void {
    const now = Date.now();
    for (const [k, entry] of this.recentSelfWrites.entries()) {
      if (entry.expiresAt <= now) this.recentSelfWrites.delete(k);
    }
    this.recentSelfWrites.set(this.normalizeSelfWriteKey(workspaceRoot, relPath), {
      expiresAt: now + 1200,
      contentHash
    });
  }

  private isSuppressedSelfWrite(workspaceRoot: string, ev: WorkspaceChangeEvent): boolean {
    if (ev.type !== "change") return false;
    const now = Date.now();
    const key = this.normalizeSelfWriteKey(workspaceRoot, ev.relPath);
    const entry = this.recentSelfWrites.get(key);
    if (!entry) return false;
    if (entry.expiresAt <= now) {
      this.recentSelfWrites.delete(key);
      return false;
    }
    try {
      const disk = readWorkspaceFile(workspaceRoot, ev.relPath);
      if (disk.contentHash === entry.contentHash) {
        return true;
      }
      this.recentSelfWrites.delete(key);
      return false;
    } catch {
      return false;
    }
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

  private broadcastExcept(excludeSenderId: number, channel: string, payload: unknown): void {
    for (const win of this.deps.getAllWindows()) {
      if (!win.isDestroyed() && win.webContents.id !== excludeSenderId) {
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

  private startWatcherForActiveRoot(realRoot: string): void {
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

  private async openWorkspaceInternal(targetPath: string): Promise<WorkspaceSnapshot> {
    const realRoot = resolveExistingDir(targetPath, "工作区根目录");
    const snapshot = buildWorkspaceSnapshot(realRoot);

    if (this.activeRoot !== realRoot) {
      await this.stopWatcher();
      this.activeRoot = realRoot;
      this.startWatcherForActiveRoot(realRoot);
    }

    // Preserve primary multi-book vault in primaryVaultPath / lastWorkspacePath / recentWorkspaces
    // whenever opening any child book folder (initialized or uninitialized) strictly inside a known vault.
    const currentSettings = this.deps.settingsStore.load();
    const candidateVaults: string[] = [];
    if (currentSettings.primaryVaultPath) {
      candidateVaults.push(currentSettings.primaryVaultPath);
    }
    if (currentSettings.lastWorkspacePath) {
      candidateVaults.push(currentSettings.lastWorkspacePath);
    }
    for (const recent of currentSettings.recentWorkspaces) {
      if (recent.mode === "vault") candidateVaults.push(recent.path);
    }
    let insideKnownVault = false;
    for (const vaultCandidate of candidateVaults) {
      try {
        const realVault = resolveExistingDir(vaultCandidate, "主书库目录");
        if (isStrictlyInside(realVault, realRoot)) {
          insideKnownVault = true;
          break;
        }
      } catch {
        // ignore stale path
      }
    }

    if (!insideKnownVault) {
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
          const boundRoot =
            this.deps.getBoundPopoutRoot?.(event.sender.id) ??
            this.deps.getPopoutFileBinding?.(event.sender.id)?.workspaceRoot ??
            null;
          if (boundRoot) {
            const realBound = resolveExistingDir(boundRoot, "工作区根目录");
            if (workspaceRoot?.trim()) {
              const realReq = resolveExistingDir(workspaceRoot.trim(), "工作区根目录");
              if (realReq !== realBound) {
                throw new SandboxError("STALE_WORKSPACE", "副窗口已绑定工作区，无法切换到其他工作区");
              }
            }
            return buildWorkspaceSnapshot(realBound);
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
          return this.enqueueTransition(() => this.openWorkspaceInternal(demoPath));
        })
    );

    ipcMain.handle("workspace:refresh", (event): Promise<IpcResult<WorkspaceSnapshot | null>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const boundRoot =
          this.deps.getBoundPopoutRoot?.(event.sender.id) ??
          this.deps.getPopoutFileBinding?.(event.sender.id)?.workspaceRoot ??
          null;
        if (boundRoot) {
          return buildWorkspaceSnapshot(boundRoot);
        }
        if (!this.activeRoot) return null;
        return buildWorkspaceSnapshot(this.activeRoot);
      })
    );

    ipcMain.handle("workspace:close", (event): Promise<IpcResult<null>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        return this.enqueueTransition(async () => {
          await this.stopWatcher();
          this.activeRoot = null;
          this.deps.settingsStore.setLastWorkspacePath(null);
          return null;
        });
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
      ): Promise<
        IpcResult<{
          result: NormalizeChaptersResult;
          snapshot: WorkspaceSnapshot;
          renamedRelPaths: WorkspaceRenamedPair[];
        }>
      > =>
        wrapIpc(() => {
          assertTrustedIpcSender(event);
          const root = this.deps.getBoundPopoutRoot?.(event.sender.id) ?? this.requireActiveRoot();
          const result = normalizeChapterPrefixes(root, payload.bookRoot, payload.dirRelPath);
          const realBook = resolveExistingDir(payload.bookRoot, "作品目录");
          const relBook = relative(root, realBook).replace(/\\/g, "/");
          const prefixParts = [relBook, result.dirRelPath === "." ? "" : result.dirRelPath].filter(
            Boolean
          );
          const wsDirPrefix = prefixParts.join("/");
          const renamedRelPaths: WorkspaceRenamedPair[] = result.renamed.map((item) => ({
            from: wsDirPrefix ? `${wsDirPrefix}/${item.from}` : item.from,
            to: wsDirPrefix ? `${wsDirPrefix}/${item.to}` : item.to
          }));
          if (result.renamed.length > 0) {
            this.deps.onChaptersNormalized?.({
              workspaceRoot: root,
              bookRoot: payload.bookRoot,
              dirRelPath: result.dirRelPath,
              renamed: result.renamed
            });
            this.deps.onEntriesBatchRenamed?.({
              workspaceRoot: root,
              pairs: renamedRelPaths
            });
          }
          const snapshot = buildWorkspaceSnapshot(root);
          return { result, snapshot, renamedRelPaths };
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
          const res = writeWorkspaceFile(root, payload.relPath, payload.content, {
            expectedHash: payload.expectedHash
          });
          this.recordSelfWrite(root, res.relPath, res.contentHash);
          this.broadcastExcept(event.sender.id, "workspace:changed", [
            { type: "change", relPath: res.relPath, workspaceRoot: root } satisfies WorkspaceChangeEvent
          ]);
          return res;
        })
    );

    ipcMain.handle(
      "file:create",
      (
        event,
        payload: { relPath: string; content?: string; workspaceRoot?: string }
      ): Promise<IpcResult<{ relPath: string; snapshot: WorkspaceSnapshot }>> =>
        wrapIpc(() => {
          assertTrustedIpcSender(event);
          const root = this.assertExpectedActiveRoot(payload?.workspaceRoot);
          const created = createWorkspaceFile(root, payload.relPath, payload.content);
          return { relPath: created.relPath, snapshot: buildWorkspaceSnapshot(root) };
        })
    );

    ipcMain.handle(
      "file:createFolder",
      (
        event,
        payloadOrRelPath: string | { relPath: string; workspaceRoot?: string }
      ): Promise<IpcResult<{ relPath: string; scaffolded: boolean; snapshot: WorkspaceSnapshot }>> =>
        wrapIpc(() => {
          assertTrustedIpcSender(event);
          const relPath =
            typeof payloadOrRelPath === "string" ? payloadOrRelPath : payloadOrRelPath?.relPath;
          const reqRoot =
            typeof payloadOrRelPath === "string" ? undefined : payloadOrRelPath?.workspaceRoot;
          const root = this.assertExpectedActiveRoot(reqRoot);
          const created = createWorkspaceFolder(root, relPath);
          return { ...created, snapshot: buildWorkspaceSnapshot(root) };
        })
    );

    ipcMain.handle(
      "file:rename",
      (
        event,
        payload: { relPath: string; newName: string; workspaceRoot?: string }
      ): Promise<IpcResult<RenameWorkspaceEntryResult & { snapshot: WorkspaceSnapshot }>> =>
        wrapIpc(() => {
          assertTrustedIpcSender(event);
          const boundPopout = this.deps.getBoundPopoutRoot?.(event.sender.id) ?? null;
          let root: string;
          if (boundPopout) {
            root = boundPopout;
            if (payload?.workspaceRoot?.trim()) {
              const realBound = resolveExistingDir(boundPopout, "工作区根目录");
              const realReq = resolveExistingDir(payload.workspaceRoot.trim(), "工作区根目录");
              const same =
                process.platform === "win32"
                  ? realBound.toLowerCase() === realReq.toLowerCase()
                  : realBound === realReq;
              if (!same) {
                throw new SandboxError("STALE_WORKSPACE", "工作区已切换，操作已取消");
              }
            }
          } else {
            root = this.assertExpectedActiveRoot(payload?.workspaceRoot);
          }
          const res = renameWorkspaceEntry(root, payload.relPath, payload.newName);
          this.deps.onEntryRenamed?.({
            workspaceRoot: root,
            oldRelPath: res.oldRelPath,
            newRelPath: res.newRelPath
          });
          if (res.oldRelPath !== res.newRelPath) {
            this.deps.onEntriesBatchRenamed?.({
              workspaceRoot: root,
              pairs: [{ from: res.oldRelPath, to: res.newRelPath }]
            });
          }
          return { ...res, snapshot: buildWorkspaceSnapshot(root) };
        })
    );

    ipcMain.handle(
      "file:delete",
      (
        event,
        payloadOrRelPath: string | { relPath: string; workspaceRoot?: string }
      ): Promise<IpcResult<{ relPath: string; snapshot: WorkspaceSnapshot }>> =>
        wrapIpc(() => {
          assertTrustedIpcSender(event);
          const relPath =
            typeof payloadOrRelPath === "string" ? payloadOrRelPath : payloadOrRelPath?.relPath;
          const reqRoot =
            typeof payloadOrRelPath === "string" ? undefined : payloadOrRelPath?.workspaceRoot;
          const root = this.assertExpectedActiveRoot(reqRoot);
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
          const title = payload.title?.trim() || stripDocExtension(basename(file.relPath));
          const windowId = this.deps.openPopoutWindow(root, file.relPath, title);
          return { windowId };
        })
    );

    ipcMain.handle(
      "bookshelf:list",
      (event): Promise<IpcResult<BookshelfCatalogState>> =>
        wrapIpc(() => {
          assertTrustedIpcSender(event, {
            requireMainWindow: true,
            mainWindow: this.deps.getMainWindow()
          });
          return listBookshelfCatalog(this.deps.settingsStore);
        })
    );

    ipcMain.handle(
      "bookshelf:setPrimaryVault",
      (
        event,
        folderPath?: string
      ): Promise<IpcResult<{ canceled: boolean; catalog: BookshelfCatalogState }>> =>
        wrapIpc(async () => {
          assertTrustedIpcSender(event, {
            requireMainWindow: true,
            mainWindow: this.deps.getMainWindow()
          });
          let targetPath = folderPath?.trim();
          if (!targetPath) {
            const parent = this.deps.getMainWindow();
            const picked = parent
              ? await dialog.showOpenDialog(parent, {
                  title: "选择主书库根目录",
                  properties: ["openDirectory", "createDirectory"]
                })
              : await dialog.showOpenDialog({
                  title: "选择主书库根目录",
                  properties: ["openDirectory", "createDirectory"]
                });
            if (picked.canceled || picked.filePaths.length === 0) {
              return { canceled: true, catalog: listBookshelfCatalog(this.deps.settingsStore) };
            }
            targetPath = picked.filePaths[0];
          }
          const catalog = setPrimaryVaultFolder(this.deps.settingsStore, targetPath);
          return { canceled: false, catalog };
        })
    );

    ipcMain.handle(
      "bookshelf:importLocalBook",
      (
        event,
        folderPath?: string
      ): Promise<IpcResult<{ canceled: boolean; catalog: BookshelfCatalogState }>> =>
        wrapIpc(async () => {
          assertTrustedIpcSender(event, {
            requireMainWindow: true,
            mainWindow: this.deps.getMainWindow()
          });
          let targetPath = folderPath?.trim();
          if (!targetPath) {
            const parent = this.deps.getMainWindow();
            const picked = parent
              ? await dialog.showOpenDialog(parent, {
                  title: "选择本地作品或书库文件夹",
                  properties: ["openDirectory"]
                })
              : await dialog.showOpenDialog({
                  title: "选择本地作品或书库文件夹",
                  properties: ["openDirectory"]
                });
            if (picked.canceled || picked.filePaths.length === 0) {
              return { canceled: true, catalog: listBookshelfCatalog(this.deps.settingsStore) };
            }
            targetPath = picked.filePaths[0];
          }
          const catalog = importLocalBookFolder(this.deps.settingsStore, targetPath);
          return { canceled: false, catalog };
        })
    );

    ipcMain.handle(
      "bookshelf:createBook",
      (
        event,
        payload: {
          title: string;
          parentDir?: string;
          coverImagePath?: string;
          coverPresetId?: string;
          kbMountIds?: string[];
          kbConnectorIds?: string[];
        }
      ): Promise<
        IpcResult<{
          bookRoot: string;
          workspaceRoot: string;
          bookId: string;
          catalog: BookshelfCatalogState;
        }>
      > =>
        wrapIpc(async () => {
          assertTrustedIpcSender(event, {
            requireMainWindow: true,
            mainWindow: this.deps.getMainWindow()
          });
          const created = createBookshelfBook(this.deps.settingsStore, payload);
          if (this.deps.onBookCreatedBindKbs) {
            const kbMountIds = Array.isArray(payload?.kbMountIds)
              ? payload.kbMountIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
              : undefined;
            const kbConnectorIds = Array.isArray(payload?.kbConnectorIds)
              ? payload.kbConnectorIds.filter(
                  (id): id is string => typeof id === "string" && id.trim().length > 0
                )
              : undefined;
            if ((kbMountIds && kbMountIds.length > 0) || (kbConnectorIds && kbConnectorIds.length > 0)) {
              await this.deps.onBookCreatedBindKbs(created.bookRoot, kbMountIds, kbConnectorIds);
            }
          }
          return created;
        })
    );

    ipcMain.handle(
      "bookshelf:pickCoverImage",
      (event): Promise<IpcResult<{ canceled: boolean; path?: string }>> =>
        wrapIpc(async () => {
          assertTrustedIpcSender(event, {
            requireMainWindow: true,
            mainWindow: this.deps.getMainWindow()
          });
          const parent = this.deps.getMainWindow();
          const picked = parent
            ? await dialog.showOpenDialog(parent, {
                title: "选择作品封面图片",
                properties: ["openFile"],
                filters: [{ name: "封面图片", extensions: ["png", "jpg", "jpeg", "webp"] }]
              })
            : await dialog.showOpenDialog({
                title: "选择作品封面图片",
                properties: ["openFile"],
                filters: [{ name: "封面图片", extensions: ["png", "jpg", "jpeg", "webp"] }]
              });
          if (picked.canceled || picked.filePaths.length === 0) {
            return { canceled: true };
          }
          return { canceled: false, path: picked.filePaths[0] };
        })
    );

    ipcMain.handle(
      "bookshelf:setCover",
      (
        event,
        payload: { bookRoot: string; imagePath: string }
      ): Promise<IpcResult<BookshelfCatalogState>> =>
        wrapIpc(() => {
          assertTrustedIpcSender(event, {
            requireMainWindow: true,
            mainWindow: this.deps.getMainWindow()
          });
          const realBook = assertRegisteredBookshelfBook(this.deps.settingsStore, payload.bookRoot);
          setBookCoverFromFile(realBook, payload.imagePath);
          return listBookshelfCatalog(this.deps.settingsStore);
        })
    );

    ipcMain.handle(
      "bookshelf:setCoverPreset",
      (
        event,
        payload: { bookRoot: string; presetId: string }
      ): Promise<IpcResult<BookshelfCatalogState>> =>
        wrapIpc(() => {
          assertTrustedIpcSender(event, {
            requireMainWindow: true,
            mainWindow: this.deps.getMainWindow()
          });
          const realBook = assertRegisteredBookshelfBook(this.deps.settingsStore, payload.bookRoot);
          setBookCoverPreset(realBook, payload.presetId);
          return listBookshelfCatalog(this.deps.settingsStore);
        })
    );

    ipcMain.handle(
      "bookshelf:clearCover",
      (event, payload: { bookRoot: string }): Promise<IpcResult<BookshelfCatalogState>> =>
        wrapIpc(() => {
          assertTrustedIpcSender(event, {
            requireMainWindow: true,
            mainWindow: this.deps.getMainWindow()
          });
          const realBook = assertRegisteredBookshelfBook(this.deps.settingsStore, payload.bookRoot);
          clearBookCover(realBook);
          return listBookshelfCatalog(this.deps.settingsStore);
        })
    );

    ipcMain.handle(
      "bookshelf:removeFromShelf",
      (event, payload: { bookRoot: string }): Promise<IpcResult<BookshelfCatalogState>> =>
        wrapIpc(() => {
          assertTrustedIpcSender(event, {
            requireMainWindow: true,
            mainWindow: this.deps.getMainWindow()
          });
          return removeBookFromBookshelf(this.deps.settingsStore, payload.bookRoot);
        })
    );

    ipcMain.handle(
      "bookshelf:deleteBook",
      (
        event,
        payload: { bookRoot: string; expectedTitle?: string }
      ): Promise<IpcResult<DeleteBookshelfBookResult>> =>
        wrapIpc(async () => {
          assertTrustedIpcSender(event, {
            requireMainWindow: true,
            mainWindow: this.deps.getMainWindow()
          });
          const deleteOpts = {
            expectedTitle: payload?.expectedTitle,
            requireTitleConfirmation: true,
            protectedPaths: this.deps.getProtectedPaths?.()
          };
          const { realBookRoot } = validateDeletableBookshelfBook(
            this.deps.settingsStore,
            payload?.bookRoot,
            deleteOpts
          );
          return this.enqueueTransition(async () => {
            const prevActiveRoot = this.activeRoot;
            const sameActive = Boolean(
              prevActiveRoot &&
                (process.platform === "win32"
                  ? prevActiveRoot.toLowerCase() === realBookRoot.toLowerCase()
                  : prevActiveRoot === realBookRoot)
            );
            const activeContainsBook = Boolean(
              prevActiveRoot && !sameActive && isStrictlyInside(prevActiveRoot, realBookRoot)
            );
            const pausedWatcher = sameActive || activeContainsBook;

            if (pausedWatcher) {
              await this.stopWatcher();
            }

            try {
              // Reversible handle draining ONLY (watchers, popout windows, active turns, SQLite handle).
              await this.deps.beforeDeleteBook?.(realBookRoot);
              const result = await deleteBook(
                this.deps.settingsStore,
                realBookRoot,
                (targetPath) => shell.trashItem(targetPath),
                deleteOpts
              );
              if (sameActive) {
                this.activeRoot = null;
              } else if (activeContainsBook && prevActiveRoot) {
                this.startWatcherForActiveRoot(prevActiveRoot);
              }
              // Destructive cleanup (drafts, KB book scopes) runs ONLY after trashItem succeeds.
              await this.deps.afterDeleteBook?.(realBookRoot);
              return result;
            } catch (err) {
              if (pausedWatcher && prevActiveRoot) {
                try {
                  this.startWatcherForActiveRoot(prevActiveRoot);
                } catch {
                  // ignore watcher restart failure on error path
                }
              }
              throw err;
            }
          });
        })
    );

    ipcMain.handle(
      "bookshelf:revealFolder",
      (event, payload: { bookRoot: string }): Promise<IpcResult<{ revealed: boolean }>> =>
        wrapIpc(() => {
          assertTrustedIpcSender(event, {
            requireMainWindow: true,
            mainWindow: this.deps.getMainWindow()
          });
          const realBook = assertRegisteredBookshelfBook(this.deps.settingsStore, payload.bookRoot);
          shell.showItemInFolder(realBook);
          return { revealed: true };
        })
    );
  }

  async dispose(): Promise<void> {
    await this.stopWatcher();
  }
}

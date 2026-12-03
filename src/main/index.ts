import { app, BrowserWindow, clipboard, dialog, ipcMain, safeStorage, shell } from "electron";
import { randomUUID } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  APP_ID,
  APP_NAME,
  APP_USER_DATA_DIR_NAME,
  APP_VERSION_FALLBACK,
  MANUSCRIPT_DIR_NAME
} from "../shared/brand";
import { stripDocExtension } from "../shared/doc-templates";
import type { AppInfo, IpcResult, ThemeMode, WorkspaceRenamedPair } from "../shared/types";
import { getMainWindowChromeOptions } from "../shared/window-chrome-config";
import { AssistantService } from "./agent/assistant-service";
import { CliRegistry } from "./agent/cli-drivers/cli-registry";
import { HarnessRegistry } from "./agent/harness-registry";
import { SkillsManager } from "./agent/skills-manager";
import { syncBookBoardLinks } from "./book/board-link-sync";
import { isSameOrInside } from "./book/book-sandbox-fs";
import { syncBookCardLinks } from "./book/card-store";
import { syncBookForeshadowLinks } from "./book/foreshadow-store";
import { BookTimeMachineService } from "./book/time-machine";
import { detectWorkspaceMode, listWorkspaceBooks } from "./book/workspace-scope";
import { registerAssistantIpcHandlers } from "./ipc/assistant-ipc";
import { registerBoardIpcHandlers } from "./ipc/board-ipc";
import { registerCardIpcHandlers } from "./ipc/card-ipc";
import { registerEditorIpcHandlers, resolveScopedBook } from "./ipc/editor-ipc";
import { registerForeshadowIpcHandlers } from "./ipc/foreshadow-ipc";
import { assertTrustedIpcSender } from "./ipc/ipc-guard";
import { registerKbConnectorIpcHandlers } from "./ipc/kb-connector-ipc";
import { registerKbIpcHandlers } from "./ipc/kb-ipc";
import { registerM5IpcHandlers } from "./ipc/m5-ipc";
import { registerSessionIpcHandlers } from "./ipc/session-ipc";
import { registerSettingsIpcHandlers } from "./ipc/settings-ipc";
import { registerUpdaterIpcHandlers } from "./ipc/updater-ipc";
import { WorkspaceRuntimeController } from "./ipc/workspace-ipc";
import { registerExpansionEngine } from "./llm/expansion-contract";
import { ApiConnectionManager } from "./llm/api-connection-manager";
import { ProviderManager } from "./llm/provider-presets";
import { StatelessExpansionRunner } from "./llm/stateless-expansion-runner";
import { KbConnectorStore } from "./reference/kb-connector-store";
import { KnowledgeBaseStore } from "./reference/kb-mount-manager";
import { ReferenceShelfStore } from "./reference/shelf-store";
import { SecretVault } from "./secret-vault";
import {
  attachWindowReadyWatchdog,
  initFaultTolerantService,
  scheduleHardExitWatchdog,
  SingleInstanceController
} from "./single-instance";
import { AppUpdaterService } from "./updater/app-updater";
import { WindowCloseCoordinator } from "./window/close-coordinator";
import {
  applyWindowMenuPolicy,
  configureApplicationMenu,
  updateMainWindowTitleBarOverlay
} from "./window/window-chrome";
import { AppSettingsStore } from "./workspace/app-settings-store";
import { listBookshelfCatalog } from "./workspace/bookshelf-catalog";
import { DraftRecoveryStore } from "./workspace/draft-recovery-store";
import { WorkspaceSessionStore } from "./workspace/workspace-session-store";

let mainWindow: BrowserWindow | null = null;
let appSettingsStoreRef: AppSettingsStore | null = null;
let appIsQuitting = false;
let cancelHardExitWatchdog: (() => void) | null = null;
const popoutWindows = new Map<string, BrowserWindow>();
const popoutFileBindings = new Map<number, { workspaceRoot: string; relPath: string }>();
const popoutBoardBindings = new Map<number, { workspaceRoot: string; bookRoot: string }>();
let runtimeController: WorkspaceRuntimeController | null = null;
let assistantService: AssistantService | null = null;
let shelfStore: ReferenceShelfStore | null = null;
let kbStore: KnowledgeBaseStore | null = null;
let kbConnectorStore: KbConnectorStore | null = null;
let timeMachineService: BookTimeMachineService | null = null;
let updaterService: AppUpdaterService | null = null;
let draftStore: DraftRecoveryStore | null = null;
let sessionStore: WorkspaceSessionStore | null = null;
let cleanupPromise: Promise<void> | null = null;

const closeCoordinator = new WindowCloseCoordinator({
  getMainWindow: () => mainWindow,
  getTrackedPopoutWindows: () => Array.from(popoutWindows.values()),
  isPopoutFileWindow: (wcId) => popoutFileBindings.has(wcId),
  promptUnresponsiveForceClose: async (win) => {
    const bw = BrowserWindow.fromWebContents(
      (win as unknown as BrowserWindow).webContents
    );
    const msgOpts = {
      type: "warning" as const,
      title: "窗口无响应",
      message: "当前窗口长时间未响应关闭检查，是否强制关闭？（未保存的改动将由草稿恢复机制尽力保留）",
      buttons: ["继续等待", "强制关闭"],
      defaultId: 0,
      cancelId: 0
    };
    const res = bw
      ? await dialog.showMessageBox(bw, msgOpts)
      : await dialog.showMessageBox(msgOpts);
    return res.response === 1;
  },
  onAllApprovedForQuit: () => {
    appIsQuitting = true;
    void runAppCleanupOnce().finally(() => {
      app.quit();
    });
  }
});

let cleanupDone = false;

function runAppCleanupOnce(): Promise<void> {
  if (!cleanupPromise) {
    const cleanupAll = async () => {
      updaterService?.dispose();
      await Promise.allSettled([
        assistantService?.dispose(),
        runtimeController?.dispose(),
        kbStore?.dispose()
      ]);
      shelfStore?.close();
      timeMachineService?.closeAll();
    };
    const delay = (ms: number) => new Promise<void>((resolveDelay) => setTimeout(resolveDelay, ms));
    cleanupPromise = Promise.race([cleanupAll(), delay(1500)]).finally(() => {
      cleanupDone = true;
    });
  }
  return cleanupPromise;
}

function canonicalizePath(targetPath: string): string {
  try {
    return realpathSync(resolve(targetPath));
  } catch {
    return resolve(targetPath);
  }
}

function getBoundPopoutRoot(senderId: number): string | null {
  return (
    popoutFileBindings.get(senderId)?.workspaceRoot ??
    popoutBoardBindings.get(senderId)?.workspaceRoot ??
    null
  );
}

function getBoundBookRootForSender(senderId: number): string | null {
  const boardBinding = popoutBoardBindings.get(senderId);
  if (boardBinding) {
    return canonicalizePath(boardBinding.bookRoot);
  }
  const fileBinding = popoutFileBindings.get(senderId);
  if (fileBinding) {
    const wsRoot = canonicalizePath(fileBinding.workspaceRoot);
    try {
      if (detectWorkspaceMode(wsRoot) === "single-book") {
        return wsRoot;
      }
      const firstSeg = fileBinding.relPath.replace(/\\/g, "/").split("/").filter(Boolean)[0];
      if (firstSeg) {
        const candidateBook = join(wsRoot, firstSeg);
        if (existsSync(candidateBook)) {
          return canonicalizePath(candidateBook);
        }
      }
    } catch {
      return wsRoot;
    }
    return wsRoot;
  }
  return null;
}

function getWorkspaceRootForSender(senderId: number): string | null {
  return getBoundPopoutRoot(senderId) ?? runtimeController?.getActiveRoot() ?? null;
}

function applyRenamedPairsToPath(relPath: string, pairs: readonly WorkspaceRenamedPair[]): string {
  for (const pair of pairs) {
    if (relPath === pair.from) return pair.to;
    if (relPath.startsWith(`${pair.from}/`)) {
      return `${pair.to}${relPath.slice(pair.from.length)}`;
    }
  }
  return relPath;
}

function removeWindowFromPopoutMap(win: BrowserWindow): void {
  for (const [k, w] of popoutWindows.entries()) {
    if (w === win) {
      popoutWindows.delete(k);
    }
  }
}

function broadcastToWindows(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

function broadcastToWorkspaceWindows(workspaceRoot: string, channel: string, payload: unknown): void {
  const targetCanonical = canonicalizePath(workspaceRoot);
  const targetNorm = process.platform === "win32" ? targetCanonical.toLowerCase() : targetCanonical;
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    const senderRoot = getWorkspaceRootForSender(win.webContents.id);
    if (!senderRoot) continue;
    const senderCanonical = canonicalizePath(senderRoot);
    const senderNorm = process.platform === "win32" ? senderCanonical.toLowerCase() : senderCanonical;
    if (senderNorm === targetNorm) {
      win.webContents.send(channel, payload);
    }
  }
}

function broadcastToBookWindows(bookRoot: string, channel: string, payload: unknown): void {
  const canonicalBook = canonicalizePath(bookRoot);
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    const senderRoot = getWorkspaceRootForSender(win.webContents.id);
    if (!senderRoot) continue;
    const senderCanonical = canonicalizePath(senderRoot);
    if (isSameOrInside(senderCanonical, canonicalBook)) {
      win.webContents.send(channel, payload);
    }
  }
}

function isAllowedAppNavigation(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    const devUrl = process.env["ELECTRON_RENDERER_URL"];
    if (devUrl) {
      return parsed.origin === new URL(devUrl).origin;
    }
    if (parsed.protocol !== "file:") return false;
    const expectedHtml = resolve(join(__dirname, "../renderer/index.html"));
    const targetPath = resolve(fileURLToPath(parsed));
    return process.platform === "win32"
      ? targetPath.toLowerCase() === expectedHtml.toLowerCase()
      : targetPath === expectedHtml;
  } catch {
    return false;
  }
}

function attachExternalLinkHandler(win: BrowserWindow): void {
  win.webContents.on("will-navigate", (event, url) => {
    if (!isAllowedAppNavigation(url)) {
      event.preventDefault();
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        void shell.openExternal(parsed.toString());
      }
    } catch {
      // ignore malformed URLs
    }
    return { action: "deny" };
  });
}

function createSharedWebPreferences(): Electron.WebPreferences {
  return {
    preload: join(__dirname, "../preload/index.js"),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true
  };
}

function loadRendererTarget(win: BrowserWindow, hash?: string): void {
  const devUrl = process.env["ELECTRON_RENDERER_URL"];
  if (devUrl) {
    const cleanUrl = hash ? `${devUrl.replace(/#.*$/, "")}#${hash}` : devUrl;
    void win.loadURL(cleanUrl);
    return;
  }
  const htmlPath = join(__dirname, "../renderer/index.html");
  if (hash) {
    void win.loadFile(htmlPath, { hash });
  } else {
    void win.loadFile(htmlPath);
  }
}

function attachCloseHandshake(win: BrowserWindow): void {
  const wcId = win.webContents.id;
  win.on("close", (e) => {
    if (closeCoordinator.shouldAllowImmediateClose(win)) {
      return;
    }
    e.preventDefault();
    closeCoordinator.handleWindowCloseIntercepted(win);
  });
  win.on("unresponsive", () => {
    closeCoordinator.handleWindowUnresponsive(win);
  });
  win.webContents.on("render-process-gone", () => {
    closeCoordinator.handleWindowGone(wcId);
  });
  win.webContents.on("did-fail-load", () => {
    closeCoordinator.handleWindowGone(wcId);
  });
  win.on("closed", () => {
    closeCoordinator.handleWindowGone(wcId);
  });
}

function registerAppIpc(): void {
  ipcMain.handle("app:getInfo", (event): IpcResult<AppInfo> => {
    assertTrustedIpcSender(event);
    return {
      ok: true,
      data: {
        appName: APP_NAME,
        appId: APP_ID,
        version: app.getVersion() || APP_VERSION_FALLBACK,
        platform: process.platform,
        arch: process.arch,
        electronVersion: process.versions.electron,
        nodeVersion: process.versions.node
      }
    };
  });

  ipcMain.handle(
    "window:ackCloseCheck",
    (event, payload: { requestId: string }): IpcResult<{ ok: boolean }> => {
      assertTrustedIpcSender(event);
      const ok =
        typeof payload?.requestId === "string" &&
        closeCoordinator.handleAck(event.sender.id, payload.requestId);
      return { ok: true, data: { ok } };
    }
  );

  ipcMain.handle(
    "window:confirmClose",
    (event, payload: { requestId: string; allow: boolean }): IpcResult<{ ok: boolean }> => {
      assertTrustedIpcSender(event);
      const ok =
        typeof payload?.requestId === "string" &&
        closeCoordinator.handleConfirmClose(event.sender.id, payload.requestId, Boolean(payload.allow));
      return { ok: true, data: { ok } };
    }
  );

  ipcMain.handle(
    "window:reportDirtyState",
    (event, payload: { relPath?: string; dirty: boolean }): IpcResult<{ ok: boolean }> => {
      assertTrustedIpcSender(event);
      const binding = popoutFileBindings.get(event.sender.id);
      if (binding) {
        closeCoordinator.reportPopoutDirtyState(event.sender.id, {
          workspaceRoot: binding.workspaceRoot,
          relPath: binding.relPath,
          dirty: Boolean(payload?.dirty)
        });
      }
      return { ok: true, data: { ok: true } };
    }
  );

  ipcMain.handle(
    "window:getDirtyPopoutPaths",
    (event): IpcResult<string[]> => {
      assertTrustedIpcSender(event, {
        requireMainWindow: true,
        mainWindow
      });
      const root = runtimeController?.getActiveRoot();
      if (!root) return { ok: true, data: [] };
      return { ok: true, data: closeCoordinator.getDirtyPopoutPaths(canonicalizePath(root)) };
    }
  );

  ipcMain.handle("window:minimize", (event): IpcResult<{ ok: boolean }> => {
    assertTrustedIpcSender(event);
    const win = BrowserWindow.fromWebContents(event.sender) ?? mainWindow;
    if (win && !win.isDestroyed()) {
      win.minimize();
    }
    return { ok: true, data: { ok: true } };
  });

  ipcMain.handle("window:toggleMaximize", (event): IpcResult<{ maximized: boolean }> => {
    assertTrustedIpcSender(event);
    const win = BrowserWindow.fromWebContents(event.sender) ?? mainWindow;
    if (!win || win.isDestroyed()) {
      return { ok: true, data: { maximized: false } };
    }
    if (win.isMaximized()) {
      win.unmaximize();
    } else {
      win.maximize();
    }
    return { ok: true, data: { maximized: win.isMaximized() } };
  });

  ipcMain.handle("window:close", (event): IpcResult<{ ok: boolean }> => {
    assertTrustedIpcSender(event);
    const win = BrowserWindow.fromWebContents(event.sender) ?? mainWindow;
    if (win && !win.isDestroyed()) {
      win.close();
    }
    return { ok: true, data: { ok: true } };
  });

  ipcMain.handle("window:isMaximized", (event): IpcResult<{ maximized: boolean }> => {
    assertTrustedIpcSender(event);
    const win = BrowserWindow.fromWebContents(event.sender) ?? mainWindow;
    return { ok: true, data: { maximized: Boolean(win && !win.isDestroyed() && win.isMaximized()) } };
  });

  ipcMain.handle("clipboard:readText", (event): IpcResult<string> => {
    assertTrustedIpcSender(event);
    return { ok: true, data: clipboard.readText() };
  });
}

function createMainWindow(initialTheme: ThemeMode): BrowserWindow {
  const win = new BrowserWindow({
    width: 1400,
    height: 880,
    minWidth: 960,
    minHeight: 640,
    title: APP_NAME,
    show: false,
    ...getMainWindowChromeOptions(initialTheme),
    webPreferences: createSharedWebPreferences()
  });

  applyWindowMenuPolicy(win);
  attachExternalLinkHandler(win);
  attachCloseHandshake(win);
  win.on("maximize", () => {
    if (!win.isDestroyed()) {
      win.webContents.send("window:maximizedChanged", true);
    }
  });
  win.on("unmaximize", () => {
    if (!win.isDestroyed()) {
      win.webContents.send("window:maximizedChanged", false);
    }
  });
  attachWindowReadyWatchdog(win, 1800);

  loadRendererTarget(win);

  win.on("closed", () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  return win;
}

function openPopoutWindow(workspaceRoot: string, relPath: string, title?: string): number {
  const canonicalRoot = canonicalizePath(workspaceRoot);
  const key = `${canonicalRoot}::${relPath}`;
  const existing = popoutWindows.get(key);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.focus();
    return existing.id;
  }

  const win = new BrowserWindow({
    width: 820,
    height: 700,
    minWidth: 480,
    minHeight: 400,
    title: title ? `${title} - ${APP_NAME}` : APP_NAME,
    autoHideMenuBar: true,
    show: false,
    webPreferences: createSharedWebPreferences()
  });

  applyWindowMenuPolicy(win);
  const wcId = win.webContents.id;
  popoutWindows.set(key, win);
  popoutFileBindings.set(wcId, { workspaceRoot: canonicalRoot, relPath });
  attachExternalLinkHandler(win);
  attachCloseHandshake(win);
  attachWindowReadyWatchdog(win, 1800);

  const hash = `popout?file=${encodeURIComponent(relPath)}`;
  loadRendererTarget(win, hash);

  win.on("closed", () => {
    popoutFileBindings.delete(wcId);
    removeWindowFromPopoutMap(win);
  });

  return win.id;
}

function openBoardPopoutWindow(payload?: {
  workspaceRoot?: string;
  bookId?: string;
  bookRoot?: string;
  tab?: string;
  title?: string;
}): number {
  const canonicalBookRoot = payload?.bookRoot ? canonicalizePath(payload.bookRoot) : undefined;
  const key = `__popout_board__:${canonicalBookRoot ?? "active"}`;
  const existing = popoutWindows.get(key);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.focus();
    return existing.id;
  }

  const win = new BrowserWindow({
    width: 1120,
    height: 740,
    minWidth: 680,
    minHeight: 480,
    title: payload?.title ? `${payload.title} · 白板 - ${APP_NAME}` : `白板 - ${APP_NAME}`,
    autoHideMenuBar: true,
    show: false,
    webPreferences: createSharedWebPreferences()
  });

  applyWindowMenuPolicy(win);
  const wcId = win.webContents.id;
  popoutWindows.set(key, win);
  if (payload?.workspaceRoot && canonicalBookRoot) {
    popoutBoardBindings.set(wcId, {
      workspaceRoot: canonicalizePath(payload.workspaceRoot),
      bookRoot: canonicalBookRoot
    });
  }
  attachExternalLinkHandler(win);
  attachWindowReadyWatchdog(win, 1800);

  const params = new URLSearchParams();
  if (payload?.bookId) params.set("bookId", payload.bookId);
  if (payload?.bookRoot) params.set("bookRoot", payload.bookRoot);
  if (payload?.tab) params.set("tab", payload.tab);
  const query = params.toString();
  const hash = query ? `popout-board?${query}` : "popout-board";
  loadRendererTarget(win, hash);

  win.on("closed", () => {
    popoutBoardBindings.delete(wcId);
    removeWindowFromPopoutMap(win);
  });

  return win.id;
}

app.setName(APP_NAME);
// Pin userData to the v0.1.0/v0.2.0 directory ("Novel Studio") so upgrading to "矢车菊"
// preserves settings.json, encrypted secrets.vault, drafts, reference shelf, and KB SQLite databases.
app.setPath("userData", join(app.getPath("appData"), APP_USER_DATA_DIR_NAME));
if (process.platform === "win32") {
  app.setAppUserModelId(APP_ID);
}

const singleInstanceController = new SingleInstanceController<BrowserWindow>({
  platform: process.platform,
  requestSingleInstanceLock: () => app.requestSingleInstanceLock(),
  exitProcess: (code) => app.exit(code),
  getMainWindow: () => mainWindow,
  recreateMainWindow: () => {
    const theme = appSettingsStoreRef?.load().theme ?? "cornflower";
    mainWindow = createMainWindow(theme);
    return mainWindow;
  },
  isQuitting: () => appIsQuitting
});

const hasSingleInstanceLock = singleInstanceController.acquireOrExit();

if (hasSingleInstanceLock) {
  app.on("second-instance", () => {
    if (!app.isReady()) return;
    singleInstanceController.handleSecondInstance();
  });

  app.whenReady().then(() => {
    try {
      configureApplicationMenu();
      registerAppIpc();
      const userDataDir = app.getPath("userData");
      const settingsStore = new AppSettingsStore({
        settingsPath: join(userDataDir, "settings.json")
      });
      appSettingsStoreRef = settingsStore;
      const secretVault = new SecretVault({
        vaultPath: join(userDataDir, "secrets.vault"),
        safeStorage
      });
      const providerManager = new ProviderManager(secretVault, settingsStore);
      const apiConnectionManager = new ApiConnectionManager(secretVault, settingsStore);
      try {
        apiConnectionManager.ensureMigrated();
      } catch (err) {
        console.error("[NovelStudio] apiConnectionManager.ensureMigrated failed:", err);
      }
      const harnessRegistry = new HarnessRegistry({ userDataDir });
      const cliRegistry = new CliRegistry({ settingsStore });
      const skillsManager = new SkillsManager(join(userDataDir, "skills"));
      const initialSettings = settingsStore.load();

      const logAuxInitFailure = (serviceName: string, err: unknown) => {
        console.error(`[NovelStudio] Non-fatal startup failure in ${serviceName}:`, err);
      };

      shelfStore = initFaultTolerantService(
        "ReferenceShelfStore",
        () =>
          new ReferenceShelfStore({
            dbPath: join(userDataDir, "reference-shelf", "shelf.sqlite"),
            initialExternalDbPath: null
          }),
        logAuxInitFailure
      );
      kbStore = initFaultTolerantService(
        "KnowledgeBaseStore",
        () =>
          new KnowledgeBaseStore({
            dbPath: join(userDataDir, "knowledge-base", "kb-index.sqlite"),
            onSyncProgress: (progress) => broadcastToWindows("kb:syncProgress", progress),
            onChanged: () => {
              void assistantService?.notifyConfigChanged();
            }
          }),
        logAuxInitFailure
      );
      kbConnectorStore = initFaultTolerantService(
        "KbConnectorStore",
        () =>
          new KbConnectorStore({
            userDataDir,
            secretVault,
            onChanged: () => {
              void assistantService?.notifyConfigChanged();
            }
          }),
        logAuxInitFailure
      );
      timeMachineService = initFaultTolerantService(
        "BookTimeMachineService",
        () =>
          new BookTimeMachineService({
            storageDir: join(userDataDir, "time-machine")
          }),
        logAuxInitFailure
      );

      // v0.7.0 one-time per-store KB scope migration: preserve active legacy global mounts/connectors
      // for existing bookshelf & recent workspace books while decoupling global defaults for future books.
      const mountsAlreadyMigrated =
        initialSettings.kbMountsScopeMigrated ?? initialSettings.kbBookScopeMigrated === true;
      const connectorsAlreadyMigrated =
        initialSettings.kbConnectorsScopeMigrated ?? initialSettings.kbBookScopeMigrated === true;
      const needsMountsMigration = !mountsAlreadyMigrated && Boolean(kbStore);
      const needsConnectorsMigration = !connectorsAlreadyMigrated && Boolean(kbConnectorStore);

      if (needsMountsMigration || needsConnectorsMigration) {
        try {
          const knownBookRoots = new Set<string>();
          const collectBooksFromWorkspace = (rawPath: string | null | undefined) => {
            if (!rawPath || !existsSync(rawPath)) return;
            try {
              const canon = canonicalizePath(rawPath);
              const mode = detectWorkspaceMode(canon);
              if (mode === "single-book") {
                knownBookRoots.add(canon);
              } else {
                for (const book of listWorkspaceBooks(canon).books) {
                  knownBookRoots.add(canonicalizePath(book.bookRoot));
                }
              }
            } catch {
              // ignore inaccessible workspace during startup migration
            }
          };

          for (const entry of listBookshelfCatalog(settingsStore).books) {
            knownBookRoots.add(canonicalizePath(entry.bookRoot));
          }
          collectBooksFromWorkspace(initialSettings.lastWorkspacePath);
          for (const recent of initialSettings.recentWorkspaces) {
            collectBooksFromWorkspace(recent.path);
          }

          const roots = Array.from(knownBookRoots);
          let nextMountsMigrated = mountsAlreadyMigrated;
          let nextConnectorsMigrated = connectorsAlreadyMigrated;

          if (needsMountsMigration && kbStore) {
            try {
              kbStore.migrateLegacyGlobalDefaultsToBooks(roots);
              nextMountsMigrated = true;
            } catch (err) {
              console.error("[NovelStudio] KB mounts scope migration failed:", err);
            }
          }
          if (needsConnectorsMigration && kbConnectorStore) {
            try {
              kbConnectorStore.migrateLegacyGlobalDefaultsToBooks(roots);
              nextConnectorsMigrated = true;
            } catch (err) {
              console.error("[NovelStudio] KB connectors scope migration failed:", err);
            }
          }

          const migrationPatch: Partial<import("../shared/types").AppSettings> = {};
          if (nextMountsMigrated && !initialSettings.kbMountsScopeMigrated) {
            migrationPatch.kbMountsScopeMigrated = true;
          }
          if (nextConnectorsMigrated && !initialSettings.kbConnectorsScopeMigrated) {
            migrationPatch.kbConnectorsScopeMigrated = true;
          }
          if (nextMountsMigrated && nextConnectorsMigrated && !initialSettings.kbBookScopeMigrated) {
            migrationPatch.kbBookScopeMigrated = true;
          }
          if (Object.keys(migrationPatch).length > 0) {
            settingsStore.update(migrationPatch);
          }
        } catch (err) {
          console.error("[NovelStudio] KB scope migration failed:", err);
        }
      }
      draftStore =
        initFaultTolerantService(
          "DraftRecoveryStore",
          () =>
            new DraftRecoveryStore({
              storageDir: join(userDataDir, "draft-recovery")
            }),
          logAuxInitFailure
        ) ??
        new DraftRecoveryStore({
          storageDir: join(userDataDir, "draft-recovery-fallback")
        });
      sessionStore =
        initFaultTolerantService(
          "WorkspaceSessionStore",
          () =>
            new WorkspaceSessionStore({
              sessionPath: join(userDataDir, "workspace-sessions.json")
            }),
          logAuxInitFailure
        ) ??
        new WorkspaceSessionStore({
          sessionPath: join(userDataDir, "workspace-sessions-fallback.json")
        });

  assistantService = new AssistantService({
    userDataDir,
    settingsStore,
    providerManager,
    apiConnectionManager,
    harnessRegistry,
    cliRegistry,
    skillsManager,
    ...(shelfStore ? { referenceProvider: shelfStore } : {}),
    ...(kbStore ? { kbStore } : {}),
    ...(kbConnectorStore ? { kbConnectorStore } : {}),
    resolveAuthorizedBookScope: (scope) => {
      if (!scope) return undefined;
      const rawRoot = scope.bookRoot?.trim();
      const rawId = scope.bookId?.trim();
      if (!rawRoot && (!rawId || rawId === "__global__")) {
        return { bookRoot: null, bookId: "__global__", bookTitle: scope.bookTitle };
      }
      const scoped = resolveScopedBook(
        () => runtimeController?.getActiveRoot() ?? null,
        {
          bookRoot: rawRoot || undefined,
          bookId: rawId && rawId !== "__global__" ? rawId : undefined
        }
      );
      return {
        bookRoot: scoped.bookRoot,
        bookId: scoped.bookId,
        bookTitle: scope.bookTitle
      };
    },
    onEvent: (event) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("assistant:event", event);
      }
    },
    onBoardChanged: (event) => broadcastToBookWindows(event.bookRoot, "board:changed", event),
    onCardsChanged: (event) => broadcastToBookWindows(event.bookRoot, "cards:changed", event)
  });

  const expansionRunner = new StatelessExpansionRunner({
    settingsStore,
    providerManager,
    apiConnectionManager,
    cliRegistry,
    harnessRegistry,
    userDataDir
  });
  registerExpansionEngine((request, signal, onChunk) =>
    expansionRunner.generate(request, signal, onChunk)
  );

  runtimeController = new WorkspaceRuntimeController({
    settingsStore,
    getAllWindows: () => BrowserWindow.getAllWindows(),
    getMainWindow: () => mainWindow,
    openPopoutWindow,
    getPopoutFileBinding: (senderId) => popoutFileBindings.get(senderId) ?? null,
    getBoundPopoutRoot,
    onThemeChanged: (nextTheme) => updateMainWindowTitleBarOverlay(mainWindow, nextTheme),
    onEntryRenamed: ({ workspaceRoot, oldRelPath, newRelPath }) => {
      try {
        const mode = detectWorkspaceMode(workspaceRoot);
        const oldParts = oldRelPath.split("/").filter(Boolean);
        const newParts = newRelPath.split("/").filter(Boolean);

        if (mode === "single-book") {
          try {
            const synced = syncBookBoardLinks(
              workspaceRoot,
              [{ from: oldRelPath, to: newRelPath }],
              { syncCards: false }
            );
            if (synced.changed && synced.board) {
              broadcastToWorkspaceWindows(workspaceRoot, "board:changed", {
                bookId: ".",
                bookRoot: canonicalizePath(workspaceRoot),
                board: synced.board
              });
            }
          } catch (err) {
            console.error("[NovelStudio] onEntryRenamed board sync failed:", err);
          }
          try {
            const syncedForeshadows = syncBookForeshadowLinks(workspaceRoot, [
              { from: oldRelPath, to: newRelPath }
            ]);
            if (syncedForeshadows.changed && syncedForeshadows.store) {
              broadcastToWorkspaceWindows(workspaceRoot, "foreshadow:changed", {
                bookId: ".",
                bookRoot: canonicalizePath(workspaceRoot),
                store: syncedForeshadows.store
              });
            }
          } catch (err) {
            console.error("[NovelStudio] onEntryRenamed foreshadow sync failed:", err);
          }
          try {
            const syncedCards = syncBookCardLinks(workspaceRoot, [
              { from: oldRelPath, to: newRelPath }
            ]);
            if (syncedCards.changed && syncedCards.collection) {
              broadcastToWorkspaceWindows(workspaceRoot, "cards:changed", {
                bookId: ".",
                bookRoot: canonicalizePath(workspaceRoot),
                collection: syncedCards.collection
              });
            }
          } catch (err) {
            console.error("[NovelStudio] onEntryRenamed card sync failed:", err);
          }
          if (timeMachineService && oldParts[0] === MANUSCRIPT_DIR_NAME && oldParts.length >= 2) {
            timeMachineService.migratePathPrefix(workspaceRoot, oldRelPath, newRelPath);
          }
        } else if (oldParts.length === 1) {
          const oldBookRoot = canonicalizePath(join(workspaceRoot, oldRelPath));
          const newBookRoot = canonicalizePath(join(workspaceRoot, newRelPath));
          for (const [wcId, b] of popoutBoardBindings.entries()) {
            if (b.bookRoot === oldBookRoot) {
              popoutBoardBindings.set(wcId, { workspaceRoot: b.workspaceRoot, bookRoot: newBookRoot });
              const oldKey = `__popout_board__:${oldBookRoot}`;
              const newKey = `__popout_board__:${newBookRoot}`;
              const win = popoutWindows.get(oldKey);
              if (win) {
                popoutWindows.delete(oldKey);
                popoutWindows.set(newKey, win);
                if (!win.isDestroyed()) {
                  win.setTitle(`${newRelPath} · 白板 - ${APP_NAME}`);
                }
              }
            }
          }
          timeMachineService?.migrateBookRoot(
            join(workspaceRoot, oldRelPath),
            join(workspaceRoot, newRelPath)
          );
        } else if (oldParts.length >= 2 && oldParts[0] === newParts[0]) {
          const bookRoot = join(workspaceRoot, oldParts[0]);
          if (existsSync(bookRoot)) {
            const bookFrom = oldParts.slice(1).join("/");
            const bookTo = newParts.slice(1).join("/");
            try {
              const synced = syncBookBoardLinks(
                bookRoot,
                [{ from: bookFrom, to: bookTo }],
                { syncCards: false }
              );
              if (synced.changed && synced.board) {
                broadcastToWorkspaceWindows(workspaceRoot, "board:changed", {
                  bookId: oldParts[0],
                  bookRoot: canonicalizePath(bookRoot),
                  board: synced.board
                });
              }
            } catch (err) {
              console.error("[NovelStudio] onEntryRenamed board sync failed:", err);
            }
            try {
              const syncedForeshadows = syncBookForeshadowLinks(bookRoot, [
                { from: bookFrom, to: bookTo }
              ]);
              if (syncedForeshadows.changed && syncedForeshadows.store) {
                broadcastToWorkspaceWindows(workspaceRoot, "foreshadow:changed", {
                  bookId: oldParts[0],
                  bookRoot: canonicalizePath(bookRoot),
                  store: syncedForeshadows.store
                });
              }
            } catch (err) {
              console.error("[NovelStudio] onEntryRenamed foreshadow sync failed:", err);
            }
            try {
              const syncedCards = syncBookCardLinks(bookRoot, [
                { from: bookFrom, to: bookTo }
              ]);
              if (syncedCards.changed && syncedCards.collection) {
                broadcastToWorkspaceWindows(workspaceRoot, "cards:changed", {
                  bookId: oldParts[0],
                  bookRoot: canonicalizePath(bookRoot),
                  collection: syncedCards.collection
                });
              }
            } catch (err) {
              console.error("[NovelStudio] onEntryRenamed card sync failed:", err);
            }
            if (timeMachineService && oldParts.length >= 3 && oldParts[1] === MANUSCRIPT_DIR_NAME) {
              timeMachineService.migratePathPrefix(bookRoot, oldRelPath, newRelPath);
            }
          }
        }
      } catch (err) {
        console.error("[NovelStudio] onEntryRenamed sync failed:", err);
      }
    },
    onEntriesBatchRenamed: ({ workspaceRoot, pairs }) => {
      if (pairs.length === 0) return;
      const canonicalRoot = canonicalizePath(workspaceRoot);

      // Phase 1: collect affected popout bindings and detach old popoutWindows keys atomically
      const stagedWindows: Array<{
        wcId: number;
        newRel: string;
        newKey: string;
        win: BrowserWindow;
      }> = [];
      for (const [wcId, binding] of popoutFileBindings.entries()) {
        if (binding.workspaceRoot !== canonicalRoot) continue;
        const nextRel = applyRenamedPairsToPath(binding.relPath, pairs);
        if (nextRel === binding.relPath) continue;

        const oldKey = `${canonicalRoot}::${binding.relPath}`;
        const newKey = `${canonicalRoot}::${nextRel}`;
        const win = popoutWindows.get(oldKey);
        popoutFileBindings.set(wcId, { workspaceRoot: canonicalRoot, relPath: nextRel });
        if (win) {
          popoutWindows.delete(oldKey);
          stagedWindows.push({ wcId, newRel: nextRel, newKey, win });
        }
      }

      // Phase 2: re-attach popoutWindows under new keys (collision-free on swap renames)
      for (const item of stagedWindows) {
        popoutWindows.set(item.newKey, item.win);
        if (!item.win.isDestroyed()) {
          item.win.setTitle(`${stripDocExtension(basename(item.newRel))} - ${APP_NAME}`);
        }
      }

      try {
        draftStore?.migrateRelPaths(canonicalRoot, pairs);
      } catch {
        // ignore draft migration failure
      }

      broadcastToWindows("workspace:entriesRenamed", {
        workspaceRoot: canonicalRoot,
        pairs
      });
    },
    onChaptersNormalized: ({ workspaceRoot, bookRoot, dirRelPath, renamed }) => {
      if (renamed.length === 0) return;

      const boardPairs: WorkspaceRenamedPair[] = renamed.map((item) => ({
        from: dirRelPath === "." ? item.from : `${dirRelPath}/${item.from}`,
        to: dirRelPath === "." ? item.to : `${dirRelPath}/${item.to}`
      }));
      const canonicalBook = canonicalizePath(bookRoot);
      const mode = detectWorkspaceMode(workspaceRoot);
      const bookId = mode === "single-book" ? "." : basename(canonicalBook);

      try {
        const synced = syncBookBoardLinks(bookRoot, boardPairs, { syncCards: false });
        if (synced.changed && synced.board) {
          broadcastToWorkspaceWindows(workspaceRoot, "board:changed", {
            bookId,
            bookRoot: canonicalBook,
            board: synced.board
          });
        }
      } catch (err) {
        console.error("[NovelStudio] onChaptersNormalized board sync failed:", err);
      }

      try {
        const syncedForeshadows = syncBookForeshadowLinks(bookRoot, boardPairs);
        if (syncedForeshadows.changed && syncedForeshadows.store) {
          broadcastToWorkspaceWindows(workspaceRoot, "foreshadow:changed", {
            bookId,
            bookRoot: canonicalBook,
            store: syncedForeshadows.store
          });
        }
      } catch (err) {
        console.error("[NovelStudio] onChaptersNormalized foreshadow sync failed:", err);
      }

      try {
        const syncedCards = syncBookCardLinks(bookRoot, boardPairs);
        if (syncedCards.changed && syncedCards.collection) {
          broadcastToWorkspaceWindows(workspaceRoot, "cards:changed", {
            bookId,
            bookRoot: canonicalBook,
            collection: syncedCards.collection
          });
        }
      } catch (err) {
        console.error("[NovelStudio] onChaptersNormalized card sync failed:", err);
      }

      if (!timeMachineService) return;
      const token = randomUUID();
      const staged: Array<{ tmp: string; to: string }> = [];
      for (let i = 0; i < renamed.length; i++) {
        const item = renamed[i];
        const tmp = `${dirRelPath}/__ns_tm_${token}_${i}.md`;
        try {
          const moved = timeMachineService.migratePathPrefix(
            bookRoot,
            `${dirRelPath}/${item.from}`,
            tmp
          );
          if (moved > 0) staged.push({ tmp, to: `${dirRelPath}/${item.to}` });
        } catch {
          // ignore snapshot migration failure on individual chapter
        }
      }
      for (const item of staged) {
        try {
          timeMachineService.migratePathPrefix(bookRoot, item.tmp, item.to);
        } catch {
          // ignore snapshot migration failure on individual chapter
        }
      }
    },
    getProtectedPaths: () => [userDataDir, app.getPath("appData")],
    beforeDeleteBook: async (bookRoot) => {
      const canonicalBook = canonicalizePath(bookRoot);
      const windowsToClose = new Set<BrowserWindow>();

      for (const [wcId, binding] of popoutBoardBindings.entries()) {
        if (canonicalizePath(binding.bookRoot) === canonicalBook) {
          for (const win of popoutWindows.values()) {
            if (!win.isDestroyed() && win.webContents.id === wcId) {
              windowsToClose.add(win);
            }
          }
        }
      }
      for (const [wcId, binding] of popoutFileBindings.entries()) {
        const wsCanon = canonicalizePath(binding.workspaceRoot);
        const fileAbs = canonicalizePath(join(binding.workspaceRoot, binding.relPath));
        if (wsCanon === canonicalBook || isSameOrInside(canonicalBook, fileAbs)) {
          for (const win of popoutWindows.values()) {
            if (!win.isDestroyed() && win.webContents.id === wcId) {
              windowsToClose.add(win);
            }
          }
        }
      }
      for (const win of windowsToClose) {
        try {
          win.destroy();
        } catch {
          // ignore already destroyed popout window
        }
      }

      try {
        await assistantService?.stop({ bookRoot: canonicalBook });
      } catch {
        // ignore assistant stop error during deletion
      }
      try {
        timeMachineService?.closeBook(canonicalBook);
      } catch {
        // ignore time-machine close error
      }
      try {
        await kbStore?.stopWatchersUnder(canonicalBook);
      } catch {
        // ignore kb watcher stop error during deletion
      }
    },
    afterDeleteBook: async (bookRoot) => {
      const canonicalBook = canonicalizePath(bookRoot);
      try {
        draftStore?.clearWorkspaceDrafts(canonicalBook);
      } catch {
        // ignore draft cleanup error
      }
      try {
        kbStore?.cleanupBookScope(canonicalBook);
      } catch {
        // ignore kb mount cleanup error
      }
      try {
        kbConnectorStore?.cleanupBookScope(canonicalBook);
      } catch {
        // ignore kb connector cleanup error
      }
      void assistantService?.notifyConfigChanged();
    },
    onBookCreatedBindKbs: async (bookRoot, kbMountIds, kbConnectorIds) => {
      const canonicalBook = canonicalizePath(bookRoot);
      let boundAny = false;
      if (kbStore && Array.isArray(kbMountIds)) {
        for (const mountId of kbMountIds) {
          if (typeof mountId !== "string" || !mountId.trim()) continue;
          try {
            kbStore.updateMountScope({
              mountId: mountId.trim(),
              bookKey: canonicalBook,
              bookEnabled: true
            });
            boundAny = true;
          } catch {
            // ignore missing mount id
          }
        }
      }
      if (kbConnectorStore && Array.isArray(kbConnectorIds)) {
        for (const connectorId of kbConnectorIds) {
          if (typeof connectorId !== "string" || !connectorId.trim()) continue;
          try {
            kbConnectorStore.updateConnectorScope({
              id: connectorId.trim(),
              bookKey: canonicalBook,
              bookEnabled: true
            });
            boundAny = true;
          } catch {
            // ignore missing connector id
          }
        }
      }
      if (boundAny) {
        void assistantService?.notifyConfigChanged();
      }
    }
  });
  runtimeController.registerHandlers();

  registerEditorIpcHandlers({
    getWorkspaceRootForSender,
    statsDir: userDataDir,
    settingsStore,
    kbStore: kbStore ?? undefined,
    broadcastExpansionChunk: (event) => broadcastToWindows("expansion:chunk", event)
  });

  registerBoardIpcHandlers({
    getActiveRoot: () => runtimeController?.getActiveRoot() ?? null,
    getWorkspaceRootForSender,
    settingsStore,
    broadcastBoardChanged: (event) => broadcastToBookWindows(event.bookRoot, "board:changed", event),
    openBoardPopoutWindow,
    focusMainAndOpenFile: (relPath) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
        mainWindow.webContents.send("workspace:openFileInMain", relPath);
      }
    }
  });

  registerForeshadowIpcHandlers({
    getWorkspaceRootForSender,
    broadcastForeshadowChanged: (workspaceRoot, event) =>
      broadcastToWorkspaceWindows(workspaceRoot, "foreshadow:changed", event)
  });

  registerCardIpcHandlers({
    getWorkspaceRootForSender,
    broadcastCardsChanged: (workspaceRoot, event) =>
      broadcastToWorkspaceWindows(workspaceRoot, "cards:changed", event)
  });

  registerSettingsIpcHandlers({
    settingsStore,
    providerManager,
    apiConnectionManager,
    harnessRegistry,
    cliRegistry,
    skillsManager,
    getMainWindow: () => mainWindow,
    onConfigChanged: () => assistantService?.notifyConfigChanged(),
    onThemeChanged: (nextTheme) => updateMainWindowTitleBarOverlay(mainWindow, nextTheme),
    onUpdaterConfigChanged: (updated) => updaterService?.updateSourcePreferences(updated)
  });

  registerAssistantIpcHandlers(assistantService, {
    getMainWindow: () => mainWindow,
    getWorkspaceRootForSender
  });

  registerM5IpcHandlers({
    shelfStore,
    timeMachine: timeMachineService,
    getWorkspaceRootForSender,
    getMainWindow: () => mainWindow
  });

  registerKbIpcHandlers({
    kbStore,
    settingsStore,
    getMainWindow: () => mainWindow,
    getWorkspaceRootForSender,
    getBoundBookRootForSender,
    onKbChanged: () => assistantService?.notifyConfigChanged()
  });

  if (kbConnectorStore) {
    registerKbConnectorIpcHandlers({
      connectorStore: kbConnectorStore,
      settingsStore,
      apiConnectionManager,
      providerManager,
      getMainWindow: () => mainWindow,
      getWorkspaceRootForSender,
      getBoundBookRootForSender,
      onKbChanged: () => assistantService?.notifyConfigChanged()
    });
  }

  registerSessionIpcHandlers({
    draftStore,
    sessionStore,
    settingsStore,
    getWorkspaceRootForSender,
    getMainWindow: () => mainWindow,
    getPopoutFileBinding: (senderId) => popoutFileBindings.get(senderId) ?? null
  });

  updaterService = new AppUpdaterService({
    currentVersion: app.getVersion() || APP_VERSION_FALLBACK,
    isPackaged: app.isPackaged,
    userDataDir,
    getSourcePreferences: () => settingsStore.load(),
    onStateChange: (state) => broadcastToWindows("updater:stateChanged", state),
    prepareForInstallQuit: async () => {
      const approved = await closeCoordinator.requestAllWindowsApprovalForInstall();
      if (!approved) return false;
      appIsQuitting = true;
      closeCoordinator.setQuitReady(true);
      // Do NOT dispose services prematurely here — actual bounded cleanup runs in `will-quit`
      // once Electron commits to quitting, so a failed quitAndInstall() leaves the app intact.
      return true;
    },
    onInstallQuitFailed: () => {
      appIsQuitting = false;
      closeCoordinator.setQuitReady(false);
      broadcastToWindows("window:quitCancelled", {});
    },
    openExternalUrl: async (url) => {
      await shell.openExternal(url);
    }
  });
  registerUpdaterIpcHandlers(updaterService, {
    getMainWindow: () => mainWindow
  });
  updaterService.scheduleStartupCheck(initialSettings.autoCheckUpdates !== false);

  mainWindow = createMainWindow(initialSettings.theme);

  app.on("activate", () => {
    singleInstanceController.handleSecondInstance();
  });
    } catch (err) {
      console.error("[NovelStudio] Fatal startup error:", err);
      const detail = err instanceof Error ? err.message : String(err);
      try {
        dialog.showErrorBox(
          `${APP_NAME}启动失败`,
          `应用初始化时发生异常，已自动退出以避免后台残留进程。\n\n错误信息：${detail}`
        );
      } catch {
        // ignore dialog errors in headless environments
      }
      appIsQuitting = true;
      app.exit(1);
    }
  });

  app.on("before-quit", (e) => {
    const allowNow = closeCoordinator.handleBeforeQuit();
    if (!allowNow) {
      e.preventDefault();
      return;
    }
    appIsQuitting = true;
  });

  app.on("will-quit", (e) => {
    appIsQuitting = true;
    if (!cleanupDone) {
      e.preventDefault();
      void runAppCleanupOnce().finally(() => {
        app.quit();
      });
    }
  });

  app.on("quit", () => {
    cancelHardExitWatchdog?.();
    cancelHardExitWatchdog = scheduleHardExitWatchdog((code) => process.exit(code), 1500);
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      appIsQuitting = true;
      closeCoordinator.setQuitReady(true);
      void runAppCleanupOnce().finally(() => {
        app.quit();
      });
    }
  });
}

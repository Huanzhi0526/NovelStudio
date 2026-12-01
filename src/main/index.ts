import { app, BrowserWindow, ipcMain, safeStorage, shell } from "electron";
import { randomUUID } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { APP_ID, APP_NAME, APP_VERSION_FALLBACK, MANUSCRIPT_DIR_NAME } from "../shared/brand";
import type { AppInfo, IpcResult, WorkspaceRenamedPair } from "../shared/types";
import { AssistantService } from "./agent/assistant-service";
import { HarnessRegistry } from "./agent/harness-registry";
import { SkillsManager } from "./agent/skills-manager";
import { BookTimeMachineService } from "./book/time-machine";
import { detectWorkspaceMode } from "./book/workspace-scope";
import { registerAssistantIpcHandlers } from "./ipc/assistant-ipc";
import { registerBoardIpcHandlers } from "./ipc/board-ipc";
import { registerEditorIpcHandlers, resolveScopedBook } from "./ipc/editor-ipc";
import { assertTrustedIpcSender } from "./ipc/ipc-guard";
import { registerM5IpcHandlers } from "./ipc/m5-ipc";
import { registerSettingsIpcHandlers } from "./ipc/settings-ipc";
import { registerUpdaterIpcHandlers } from "./ipc/updater-ipc";
import { WorkspaceRuntimeController } from "./ipc/workspace-ipc";
import { DirectExpansionEngine } from "./llm/direct-expansion";
import { registerExpansionEngine } from "./llm/expansion-contract";
import { ProviderManager } from "./llm/provider-presets";
import { ReferenceShelfStore } from "./reference/shelf-store";
import { SecretVault } from "./secret-vault";
import { AppUpdaterService } from "./updater/app-updater";
import { AppSettingsStore } from "./workspace/app-settings-store";

let mainWindow: BrowserWindow | null = null;
const popoutWindows = new Map<string, BrowserWindow>();
const popoutFileBindings = new Map<number, { workspaceRoot: string; relPath: string }>();
const popoutBoardBindings = new Map<number, { workspaceRoot: string; bookRoot: string }>();
let runtimeController: WorkspaceRuntimeController | null = null;
let assistantService: AssistantService | null = null;
let shelfStore: ReferenceShelfStore | null = null;
let timeMachineService: BookTimeMachineService | null = null;
let updaterService: AppUpdaterService | null = null;
let cleanupPromise: Promise<void> | null = null;
let quitReady = false;

function runAppCleanupOnce(): Promise<void> {
  if (!cleanupPromise) {
    const cleanupAll = async () => {
      updaterService?.dispose();
      await Promise.allSettled([
        assistantService?.dispose(),
        runtimeController?.dispose()
      ]);
      shelfStore?.close();
      timeMachineService?.closeAll();
    };
    const delay = (ms: number) => new Promise<void>((resolveDelay) => setTimeout(resolveDelay, ms));
    cleanupPromise = Promise.race([cleanupAll(), delay(3000)]);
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
}

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1400,
    height: 880,
    minWidth: 960,
    minHeight: 640,
    title: APP_NAME,
    show: false,
    webPreferences: createSharedWebPreferences()
  });

  attachExternalLinkHandler(win);
  win.once("ready-to-show", () => {
    win.show();
  });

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
    show: false,
    webPreferences: createSharedWebPreferences()
  });

  const wcId = win.webContents.id;
  popoutWindows.set(key, win);
  popoutFileBindings.set(wcId, { workspaceRoot: canonicalRoot, relPath });
  attachExternalLinkHandler(win);
  win.once("ready-to-show", () => {
    win.show();
  });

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
    title: payload?.title ? `${payload.title} · 故事看板 - ${APP_NAME}` : `故事看板 - ${APP_NAME}`,
    show: false,
    webPreferences: createSharedWebPreferences()
  });

  const wcId = win.webContents.id;
  popoutWindows.set(key, win);
  if (payload?.workspaceRoot && canonicalBookRoot) {
    popoutBoardBindings.set(wcId, {
      workspaceRoot: canonicalizePath(payload.workspaceRoot),
      bookRoot: canonicalBookRoot
    });
  }
  attachExternalLinkHandler(win);
  win.once("ready-to-show", () => {
    win.show();
  });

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
if (process.platform === "win32") {
  app.setAppUserModelId(APP_ID);
}

app.whenReady().then(() => {
  registerAppIpc();
  const userDataDir = app.getPath("userData");
  const settingsStore = new AppSettingsStore({
    settingsPath: join(userDataDir, "settings.json")
  });
  const secretVault = new SecretVault({
    vaultPath: join(userDataDir, "secrets.vault"),
    safeStorage
  });
  const providerManager = new ProviderManager(secretVault, settingsStore);
  const harnessRegistry = new HarnessRegistry({ userDataDir });
  const skillsManager = new SkillsManager(join(userDataDir, "skills"));
  const initialSettings = settingsStore.load();

  shelfStore = new ReferenceShelfStore({
    dbPath: join(userDataDir, "reference-shelf", "shelf.sqlite"),
    initialExternalDbPath: initialSettings.externalReferenceDbPath ?? null,
    onExternalDbPathChanged: (nextPath) => {
      settingsStore.update({ externalReferenceDbPath: nextPath });
    }
  });
  timeMachineService = new BookTimeMachineService({
    storageDir: join(userDataDir, "time-machine")
  });

  assistantService = new AssistantService({
    userDataDir,
    settingsStore,
    providerManager,
    harnessRegistry,
    skillsManager,
    referenceProvider: shelfStore,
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
    onEvent: (event) => broadcastToWindows("assistant:event", event),
    onBoardChanged: (event) => broadcastToWindows("board:changed", event)
  });

  const directExpansion = new DirectExpansionEngine({
    providerManager,
    acpFallback: (params) => assistantService!.runOneShotAcpExpansion(params)
  });
  registerExpansionEngine((request, signal, onChunk) =>
    directExpansion.generate(request, signal, onChunk)
  );

  runtimeController = new WorkspaceRuntimeController({
    settingsStore,
    getAllWindows: () => BrowserWindow.getAllWindows(),
    getMainWindow: () => mainWindow,
    openPopoutWindow,
    getPopoutFileBinding: (senderId) => popoutFileBindings.get(senderId) ?? null,
    getBoundPopoutRoot,
    onEntryRenamed: ({ workspaceRoot, oldRelPath, newRelPath }) => {
      if (!timeMachineService) return;
      try {
        const mode = detectWorkspaceMode(workspaceRoot);
        const oldParts = oldRelPath.split("/").filter(Boolean);
        if (mode === "single-book") {
          if (oldParts[0] === MANUSCRIPT_DIR_NAME && oldParts.length >= 2) {
            timeMachineService.migratePathPrefix(workspaceRoot, oldRelPath, newRelPath);
          }
        } else if (oldParts.length === 1) {
          timeMachineService.migrateBookRoot(
            join(workspaceRoot, oldRelPath),
            join(workspaceRoot, newRelPath)
          );
        } else if (oldParts.length >= 3 && oldParts[1] === MANUSCRIPT_DIR_NAME) {
          const bookRoot = join(workspaceRoot, oldParts[0]);
          if (existsSync(bookRoot)) {
            timeMachineService.migratePathPrefix(bookRoot, oldRelPath, newRelPath);
          }
        }
      } catch {
        // ignore snapshot migration failure on non-manuscript entries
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
          item.win.setTitle(`${basename(item.newRel)} - ${APP_NAME}`);
        }
      }

      broadcastToWindows("workspace:entriesRenamed", {
        workspaceRoot: canonicalRoot,
        pairs
      });
    },
    onChaptersNormalized: ({ bookRoot, dirRelPath, renamed }) => {
      if (!timeMachineService || renamed.length === 0) return;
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
    }
  });
  runtimeController.registerHandlers();

  registerEditorIpcHandlers({
    getWorkspaceRootForSender,
    statsDir: userDataDir,
    broadcastExpansionChunk: (event) => broadcastToWindows("expansion:chunk", event)
  });

  registerBoardIpcHandlers({
    getActiveRoot: () => runtimeController?.getActiveRoot() ?? null,
    getWorkspaceRootForSender,
    broadcastBoardChanged: (event) => broadcastToWindows("board:changed", event),
    openBoardPopoutWindow,
    focusMainAndOpenFile: (relPath) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
        mainWindow.webContents.send("workspace:openFileInMain", relPath);
      }
    }
  });

  registerSettingsIpcHandlers({
    settingsStore,
    providerManager,
    harnessRegistry,
    skillsManager,
    getMainWindow: () => mainWindow,
    onConfigChanged: () => assistantService?.notifyConfigChanged()
  });

  registerAssistantIpcHandlers(assistantService);

  registerM5IpcHandlers({
    shelfStore,
    timeMachine: timeMachineService,
    getWorkspaceRootForSender,
    getMainWindow: () => mainWindow
  });

  updaterService = new AppUpdaterService({
    currentVersion: app.getVersion() || APP_VERSION_FALLBACK,
    isPackaged: app.isPackaged,
    onStateChange: (state) => broadcastToWindows("updater:stateChanged", state),
    prepareForInstallQuit: async () => {
      quitReady = true;
      await runAppCleanupOnce();
    },
    openExternalUrl: async (url) => {
      await shell.openExternal(url);
    }
  });
  registerUpdaterIpcHandlers(updaterService);
  updaterService.scheduleStartupCheck(initialSettings.autoCheckUpdates !== false);

  mainWindow = createMainWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createMainWindow();
    }
  });
});

app.on("before-quit", (e) => {
  if (!quitReady) {
    e.preventDefault();
    quitReady = true;
    void runAppCleanupOnce().finally(() => {
      app.quit();
    });
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

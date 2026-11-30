import { app, BrowserWindow, ipcMain, safeStorage, shell } from "electron";
import { join } from "node:path";
import { APP_ID, APP_NAME, APP_VERSION_FALLBACK } from "../shared/brand";
import type { AppInfo, IpcResult } from "../shared/types";
import { AssistantService } from "./agent/assistant-service";
import { HarnessRegistry } from "./agent/harness-registry";
import { SkillsManager } from "./agent/skills-manager";
import { BookTimeMachineService } from "./book/time-machine";
import { registerAssistantIpcHandlers } from "./ipc/assistant-ipc";
import { registerBoardIpcHandlers } from "./ipc/board-ipc";
import { registerEditorIpcHandlers } from "./ipc/editor-ipc";
import { registerM5IpcHandlers } from "./ipc/m5-ipc";
import { registerSettingsIpcHandlers } from "./ipc/settings-ipc";
import { WorkspaceRuntimeController } from "./ipc/workspace-ipc";
import { DirectExpansionEngine } from "./llm/direct-expansion";
import { registerExpansionEngine } from "./llm/expansion-contract";
import { ProviderManager } from "./llm/provider-presets";
import { ReferenceShelfStore } from "./reference/shelf-store";
import { SecretVault } from "./secret-vault";
import { AppSettingsStore } from "./workspace/app-settings-store";

let mainWindow: BrowserWindow | null = null;
const popoutWindows = new Map<string, BrowserWindow>();
let runtimeController: WorkspaceRuntimeController | null = null;
let assistantService: AssistantService | null = null;
let shelfStore: ReferenceShelfStore | null = null;
let timeMachineService: BookTimeMachineService | null = null;

function broadcastToWindows(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

function attachExternalLinkHandler(win: BrowserWindow): void {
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
  ipcMain.handle("app:getInfo", (): IpcResult<AppInfo> => {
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

function openPopoutWindow(relPath: string, title?: string): number {
  const existing = popoutWindows.get(relPath);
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

  popoutWindows.set(relPath, win);
  attachExternalLinkHandler(win);
  win.once("ready-to-show", () => {
    win.show();
  });

  const hash = `popout?file=${encodeURIComponent(relPath)}`;
  loadRendererTarget(win, hash);

  win.on("closed", () => {
    if (popoutWindows.get(relPath) === win) {
      popoutWindows.delete(relPath);
    }
  });

  return win.id;
}

function openBoardPopoutWindow(payload?: {
  bookId?: string;
  bookRoot?: string;
  tab?: string;
  title?: string;
}): number {
  const key = `__popout_board__:${payload?.bookRoot ?? "active"}`;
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

  popoutWindows.set(key, win);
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
    if (popoutWindows.get(key) === win) {
      popoutWindows.delete(key);
    }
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
    openPopoutWindow
  });
  runtimeController.registerHandlers();

  registerEditorIpcHandlers({
    getActiveRoot: () => runtimeController?.getActiveRoot() ?? null,
    statsDir: userDataDir,
    broadcastExpansionChunk: (event) => broadcastToWindows("expansion:chunk", event)
  });

  registerBoardIpcHandlers({
    getActiveRoot: () => runtimeController?.getActiveRoot() ?? null,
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
    getActiveRoot: () => runtimeController?.getActiveRoot() ?? null,
    getMainWindow: () => mainWindow
  });

  mainWindow = createMainWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createMainWindow();
    }
  });
});

app.on("before-quit", () => {
  if (assistantService) {
    void assistantService.dispose();
  }
  if (runtimeController) {
    void runtimeController.dispose();
  }
  shelfStore?.close();
  timeMachineService?.closeAll();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

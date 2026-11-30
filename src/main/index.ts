import { app, BrowserWindow, ipcMain, safeStorage } from "electron";
import { join } from "node:path";
import { APP_ID, APP_NAME, APP_VERSION_FALLBACK } from "../shared/brand";
import type { AppInfo, IpcResult } from "../shared/types";
import { AssistantService } from "./agent/assistant-service";
import { HarnessRegistry } from "./agent/harness-registry";
import { SkillsManager } from "./agent/skills-manager";
import { registerAssistantIpcHandlers } from "./ipc/assistant-ipc";
import { registerEditorIpcHandlers } from "./ipc/editor-ipc";
import { registerSettingsIpcHandlers } from "./ipc/settings-ipc";
import { WorkspaceRuntimeController } from "./ipc/workspace-ipc";
import { DirectExpansionEngine } from "./llm/direct-expansion";
import { registerExpansionEngine } from "./llm/expansion-contract";
import { ProviderManager } from "./llm/provider-presets";
import { SecretVault } from "./secret-vault";
import { AppSettingsStore } from "./workspace/app-settings-store";

let mainWindow: BrowserWindow | null = null;
const popoutWindows = new Map<string, BrowserWindow>();
let runtimeController: WorkspaceRuntimeController | null = null;
let assistantService: AssistantService | null = null;

function broadcastToWindows(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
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

  assistantService = new AssistantService({
    userDataDir,
    settingsStore,
    providerManager,
    harnessRegistry,
    skillsManager,
    onEvent: (event) => broadcastToWindows("assistant:event", event)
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

  registerSettingsIpcHandlers({
    settingsStore,
    providerManager,
    harnessRegistry,
    skillsManager,
    getMainWindow: () => mainWindow,
    onConfigChanged: () => assistantService?.notifyConfigChanged()
  });

  registerAssistantIpcHandlers(assistantService);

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
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

import { app, BrowserWindow, ipcMain } from "electron";
import { join } from "node:path";
import { APP_ID, APP_NAME, APP_VERSION_FALLBACK } from "../shared/brand";
import type { AppInfo, IpcResult } from "../shared/types";
import { registerEditorIpcHandlers } from "./ipc/editor-ipc";
import { WorkspaceRuntimeController } from "./ipc/workspace-ipc";
import { AppSettingsStore } from "./workspace/app-settings-store";

let mainWindow: BrowserWindow | null = null;
const popoutWindows = new Map<string, BrowserWindow>();
let runtimeController: WorkspaceRuntimeController | null = null;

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
  const settingsStore = new AppSettingsStore({
    settingsPath: join(app.getPath("userData"), "settings.json")
  });
  runtimeController = new WorkspaceRuntimeController({
    settingsStore,
    getAllWindows: () => BrowserWindow.getAllWindows(),
    getMainWindow: () => mainWindow,
    openPopoutWindow
  });
  runtimeController.registerHandlers();
  registerEditorIpcHandlers({
    getActiveRoot: () => runtimeController?.getActiveRoot() ?? null,
    statsDir: app.getPath("userData")
  });

  mainWindow = createMainWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createMainWindow();
    }
  });
});

app.on("before-quit", () => {
  if (runtimeController) {
    void runtimeController.dispose();
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

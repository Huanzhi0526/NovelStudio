import { app, BrowserWindow, clipboard, ipcMain } from "electron";
import { APP_ID, APP_NAME, APP_VERSION_FALLBACK } from "../../shared/brand";
import type { AppInfo, IpcResult } from "../../shared/types";
import { assertTrustedIpcSender } from "../ipc/ipc-guard";
import { canonicalizePath } from "../utils/path-utils";
import type { MainWindowManager } from "./window-manager";

export interface AppIpcDeps {
  windowManager: MainWindowManager;
  getActiveWorkspaceRoot: () => string | null;
}

export function registerAppIpc(deps: AppIpcDeps): void {
  const { windowManager } = deps;
  const { closeCoordinator, popoutFileBindings } = windowManager;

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
        closeCoordinator.handleConfirmClose(
          event.sender.id,
          payload.requestId,
          Boolean(payload.allow)
        );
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

  ipcMain.handle("window:getDirtyPopoutPaths", (event): IpcResult<string[]> => {
    assertTrustedIpcSender(event, {
      requireMainWindow: true,
      mainWindow: windowManager.mainWindow
    });
    const root = deps.getActiveWorkspaceRoot();
    if (!root) return { ok: true, data: [] };
    return { ok: true, data: closeCoordinator.getDirtyPopoutPaths(canonicalizePath(root)) };
  });

  ipcMain.handle("window:minimize", (event): IpcResult<{ ok: boolean }> => {
    assertTrustedIpcSender(event);
    const win = BrowserWindow.fromWebContents(event.sender) ?? windowManager.mainWindow;
    if (win && !win.isDestroyed()) {
      win.minimize();
    }
    return { ok: true, data: { ok: true } };
  });

  ipcMain.handle("window:toggleMaximize", (event): IpcResult<{ maximized: boolean }> => {
    assertTrustedIpcSender(event);
    const win = BrowserWindow.fromWebContents(event.sender) ?? windowManager.mainWindow;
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
    const win = BrowserWindow.fromWebContents(event.sender) ?? windowManager.mainWindow;
    if (win && !win.isDestroyed()) {
      win.close();
    }
    return { ok: true, data: { ok: true } };
  });

  ipcMain.handle("window:isMaximized", (event): IpcResult<{ maximized: boolean }> => {
    assertTrustedIpcSender(event);
    const win = BrowserWindow.fromWebContents(event.sender) ?? windowManager.mainWindow;
    return {
      ok: true,
      data: { maximized: Boolean(win && !win.isDestroyed() && win.isMaximized()) }
    };
  });

  ipcMain.handle("clipboard:readText", (event): IpcResult<string> => {
    assertTrustedIpcSender(event);
    return { ok: true, data: clipboard.readText() };
  });
}

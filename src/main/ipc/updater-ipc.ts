import { BrowserWindow, ipcMain } from "electron";
import type { IpcResult, UpdateStateSnapshot } from "../../shared/types";
import type { AppUpdaterService } from "../updater/app-updater";
import { assertTrustedIpcSender } from "./ipc-guard";

export interface UpdaterIpcOptions {
  getMainWindow?: () => BrowserWindow | null;
}

function wrapIpc<T>(fn: () => T | Promise<T>): Promise<IpcResult<T>> {
  return Promise.resolve()
    .then(fn)
    .then((data): IpcResult<T> => ({ ok: true, data }))
    .catch((err): IpcResult<T> => {
      if (err instanceof Error) {
        const code = "code" in err && typeof err.code === "string" ? err.code : undefined;
        return { ok: false, error: err.message, ...(code ? { code } : {}) };
      }
      return { ok: false, error: String(err) };
    });
}

export function registerUpdaterIpcHandlers(
  updaterService: AppUpdaterService,
  options?: UpdaterIpcOptions
): void {
  const mainGuard = () => ({
    requireMainWindow: true as const,
    mainWindow: options?.getMainWindow?.() ?? null
  });

  ipcMain.handle("updater:getState", (event): Promise<IpcResult<UpdateStateSnapshot>> =>
    wrapIpc(() => {
      assertTrustedIpcSender(event);
      return updaterService.getState();
    })
  );

  ipcMain.handle(
    "updater:check",
    (event, checkOptions?: { silent?: boolean }): Promise<IpcResult<UpdateStateSnapshot>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        return updaterService.checkForUpdates({ silent: Boolean(checkOptions?.silent) });
      })
  );

  ipcMain.handle("updater:download", (event): Promise<IpcResult<UpdateStateSnapshot>> =>
    wrapIpc(() => {
      assertTrustedIpcSender(event, mainGuard());
      return updaterService.downloadUpdate();
    })
  );

  ipcMain.handle("updater:install", (event): Promise<IpcResult<{ started: boolean }>> =>
    wrapIpc(() => {
      assertTrustedIpcSender(event, mainGuard());
      return updaterService.installUpdate();
    })
  );

  ipcMain.handle("updater:openReleasePage", (event): Promise<IpcResult<{ url: string }>> =>
    wrapIpc(() => {
      assertTrustedIpcSender(event);
      return updaterService.openReleasePage();
    })
  );

  ipcMain.handle("updater:openWebsite", (event): Promise<IpcResult<{ url: string }>> =>
    wrapIpc(() => {
      assertTrustedIpcSender(event);
      return updaterService.openOfficialWebsite();
    })
  );

  ipcMain.handle("updater:openDownloadUrl", (event): Promise<IpcResult<{ url: string }>> =>
    wrapIpc(() => {
      assertTrustedIpcSender(event);
      return updaterService.openDownloadUrl();
    })
  );
}

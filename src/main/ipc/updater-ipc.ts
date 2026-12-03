import { ipcMain } from "electron";
import type { IpcResult, UpdateStateSnapshot } from "../../shared/types";
import type { AppUpdaterService } from "../updater/app-updater";
import { assertTrustedIpcSender } from "./ipc-guard";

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

export function registerUpdaterIpcHandlers(updaterService: AppUpdaterService): void {
  ipcMain.handle("updater:getState", (event): Promise<IpcResult<UpdateStateSnapshot>> =>
    wrapIpc(() => {
      assertTrustedIpcSender(event);
      return updaterService.getState();
    })
  );

  ipcMain.handle(
    "updater:check",
    (event, options?: { silent?: boolean }): Promise<IpcResult<UpdateStateSnapshot>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        return updaterService.checkForUpdates({ silent: Boolean(options?.silent) });
      })
  );

  ipcMain.handle("updater:download", (event): Promise<IpcResult<UpdateStateSnapshot>> =>
    wrapIpc(() => {
      assertTrustedIpcSender(event);
      return updaterService.downloadUpdate();
    })
  );

  ipcMain.handle("updater:install", (event): Promise<IpcResult<{ started: boolean }>> =>
    wrapIpc(() => {
      assertTrustedIpcSender(event);
      return updaterService.installUpdate();
    })
  );

  ipcMain.handle("updater:openReleasePage", (event): Promise<IpcResult<{ url: string }>> =>
    wrapIpc(() => {
      assertTrustedIpcSender(event);
      return updaterService.openReleasePage();
    })
  );

  ipcMain.handle("updater:openDownloadUrl", (event): Promise<IpcResult<{ url: string }>> =>
    wrapIpc(() => {
      assertTrustedIpcSender(event);
      return updaterService.openDownloadUrl();
    })
  );
}

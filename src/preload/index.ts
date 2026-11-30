import { contextBridge, ipcRenderer } from "electron";
import type { AppInfo, IpcResult } from "../shared/types";

export interface NovelBridgeApi {
  readonly platform: NodeJS.Platform;
  getAppInfo(): Promise<IpcResult<AppInfo>>;
}

const novelApi: NovelBridgeApi = {
  platform: process.platform,
  getAppInfo: (): Promise<IpcResult<AppInfo>> => ipcRenderer.invoke("app:getInfo")
};

contextBridge.exposeInMainWorld("novelApi", novelApi);

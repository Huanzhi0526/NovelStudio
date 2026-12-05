import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { AppInfo, IpcResult } from "../shared/types";
import { createAgentBridge, type AgentBridgeSlice } from "./agent-bridge";
import { createBookBridge, type BookBridgeSlice } from "./book-bridge";
import { createEventsBridge, type EventsBridgeSlice } from "./events-bridge";
import { createKbBridge, type KbBridgeSlice } from "./kb-bridge";
import { createWorkspaceBridge, type WorkspaceBridgeSlice } from "./workspace-bridge";

export interface NovelBridgeApi
  extends WorkspaceBridgeSlice,
    BookBridgeSlice,
    AgentBridgeSlice,
    KbBridgeSlice,
    EventsBridgeSlice {
  readonly platform: NodeJS.Platform;
  getPathForFile(file: File): string;
  getAppInfo(): Promise<IpcResult<AppInfo>>;
}

const novelApi: NovelBridgeApi = {
  platform: process.platform,
  getPathForFile: (file: File): string => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return "";
    }
  },
  getAppInfo: (): Promise<IpcResult<AppInfo>> => ipcRenderer.invoke("app:getInfo"),
  ...createWorkspaceBridge(),
  ...createBookBridge(),
  ...createAgentBridge(),
  ...createKbBridge(),
  ...createEventsBridge()
};

contextBridge.exposeInMainWorld("novelApi", novelApi);

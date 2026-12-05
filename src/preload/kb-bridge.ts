import { ipcRenderer } from "electron";
import type {
  IpcResult,
  KbConnectorAddPayload,
  KbConnectorOverview,
  KbConnectorPickLocalResult,
  KbConnectorStatus,
  KbConnectorUpdatePayload,
  KbDocKind,
  KbMountStatus,
  KbOnboardingResult,
  KbOverview,
  KbPickMountResult,
  KbReadDocResult,
  KbReadRangeResult,
  KbSearchResult,
  KbTreeResult,
  ReferenceImportDialogResult,
  ReferencePickExternalDbResult,
  ReferenceReadRangeResult,
  ReferenceSearchResult,
  ReferenceShelfOverview,
  ReferenceSourceKind,
  ReferenceWorkInfo
} from "../shared/types";

export interface KbBridgeSlice {
  reference: {
    listOverview(): Promise<IpcResult<ReferenceShelfOverview>>;
    importDialog(): Promise<IpcResult<ReferenceImportDialogResult>>;
    importFile(filePath: string): Promise<IpcResult<ReferenceWorkInfo>>;
    deleteWork(workId: string): Promise<IpcResult<ReferenceShelfOverview>>;
    search(payload: {
      query: string;
      mode?: string;
      workIds?: string[];
      categories?: string[];
      limit?: number;
    }): Promise<IpcResult<ReferenceSearchResult>>;
    readRange(payload: {
      workId?: string;
      volumeId: string;
      revisionId?: string;
      source?: ReferenceSourceKind;
      startOrdinal?: number;
      endOrdinal?: number;
      beforeCount?: number;
      afterCount?: number;
    }): Promise<IpcResult<ReferenceReadRangeResult>>;
    setExternalDb(dbPath: string | null): Promise<IpcResult<ReferenceShelfOverview>>;
    pickExternalDb(): Promise<IpcResult<ReferencePickExternalDbResult>>;
  };
  kb: {
    getOverview(bookKey?: string | null): Promise<IpcResult<KbOverview>>;
    pickAndAddMount(payload?: {
      bookKey?: string | null;
      rootPath?: string;
      name?: string;
      enabledByDefault?: boolean;
      enableForBook?: boolean;
    }): Promise<IpcResult<KbPickMountResult>>;
    removeMount(payload: { mountId: string; bookKey?: string | null }): Promise<IpcResult<KbOverview>>;
    updateMountScope(payload: {
      mountId: string;
      enabledByDefault?: boolean;
      bookKey?: string | null;
      bookEnabled?: boolean | null;
      name?: string;
    }): Promise<IpcResult<KbOverview>>;
    syncMount(payload: { mountId: string; bookKey?: string | null }): Promise<IpcResult<KbMountStatus>>;
    syncAll(bookKey?: string | null): Promise<IpcResult<KbOverview>>;
    listTree(payload?: {
      bookKey?: string | null;
      mountId?: string;
      folderPrefix?: string;
      docKind?: KbDocKind;
      limit?: number;
    }): Promise<IpcResult<KbTreeResult>>;
    search(payload: {
      query: string;
      bookKey?: string | null;
      mountId?: string;
      folderPrefix?: string;
      docKind?: KbDocKind;
      limit?: number;
    }): Promise<IpcResult<KbSearchResult>>;
    readDoc(docId: string, bookKey?: string | null): Promise<IpcResult<KbReadDocResult>>;
    readRange(payload: {
      docId: string;
      bookKey?: string | null;
      startIdx?: number;
      endIdx?: number;
      beforeCount?: number;
      afterCount?: number;
    }): Promise<IpcResult<KbReadRangeResult>>;
  };
  kbConnector: {
    getOverview(bookKey?: string | null): Promise<IpcResult<KbConnectorOverview>>;
    pickLocalPath(payload?: {
      mode?: "directory" | "sqlite-file";
    }): Promise<IpcResult<KbConnectorPickLocalResult>>;
    add(
      payload: KbConnectorAddPayload
    ): Promise<IpcResult<{ connector: KbConnectorStatus; overview: KbConnectorOverview }>>;
    update(
      payload: KbConnectorUpdatePayload
    ): Promise<IpcResult<{ connector: KbConnectorStatus; overview: KbConnectorOverview }>>;
    remove(payload: { id: string; bookKey?: string | null }): Promise<IpcResult<KbConnectorOverview>>;
    updateScope(payload: {
      id: string;
      enabledByDefault?: boolean;
      bookKey?: string | null;
      bookEnabled?: boolean | null;
      name?: string;
    }): Promise<IpcResult<KbConnectorOverview>>;
    onboard(payload: {
      id: string;
      bookKey?: string | null;
    }): Promise<IpcResult<KbOnboardingResult & { overview: KbConnectorOverview }>>;
    readProfile(payload: { id: string }): Promise<IpcResult<{ id: string; content: string }>>;
    saveProfile(payload: {
      id: string;
      content: string;
      bookKey?: string | null;
    }): Promise<IpcResult<{ id: string; content: string; overview: KbConnectorOverview }>>;
  };
}

export function createKbBridge(): KbBridgeSlice {
  return {
    reference: {
      listOverview: () => ipcRenderer.invoke("reference:listOverview"),
      importDialog: () => ipcRenderer.invoke("reference:importDialog"),
      importFile: (filePath) => ipcRenderer.invoke("reference:importFile", filePath),
      deleteWork: (workId) => ipcRenderer.invoke("reference:deleteWork", workId),
      search: (payload) => ipcRenderer.invoke("reference:search", payload),
      readRange: (payload) => ipcRenderer.invoke("reference:readRange", payload),
      setExternalDb: (dbPath) => ipcRenderer.invoke("reference:setExternalDb", dbPath),
      pickExternalDb: () => ipcRenderer.invoke("reference:pickExternalDb")
    },
    kb: {
      getOverview: (bookKey) => ipcRenderer.invoke("kb:getOverview", bookKey),
      pickAndAddMount: (payload) => ipcRenderer.invoke("kb:pickAndAddMount", payload),
      removeMount: (payload) => ipcRenderer.invoke("kb:removeMount", payload),
      updateMountScope: (payload) => ipcRenderer.invoke("kb:updateMountScope", payload),
      syncMount: (payload) => ipcRenderer.invoke("kb:syncMount", payload),
      syncAll: (bookKey) => ipcRenderer.invoke("kb:syncAll", bookKey),
      listTree: (payload) => ipcRenderer.invoke("kb:listTree", payload),
      search: (payload) => ipcRenderer.invoke("kb:search", payload),
      readDoc: (docId, bookKey) => ipcRenderer.invoke("kb:readDoc", { docId, bookKey }),
      readRange: (payload) => ipcRenderer.invoke("kb:readRange", payload)
    },
    kbConnector: {
      getOverview: (bookKey) => ipcRenderer.invoke("kbConnector:getOverview", bookKey),
      pickLocalPath: (payload) => ipcRenderer.invoke("kbConnector:pickLocalPath", payload),
      add: (payload) => ipcRenderer.invoke("kbConnector:add", payload),
      update: (payload) => ipcRenderer.invoke("kbConnector:update", payload),
      remove: (payload) => ipcRenderer.invoke("kbConnector:remove", payload),
      updateScope: (payload) => ipcRenderer.invoke("kbConnector:updateScope", payload),
      onboard: (payload) => ipcRenderer.invoke("kbConnector:onboard", payload),
      readProfile: (payload) => ipcRenderer.invoke("kbConnector:readProfile", payload),
      saveProfile: (payload) => ipcRenderer.invoke("kbConnector:saveProfile", payload)
    }
  };
}

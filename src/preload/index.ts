import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type {
  AppInfo,
  AppSettings,
  BookContextInfo,
  BookIndexData,
  BookPreferences,
  BookWritingStats,
  ExpansionGenerateRequest,
  ExpansionGenerateResponse,
  IpcResult,
  NormalizeChaptersResult,
  ReadWorkspaceFileResult,
  RenameWorkspaceEntryResult,
  ResolvedMaterial,
  ThemeMode,
  WorkspaceChangeEvent,
  WorkspaceSearchMatch,
  WorkspaceSnapshot,
  WriteWorkspaceFileResult
} from "../shared/types";

export interface NovelBridgeApi {
  readonly platform: NodeJS.Platform;
  getAppInfo(): Promise<IpcResult<AppInfo>>;
  workspace: {
    getSettings(): Promise<IpcResult<AppSettings>>;
    setTheme(theme: ThemeMode): Promise<IpcResult<AppSettings>>;
    pickFolder(): Promise<IpcResult<{ canceled: boolean; path?: string }>>;
    open(workspaceRoot?: string): Promise<IpcResult<WorkspaceSnapshot | null>>;
    createDemoVault(parentDir?: string): Promise<IpcResult<WorkspaceSnapshot | null>>;
    refresh(): Promise<IpcResult<WorkspaceSnapshot | null>>;
    close(): Promise<IpcResult<null>>;
    removeRecent(path: string): Promise<IpcResult<AppSettings>>;
    createBook(title: string): Promise<IpcResult<{ book: BookContextInfo; snapshot: WorkspaceSnapshot }>>;
    search(payload: { query: string; bookId?: string }): Promise<IpcResult<WorkspaceSearchMatch[]>>;
    reorderDirectory(payload: {
      bookRoot: string;
      dirRelPath: string;
      orderedNames: string[];
    }): Promise<IpcResult<WorkspaceSnapshot>>;
    normalizeChapters(payload: {
      bookRoot: string;
      dirRelPath: string;
    }): Promise<IpcResult<{ result: NormalizeChaptersResult; snapshot: WorkspaceSnapshot }>>;
  };
  file: {
    read(relPath: string): Promise<IpcResult<ReadWorkspaceFileResult>>;
    write(payload: { relPath: string; content: string }): Promise<IpcResult<WriteWorkspaceFileResult>>;
    create(payload: {
      relPath: string;
      content?: string;
    }): Promise<IpcResult<{ relPath: string; snapshot: WorkspaceSnapshot }>>;
    createFolder(
      relPath: string
    ): Promise<IpcResult<{ relPath: string; scaffolded: boolean; snapshot: WorkspaceSnapshot }>>;
    rename(payload: {
      relPath: string;
      newName: string;
    }): Promise<IpcResult<RenameWorkspaceEntryResult & { snapshot: WorkspaceSnapshot }>>;
    delete(relPath: string): Promise<IpcResult<{ relPath: string; snapshot: WorkspaceSnapshot }>>;
  };
  book: {
    getIndex(payload: { bookId: string; bookRoot?: string }): Promise<IpcResult<BookIndexData>>;
    getWritingStats(payload: { bookId: string; bookRoot?: string }): Promise<IpcResult<BookWritingStats>>;
    getPrefs(payload: { bookId: string; bookRoot?: string }): Promise<IpcResult<BookPreferences>>;
    savePrefs(payload: {
      bookId: string;
      bookRoot?: string;
      prefs: BookPreferences;
    }): Promise<IpcResult<BookPreferences>>;
    resolveExpansionMaterials(payload: {
      bookId?: string;
      bookRoot: string;
      prompt: string;
      before: string;
      after: string;
      maxTotalChars?: number;
      maxNoteChars?: number;
      maxNotes?: number;
    }): Promise<IpcResult<ResolvedMaterial[]>>;
    listAllMaterials(payload: {
      bookId?: string;
      bookRoot: string;
    }): Promise<IpcResult<ResolvedMaterial[]>>;
  };
  expansion: {
    generate(payload: ExpansionGenerateRequest): Promise<IpcResult<ExpansionGenerateResponse>>;
    cancel(requestId: string): Promise<IpcResult<{ cancelled: boolean }>>;
  };
  window: {
    openPopout(payload: { relPath: string; title?: string }): Promise<IpcResult<{ windowId: number }>>;
  };
  onWorkspaceChanged(listener: (events: WorkspaceChangeEvent[]) => void): () => void;
  onThemeChanged(listener: (theme: ThemeMode) => void): () => void;
}

const novelApi: NovelBridgeApi = {
  platform: process.platform,
  getAppInfo: (): Promise<IpcResult<AppInfo>> => ipcRenderer.invoke("app:getInfo"),
  workspace: {
    getSettings: () => ipcRenderer.invoke("workspace:getSettings"),
    setTheme: (theme) => ipcRenderer.invoke("workspace:setTheme", theme),
    pickFolder: () => ipcRenderer.invoke("workspace:pickFolder"),
    open: (workspaceRoot) => ipcRenderer.invoke("workspace:open", workspaceRoot),
    createDemoVault: (parentDir) => ipcRenderer.invoke("workspace:createDemoVault", parentDir),
    refresh: () => ipcRenderer.invoke("workspace:refresh"),
    close: () => ipcRenderer.invoke("workspace:close"),
    removeRecent: (path) => ipcRenderer.invoke("workspace:removeRecent", path),
    createBook: (title) => ipcRenderer.invoke("workspace:createBook", title),
    search: (payload) => ipcRenderer.invoke("workspace:search", payload),
    reorderDirectory: (payload) => ipcRenderer.invoke("workspace:reorderDirectory", payload),
    normalizeChapters: (payload) => ipcRenderer.invoke("workspace:normalizeChapters", payload)
  },
  file: {
    read: (relPath) => ipcRenderer.invoke("file:read", relPath),
    write: (payload) => ipcRenderer.invoke("file:write", payload),
    create: (payload) => ipcRenderer.invoke("file:create", payload),
    createFolder: (relPath) => ipcRenderer.invoke("file:createFolder", relPath),
    rename: (payload) => ipcRenderer.invoke("file:rename", payload),
    delete: (relPath) => ipcRenderer.invoke("file:delete", relPath)
  },
  book: {
    getIndex: (payload) => ipcRenderer.invoke("book:getIndex", payload),
    getWritingStats: (payload) => ipcRenderer.invoke("book:getWritingStats", payload),
    getPrefs: (payload) => ipcRenderer.invoke("book:getPrefs", payload),
    savePrefs: (payload) => ipcRenderer.invoke("book:savePrefs", payload),
    resolveExpansionMaterials: (payload) =>
      ipcRenderer.invoke("book:resolveExpansionMaterials", payload),
    listAllMaterials: (payload) => ipcRenderer.invoke("book:listAllMaterials", payload)
  },
  expansion: {
    generate: (payload) => ipcRenderer.invoke("expansion:generate", payload),
    cancel: (requestId) => ipcRenderer.invoke("expansion:cancel", requestId)
  },
  window: {
    openPopout: (payload) => ipcRenderer.invoke("window:openPopout", payload)
  },
  onWorkspaceChanged: (listener) => {
    const handler = (_event: IpcRendererEvent, events: WorkspaceChangeEvent[]) => {
      listener(events);
    };
    ipcRenderer.on("workspace:changed", handler);
    return () => {
      ipcRenderer.removeListener("workspace:changed", handler);
    };
  },
  onThemeChanged: (listener) => {
    const handler = (_event: IpcRendererEvent, theme: ThemeMode) => {
      listener(theme);
    };
    ipcRenderer.on("workspace:themeChanged", handler);
    return () => {
      ipcRenderer.removeListener("workspace:themeChanged", handler);
    };
  }
};

contextBridge.exposeInMainWorld("novelApi", novelApi);

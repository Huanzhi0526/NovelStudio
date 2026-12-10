import { ipcRenderer } from "electron";
import type {
  AppSettings,
  BookContextInfo,
  BookshelfCatalogState,
  DeleteBookshelfBookResult,
  DraftRecoveryEntry,
  IpcResult,
  NormalizeChaptersResult,
  ReadWorkspaceFileResult,
  RenameWorkspaceEntryResult,
  ThemeMode,
  UpdateStateSnapshot,
  WorkspaceRenamedPair,
  WorkspaceSearchMatch,
  WorkspaceSessionState,
  WorkspaceSnapshot,
  WorkspaceTemplateItem,
  WorkspaceViewState,
  WriteWorkspaceFileResult
} from "../shared/types";

export interface WorkspaceBridgeSlice {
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
    }): Promise<
      IpcResult<{
        result: NormalizeChaptersResult;
        snapshot: WorkspaceSnapshot;
        renamedRelPaths: WorkspaceRenamedPair[];
      }>
    >;
    listTemplates(payload?: {
      bookRoot?: string;
      bookId?: string;
    }): Promise<IpcResult<WorkspaceTemplateItem[]>>;
  };
  bookshelf: {
    list(): Promise<IpcResult<BookshelfCatalogState>>;
    setPrimaryVault(
      folderPath?: string
    ): Promise<IpcResult<{ canceled: boolean; catalog: BookshelfCatalogState }>>;
    importLocalBook(
      folderPath?: string
    ): Promise<IpcResult<{ canceled: boolean; catalog: BookshelfCatalogState }>>;
    createBook(payload: {
      title: string;
      parentDir?: string;
      coverImagePath?: string;
      coverPresetId?: string;
      kbMountIds?: string[];
      kbConnectorIds?: string[];
    }): Promise<
      IpcResult<{
        bookRoot: string;
        workspaceRoot: string;
        bookId: string;
        catalog: BookshelfCatalogState;
      }>
    >;
    pickCoverImage(): Promise<IpcResult<{ canceled: boolean; path?: string }>>;
    setCover(payload: {
      bookRoot: string;
      imagePath: string;
    }): Promise<IpcResult<BookshelfCatalogState>>;
    setCoverPreset(payload: {
      bookRoot: string;
      presetId: string;
    }): Promise<IpcResult<BookshelfCatalogState>>;
    clearCover(payload: { bookRoot: string }): Promise<IpcResult<BookshelfCatalogState>>;
    removeFromShelf(payload: { bookRoot: string }): Promise<IpcResult<BookshelfCatalogState>>;
    deleteBook(payload: {
      bookRoot: string;
      expectedTitle?: string;
    }): Promise<IpcResult<DeleteBookshelfBookResult>>;
    revealFolder(payload: { bookRoot: string }): Promise<IpcResult<{ revealed: boolean }>>;
  };
  drafts: {
    save(payload: {
      workspaceRoot?: string;
      relPath: string;
      baseContentHash?: string;
      content: string;
    }): Promise<IpcResult<DraftRecoveryEntry>>;
    clear(payload: {
      workspaceRoot?: string;
      relPath: string;
    }): Promise<IpcResult<{ cleared: boolean }>>;
    listForWorkspace(workspaceRoot?: string): Promise<IpcResult<DraftRecoveryEntry[]>>;
  };
  session: {
    load(workspaceRoot?: string): Promise<IpcResult<WorkspaceSessionState | null>>;
    save(payload: {
      workspaceRoot?: string;
      activeBookId: string | null;
      openRelPaths: string[];
      activeRelPath: string | null;
      viewStates: Record<string, WorkspaceViewState>;
    }): Promise<IpcResult<WorkspaceSessionState>>;
  };
  file: {
    read(relPath: string, workspaceRoot?: string): Promise<IpcResult<ReadWorkspaceFileResult>>;
    write(payload: {
      relPath: string;
      content: string;
      expectedHash?: string;
      workspaceRoot?: string;
    }): Promise<IpcResult<WriteWorkspaceFileResult>>;
    create(payload: {
      relPath: string;
      content?: string;
      workspaceRoot?: string;
    }): Promise<IpcResult<{ relPath: string; snapshot: WorkspaceSnapshot }>>;
    createFolder(
      relPath: string,
      workspaceRoot?: string
    ): Promise<IpcResult<{ relPath: string; scaffolded: boolean; snapshot: WorkspaceSnapshot }>>;
    rename(payload: {
      relPath: string;
      newName: string;
      workspaceRoot?: string;
    }): Promise<IpcResult<RenameWorkspaceEntryResult & { snapshot: WorkspaceSnapshot }>>;
    delete(
      relPath: string,
      workspaceRoot?: string
    ): Promise<IpcResult<{ relPath: string; snapshot: WorkspaceSnapshot }>>;
    readImageDataUrl(payload: {
      relPath: string;
      bookRoot?: string;
      canvasRelPath?: string;
    }): Promise<IpcResult<{ dataUrl: string; mimeType: string; relPath: string }>>;
  };
  window: {
    openPopout(payload: { relPath: string; title?: string }): Promise<IpcResult<{ windowId: number }>>;
    openBoardPopout(payload?: {
      bookId?: string;
      bookRoot?: string;
      tab?: string;
      title?: string;
    }): Promise<IpcResult<{ windowId: number }>>;
    focusMainAndOpenFile(relPath: string, workspaceRoot?: string): Promise<IpcResult<{ ok: boolean }>>;
    ackCloseCheck(payload: { requestId: string }): Promise<IpcResult<{ ok: boolean }>>;
    confirmClose(payload: { requestId: string; allow: boolean }): Promise<IpcResult<{ ok: boolean }>>;
    reportDirtyState(payload: { relPath?: string; dirty: boolean }): Promise<IpcResult<{ ok: boolean }>>;
    getDirtyPopoutPaths(): Promise<IpcResult<string[]>>;
    minimize(): Promise<IpcResult<{ ok: boolean }>>;
    toggleMaximize(): Promise<IpcResult<{ maximized: boolean }>>;
    close(): Promise<IpcResult<{ ok: boolean }>>;
    isMaximized(): Promise<IpcResult<{ maximized: boolean }>>;
  };
  clipboard: {
    readText(): Promise<IpcResult<string>>;
  };
  updater: {
    getState(): Promise<IpcResult<UpdateStateSnapshot>>;
    check(options?: { silent?: boolean }): Promise<IpcResult<UpdateStateSnapshot>>;
    download(): Promise<IpcResult<UpdateStateSnapshot>>;
    install(): Promise<IpcResult<{ started: boolean }>>;
    openReleasePage(): Promise<IpcResult<{ url: string }>>;
    openWebsite(): Promise<IpcResult<{ url: string }>>;
    openDownloadUrl(): Promise<IpcResult<{ url: string }>>;
  };
}

export function createWorkspaceBridge(): WorkspaceBridgeSlice {
  return {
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
      normalizeChapters: (payload) => ipcRenderer.invoke("workspace:normalizeChapters", payload),
      listTemplates: (payload) => ipcRenderer.invoke("workspace:listTemplates", payload)
    },
    bookshelf: {
      list: () => ipcRenderer.invoke("bookshelf:list"),
      setPrimaryVault: (folderPath) => ipcRenderer.invoke("bookshelf:setPrimaryVault", folderPath),
      importLocalBook: (folderPath) => ipcRenderer.invoke("bookshelf:importLocalBook", folderPath),
      createBook: (payload) => ipcRenderer.invoke("bookshelf:createBook", payload),
      pickCoverImage: () => ipcRenderer.invoke("bookshelf:pickCoverImage"),
      setCover: (payload) => ipcRenderer.invoke("bookshelf:setCover", payload),
      setCoverPreset: (payload) => ipcRenderer.invoke("bookshelf:setCoverPreset", payload),
      clearCover: (payload) => ipcRenderer.invoke("bookshelf:clearCover", payload),
      removeFromShelf: (payload) => ipcRenderer.invoke("bookshelf:removeFromShelf", payload),
      deleteBook: (payload) => ipcRenderer.invoke("bookshelf:deleteBook", payload),
      revealFolder: (payload) => ipcRenderer.invoke("bookshelf:revealFolder", payload)
    },
    drafts: {
      save: (payload) => ipcRenderer.invoke("drafts:save", payload),
      clear: (payload) => ipcRenderer.invoke("drafts:clear", payload),
      listForWorkspace: (workspaceRoot) => ipcRenderer.invoke("drafts:listForWorkspace", workspaceRoot)
    },
    session: {
      load: (workspaceRoot) => ipcRenderer.invoke("session:load", workspaceRoot),
      save: (payload) => ipcRenderer.invoke("session:save", payload)
    },
    file: {
      read: (relPath, workspaceRoot) =>
        ipcRenderer.invoke("file:read", workspaceRoot ? { relPath, workspaceRoot } : relPath),
      write: (payload) => ipcRenderer.invoke("file:write", payload),
      create: (payload) => ipcRenderer.invoke("file:create", payload),
      createFolder: (relPath, workspaceRoot) =>
        ipcRenderer.invoke("file:createFolder", workspaceRoot ? { relPath, workspaceRoot } : relPath),
      rename: (payload) => ipcRenderer.invoke("file:rename", payload),
      delete: (relPath, workspaceRoot) =>
        ipcRenderer.invoke("file:delete", workspaceRoot ? { relPath, workspaceRoot } : relPath),
      readImageDataUrl: (payload) => ipcRenderer.invoke("file:readImageDataUrl", payload)
    },
    window: {
      openPopout: (payload) => ipcRenderer.invoke("window:openPopout", payload),
      openBoardPopout: (payload) => ipcRenderer.invoke("window:openBoardPopout", payload),
      focusMainAndOpenFile: (relPath, workspaceRoot) =>
        ipcRenderer.invoke(
          "window:focusMainAndOpenFile",
          workspaceRoot ? { relPath, workspaceRoot } : relPath
        ),
      ackCloseCheck: (payload) => ipcRenderer.invoke("window:ackCloseCheck", payload),
      confirmClose: (payload) => ipcRenderer.invoke("window:confirmClose", payload),
      reportDirtyState: (payload) => ipcRenderer.invoke("window:reportDirtyState", payload),
      getDirtyPopoutPaths: () => ipcRenderer.invoke("window:getDirtyPopoutPaths"),
      minimize: () => ipcRenderer.invoke("window:minimize"),
      toggleMaximize: () => ipcRenderer.invoke("window:toggleMaximize"),
      close: () => ipcRenderer.invoke("window:close"),
      isMaximized: () => ipcRenderer.invoke("window:isMaximized")
    },
    clipboard: {
      readText: () => ipcRenderer.invoke("clipboard:readText")
    },
    updater: {
      getState: () => ipcRenderer.invoke("updater:getState"),
      check: (options) => ipcRenderer.invoke("updater:check", options),
      download: () => ipcRenderer.invoke("updater:download"),
      install: () => ipcRenderer.invoke("updater:install"),
      openReleasePage: () => ipcRenderer.invoke("updater:openReleasePage"),
      openWebsite: () => ipcRenderer.invoke("updater:openWebsite"),
      openDownloadUrl: () => ipcRenderer.invoke("updater:openDownloadUrl")
    }
  };
}

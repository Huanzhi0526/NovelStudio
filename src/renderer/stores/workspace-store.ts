import { create } from "zustand";
import type { NovelBridgeApi } from "../../preload/index";
import {
  clearPendingDockviewOpens,
  registerWorkspaceTabOpener
} from "../layout/dockview-bridge";
import {
  createWorkspaceTransitionsAndBookTabs,
  isCommittingWorkspaceTransition
} from "./workspace-book-tabs-ops";
import {
  bumpBufferGen,
  createFileStoreActions,
  getWorkspaceEpoch
} from "./workspace-file-ops";
import { buildUnsavedFilesList, createSessionStoreActions } from "./workspace-session-ops";
import {
  flattenWorkspaceFiles,
  getActiveFileNetWords,
  pickInitialBookId,
  resolveBookIdForRelPath,
  sameWorkspacePath,
  type AppViewMode,
  type CreateDocModalState,
  type OpenBookTab,
  type OpenFileBuffer,
  type PendingEditorJump,
  type PromptDialogState,
  type RightRailTab,
  type SidebarTab,
  type UnsavedChangesRequest,
  type WorkspaceState
} from "./workspace-state-types";
import { createWorkspaceUiActions } from "./workspace-ui-actions";

export {
  flattenWorkspaceFiles,
  getActiveFileNetWords,
  type AppViewMode,
  type CreateDocModalState,
  type OpenBookTab,
  type OpenFileBuffer,
  type PendingEditorJump,
  type PromptDialogState,
  type RightRailTab,
  type SidebarTab,
  type UnsavedChangesRequest,
  type WorkspaceState
};

function getApi(): NovelBridgeApi | undefined {
  if (typeof window !== "undefined") {
    return (window as unknown as { novelApi?: NovelBridgeApi }).novelApi;
  }
  return (globalThis as unknown as { novelApi?: NovelBridgeApi }).novelApi;
}

let bookshelfReqSeq = 0;

export const useWorkspaceStore = create<WorkspaceState>((set, get) => {
  let sessionOpsRef: ReturnType<typeof createSessionStoreActions>;

  const transitions = createWorkspaceTransitionsAndBookTabs(set, get, getApi, () => sessionOpsRef);
  sessionOpsRef = createSessionStoreActions(set, get, {
    performOpenWorkspace: transitions.performOpenWorkspace,
    performCreateDemoVault: transitions.performCreateDemoVault,
    performCloseWorkspace: async () => {
      clearPendingDockviewOpens();
      return transitions.performCloseWorkspace();
    },
    performOpenBookshelfBook: transitions.performOpenBookshelfBook,
    performSwitchBookTab: transitions.performSwitchBookTab,
    performCloseBookTab: transitions.performCloseBookTab,
    performCloseBookToHome: transitions.performCloseBookToHome
  });

  const uiActions = createWorkspaceUiActions(set, get, getApi);

  return {
    initialized: false,
    viewMode: "home",
    rightRailTab: "assistant",
    dockedDocRelPath: null,
    entityModalRelPath: null,
    compareRelPath: null,
    bookshelfCatalog: null,
    bookshelfLoading: false,
    openBookTabs: [],
    pendingEditorJump: null,
    theme: "cornflower",
    settings: null,
    snapshot: null,
    activeBookId: null,
    bookLocked: false,
    openFiles: {},
    activeRelPath: null,
    sidebarTab: "files",
    leftSidebarOpen: true,
    leftSidebarWidth: 268,
    rightSidebarOpen: true,
    rightSidebarWidth: 336,
    bottomDrawerOpen: false,
    bottomDrawerHeight: 320,
    bottomDrawerMaximized: false,
    focusMode: false,
    commandPaletteOpen: false,
    exportModalOpen: false,
    evidenceReaderTarget: null,
    kbReaderTarget: null,
    searchQuery: "",
    searchResults: [],
    searchLoading: false,
    searchOnlyActiveBook: false,
    statusMessage: null,
    errorMessage: null,
    promptDialog: null,
    unsavedModal: null,
    recoverableDrafts: [],
    viewStates: {},
    restoringSession: false,
    quittingLocked: false,
    createDocModal: null,
    lastCreatedBookId: null,

    init: async (options) => {
      const api = getApi();
      if (!api) {
        set({ initialized: true, viewMode: "home" });
        return;
      }
      const settingsRes = await api.workspace.getSettings();
      if (settingsRes.ok) {
        set({ settings: settingsRes.data, theme: settingsRes.data.theme });
      }
      if (options?.attachCurrentWorkspace) {
        const openRes = await api.workspace.open();
        if (openRes.ok && openRes.data) {
          const snap = openRes.data;
          set({
            snapshot: snap,
            activeBookId: pickInitialBookId(snap, get().activeBookId),
            viewMode: "workbench",
            initialized: true
          });
          return;
        }
      }
      await get().loadBookshelfCatalog();
      set({ viewMode: "home", initialized: true });
    },

    loadBookshelfCatalog: async () => {
      const api = getApi();
      if (!api?.bookshelf) return;
      const seq = ++bookshelfReqSeq;
      set({ bookshelfLoading: true });
      const res = await api.bookshelf.list();
      if (seq !== bookshelfReqSeq) return;
      if (!res.ok) {
        set({ bookshelfLoading: false, errorMessage: res.error });
        return;
      }
      set({ bookshelfCatalog: res.data, bookshelfLoading: false });
    },

    enterHomeView: () => {
      set({ viewMode: "home" });
      void get().loadBookshelfCatalog();
    },

    returnToActiveBook: () => {
      const state = get();
      if (state.snapshot && state.activeBookId) {
        set({ viewMode: "workbench" });
      }
    },

    ...transitions.publicActions,

    setTheme: async (theme) => {
      set({ theme });
      const api = getApi();
      if (!api) return;
      const res = await api.workspace.setTheme(theme);
      if (res.ok) {
        set({ settings: res.data, theme: res.data.theme });
      }
    },

    applyThemeLocal: (theme) => set({ theme }),

    pickAndOpenFolder: async () => {
      const api = getApi();
      if (!api) return;
      const pick = await api.workspace.pickFolder();
      if (!pick.ok) {
        set({ errorMessage: pick.error });
        return;
      }
      if (pick.data.canceled || !pick.data.path) return;
      await get().openWorkspace(pick.data.path, { confirmUnsaved: true });
    },

    openWorkspace: async (targetPath, options) => {
      if (options?.confirmUnsaved) {
        const dirtyFiles = buildUnsavedFilesList(get());
        if (dirtyFiles.length > 0) {
          sessionOpsRef.openUnsavedPromptForAction(
            { kind: "open-workspace", targetPath },
            dirtyFiles
          );
          return;
        }
      }
      clearPendingDockviewOpens();
      await transitions.performOpenWorkspace(targetPath);
    },

    createDemoVault: async (options) => {
      if (options?.confirmUnsaved) {
        const dirtyFiles = buildUnsavedFilesList(get());
        if (dirtyFiles.length > 0) {
          sessionOpsRef.openUnsavedPromptForAction({ kind: "create-demo" }, dirtyFiles);
          return;
        }
      }
      clearPendingDockviewOpens();
      await transitions.performCreateDemoVault();
    },

    refreshWorkspace: async () => {
      const api = getApi();
      if (!api) return;
      const reqEpoch = getWorkspaceEpoch();
      const reqRoot = get().snapshot?.workspaceRoot ?? null;
      const res = await api.workspace.refresh();
      if (
        getWorkspaceEpoch() !== reqEpoch ||
        (get().snapshot?.workspaceRoot ?? null) !== reqRoot
      ) {
        return;
      }
      if (res.ok) {
        set((state) => ({
          snapshot: res.data,
          activeBookId: pickInitialBookId(res.data, state.activeBookId)
        }));
      }
    },

    closeWorkspace: async (options) => {
      if (options?.confirmUnsaved) {
        const dirtyFiles = buildUnsavedFilesList(get());
        if (dirtyFiles.length > 0) {
          sessionOpsRef.openUnsavedPromptForAction({ kind: "close-workspace" }, dirtyFiles);
          return;
        }
      }
      clearPendingDockviewOpens();
      await transitions.performCloseWorkspace();
    },

    removeRecentWorkspace: async (targetPath) => {
      const api = getApi();
      if (!api) return;
      const res = await api.workspace.removeRecent(targetPath);
      if (res.ok) set({ settings: res.data });
    },

    setActiveBook: (bookId) =>
      set((state) => {
        if (state.activeBookId === bookId) return state;
        return {
          activeBookId: bookId,
          dockedDocRelPath: null,
          entityModalRelPath: null,
          compareRelPath: null,
          rightRailTab: state.rightRailTab === "docked-doc" ? "assistant" : state.rightRailTab
        };
      }),

    toggleBookLock: () => set((state) => ({ bookLocked: !state.bookLocked })),

    syncActiveBookFromFile: (relPath) => {
      const state = get();
      if (state.bookLocked || !state.snapshot) return;
      const bookId = resolveBookIdForRelPath(state.snapshot, relPath);
      if (bookId && bookId !== state.activeBookId) {
        set({ activeBookId: bookId });
      }
    },

    setActiveRelPath: (relPath) => {
      set({ activeRelPath: relPath });
      if (relPath) get().syncActiveBookFromFile(relPath);
    },

    updateFileContent: (relPath, content) => {
      if (isCommittingWorkspaceTransition()) return;
      set((state) => {
        const buf = state.openFiles[relPath];
        if (!buf) return state;
        return {
          openFiles: {
            ...state.openFiles,
            [relPath]: { ...buf, content, dirty: content !== buf.savedContent }
          }
        };
      });
    },

    syncRestoredFileContent: (relPath, content, contentHash) => {
      set((state) => {
        const buf = state.openFiles[relPath];
        if (!buf) return state;
        return {
          openFiles: {
            ...state.openFiles,
            [relPath]: {
              ...buf,
              content,
              savedContent: content,
              ...(contentHash ? { contentHash } : {}),
              dirty: false
            }
          }
        };
      });
    },

    closeFileBuffer: (relPath) => {
      bumpBufferGen(relPath);
      set((state) => {
        const next = { ...state.openFiles };
        delete next[relPath];
        const closedDocked = state.dockedDocRelPath === relPath;
        return {
          openFiles: next,
          activeRelPath: state.activeRelPath === relPath ? null : state.activeRelPath,
          compareRelPath: state.compareRelPath === relPath ? null : state.compareRelPath,
          entityModalRelPath: state.entityModalRelPath === relPath ? null : state.entityModalRelPath,
          dockedDocRelPath: closedDocked ? null : state.dockedDocRelPath,
          rightRailTab:
            closedDocked && state.rightRailTab === "docked-doc" ? "assistant" : state.rightRailTab
        };
      });
    },

    handleWorkspaceChanged: async (events) => {
      await get().refreshWorkspace();
      const state = get();
      const api = getApi();
      if (!api) return;
      const activeRoot = state.snapshot?.workspaceRoot;
      for (const ev of events) {
        if (
          ev.workspaceRoot &&
          activeRoot &&
          !sameWorkspacePath(ev.workspaceRoot, activeRoot, api.platform)
        ) {
          continue;
        }
        if (ev.type === "change") {
          const buf = get().openFiles[ev.relPath];
          if (buf && !buf.dirty && !buf.saving) {
            await get().syncExternalFileChange(ev.relPath);
          }
        }
      }
    },

    ...createFileStoreActions(set, get),
    ...uiActions,

    setUnsavedModal: sessionOpsRef.setUnsavedModal,
    resolveUnsavedModal: sessionOpsRef.resolveUnsavedModal,
    registerTabCloseHandler: sessionOpsRef.registerTabCloseHandler,
    requestCloseTab: sessionOpsRef.requestCloseTab,
    setViewState: sessionOpsRef.setViewState,
    saveWorkspaceSessionNow: sessionOpsRef.saveWorkspaceSessionNow,
    restoreAllRecoverableDrafts: sessionOpsRef.restoreAllRecoverableDrafts,
    discardAllRecoverableDrafts: sessionOpsRef.discardAllRecoverableDrafts
  };
});

registerWorkspaceTabOpener(async (relPath) => {
  const store = useWorkspaceStore.getState();
  // Feedback #4.2: if the bottom Whiteboard drawer is maximized over the editor,
  // opening any document immediately yields space back to the editor.
  if (store.bottomDrawerOpen && store.bottomDrawerMaximized) {
    store.setBottomDrawerOpen(false);
    useWorkspaceStore.setState({ bottomDrawerMaximized: false });
  }
  await store.openFile(relPath);
});

useWorkspaceStore.subscribe((state, prevState) => {
  if (state.snapshot?.workspaceRoot !== prevState.snapshot?.workspaceRoot) {
    clearPendingDockviewOpens();
  }
});

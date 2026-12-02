import { create } from "zustand";
import type { NovelBridgeApi } from "../../preload/index";
import { clampSidebarWidth } from "../layout/useLayoutBudget";
import { bumpBufferGen, bumpWorkspaceEpoch, createFileStoreActions } from "./workspace-file-ops";
import { buildUnsavedFilesList, createSessionStoreActions } from "./workspace-session-ops";
import {
  flattenWorkspaceFiles,
  getActiveFileNetWords,
  pickInitialBookId,
  resolveBookIdForRelPath,
  type BottomBoardTab,
  type CreateDocModalState,
  type OpenFileBuffer,
  type PromptDialogState,
  type SidebarTab,
  type UnsavedChangesRequest,
  type WorkspaceState
} from "./workspace-state-types";

export {
  flattenWorkspaceFiles,
  getActiveFileNetWords,
  type BottomBoardTab,
  type CreateDocModalState,
  type OpenFileBuffer,
  type PromptDialogState,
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

let statusTimer: ReturnType<typeof setTimeout> | null = null;

export const useWorkspaceStore = create<WorkspaceState>((set, get) => {
  const performOpenWorkspace = async (targetPath?: string) => {
    const api = getApi();
    if (!api) return;
    await get().saveWorkspaceSessionNow();
    const res = await api.workspace.open(targetPath);
    if (!res.ok) {
      set({ errorMessage: res.error });
      return;
    }
    bumpWorkspaceEpoch();
    const settingsRes = await api.workspace.getSettings();
    set({
      snapshot: res.data,
      activeBookId: pickInitialBookId(res.data, null),
      bookLocked: false,
      openFiles: {},
      activeRelPath: null,
      searchResults: [],
      recoverableDrafts: [],
      viewStates: {},
      settings: settingsRes.ok ? settingsRes.data : get().settings,
      errorMessage: null
    });
    if (res.data) {
      get().flashStatus(`已打开工作区：${res.data.workspaceName}`);
      await sessionOps.restoreSessionAndDrafts(res.data);
    }
  };

  const performCreateDemoVault = async () => {
    const api = getApi();
    if (!api) return;
    await get().saveWorkspaceSessionNow();
    const res = await api.workspace.createDemoVault();
    if (!res.ok) {
      set({ errorMessage: res.error });
      return;
    }
    if (!res.data) return;
    bumpWorkspaceEpoch();
    const settingsRes = await api.workspace.getSettings();
    set({
      snapshot: res.data,
      activeBookId: pickInitialBookId(res.data, null),
      bookLocked: false,
      openFiles: {},
      activeRelPath: null,
      recoverableDrafts: [],
      viewStates: {},
      settings: settingsRes.ok ? settingsRes.data : get().settings,
      errorMessage: null
    });
    get().flashStatus(`已创建示例书库：${res.data.workspaceName}`);
    await sessionOps.restoreSessionAndDrafts(res.data);
  };

  const performCloseWorkspace = async () => {
    const api = getApi();
    if (!api) return;
    await get().saveWorkspaceSessionNow();
    const res = await api.workspace.close();
    if (!res.ok) {
      set({ errorMessage: res.error });
      return;
    }
    bumpWorkspaceEpoch();
    set({
      snapshot: null,
      activeBookId: null,
      bookLocked: false,
      openFiles: {},
      activeRelPath: null,
      recoverableDrafts: [],
      viewStates: {},
      searchResults: []
    });
  };

  const sessionOps = createSessionStoreActions(set, get, {
    performOpenWorkspace,
    performCreateDemoVault,
    performCloseWorkspace
  });

  return {
    initialized: false,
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
    bottomBoardTab: "storyline",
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
        set({ initialized: true });
        return;
      }
      const settingsRes = await api.workspace.getSettings();
      if (settingsRes.ok) {
        set({ settings: settingsRes.data, theme: settingsRes.data.theme });
      }
      const openRes = await api.workspace.open();
      if (openRes.ok && openRes.data) {
        bumpWorkspaceEpoch();
        const refreshedSettings = await api.workspace.getSettings();
        set({
          snapshot: openRes.data,
          activeBookId: pickInitialBookId(openRes.data, null),
          settings: refreshedSettings.ok ? refreshedSettings.data : get().settings,
          initialized: true
        });
        if (options?.restoreSession !== false) {
          await sessionOps.restoreSessionAndDrafts(openRes.data);
        }
      } else {
        set({ initialized: true });
      }
    },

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
          sessionOps.openUnsavedPromptForAction(
            { kind: "open-workspace", targetPath },
            dirtyFiles
          );
          return;
        }
      }
      await performOpenWorkspace(targetPath);
    },

    createDemoVault: async (options) => {
      if (options?.confirmUnsaved) {
        const dirtyFiles = buildUnsavedFilesList(get());
        if (dirtyFiles.length > 0) {
          sessionOps.openUnsavedPromptForAction({ kind: "create-demo" }, dirtyFiles);
          return;
        }
      }
      await performCreateDemoVault();
    },

    refreshWorkspace: async () => {
      const api = getApi();
      if (!api) return;
      const res = await api.workspace.refresh();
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
          sessionOps.openUnsavedPromptForAction({ kind: "close-workspace" }, dirtyFiles);
          return;
        }
      }
      await performCloseWorkspace();
    },

  removeRecentWorkspace: async (targetPath) => {
    const api = getApi();
    if (!api) return;
    const res = await api.workspace.removeRecent(targetPath);
    if (res.ok) set({ settings: res.data });
  },

  setActiveBook: (bookId) => set({ activeBookId: bookId }),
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
      return {
        openFiles: next,
        activeRelPath: state.activeRelPath === relPath ? null : state.activeRelPath
      };
    });
  },

  handleWorkspaceChanged: async (events) => {
    await get().refreshWorkspace();
    const state = get();
    if (!getApi()) return;
    const activeRoot = state.snapshot?.workspaceRoot;
    for (const ev of events) {
      if (ev.workspaceRoot && activeRoot && ev.workspaceRoot !== activeRoot) {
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

  setSidebarTab: (sidebarTab) => set({ sidebarTab, leftSidebarOpen: true }),
  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setSearchOnlyActiveBook: (searchOnlyActiveBook) => set({ searchOnlyActiveBook }),

  runSearch: async (explicitQuery) => {
    const api = getApi();
    const state = get();
    const q = (explicitQuery ?? state.searchQuery).trim();
    if (!api || !state.snapshot) return;
    if (!q) {
      set({ searchResults: [], searchLoading: false });
      return;
    }
    set({ searchLoading: true });
    const bookId = state.searchOnlyActiveBook ? (state.activeBookId ?? undefined) : undefined;
    const res = await api.workspace.search({ query: q, bookId });
    if (!res.ok) {
      set({ searchLoading: false, errorMessage: res.error });
      return;
    }
    set({ searchResults: res.data, searchLoading: false });
  },

  toggleLeftSidebar: () => set((s) => ({ leftSidebarOpen: !s.leftSidebarOpen, focusMode: false })),
  setLeftSidebarOpen: (open) => set({ leftSidebarOpen: open, ...(open ? { focusMode: false } : {}) }),
  setLeftSidebarWidth: (width) => {
    const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
    set({ leftSidebarWidth: clampSidebarWidth(width, 180, vw) });
  },
  toggleRightSidebar: () => set((s) => ({ rightSidebarOpen: !s.rightSidebarOpen, focusMode: false })),
  setRightSidebarOpen: (open) => set({ rightSidebarOpen: open, ...(open ? { focusMode: false } : {}) }),
  setRightSidebarWidth: (width) => {
    const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
    set({ rightSidebarWidth: clampSidebarWidth(width, 220, vw) });
  },
  toggleBottomDrawer: () => set((s) => ({ bottomDrawerOpen: !s.bottomDrawerOpen, focusMode: false })),
  setBottomDrawerOpen: (open) => set({ bottomDrawerOpen: open }),
  setBottomDrawerHeight: (height) => set({ bottomDrawerHeight: Math.min(680, Math.max(180, height)) }),
  toggleBottomDrawerMaximized: () => set((s) => ({ bottomDrawerMaximized: !s.bottomDrawerMaximized })),
  setBottomBoardTab: (bottomBoardTab) => set({ bottomBoardTab }),
  toggleFocusMode: () => set((s) => ({ focusMode: !s.focusMode })),
  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
  setExportModalOpen: (exportModalOpen) => set({ exportModalOpen }),
  openEvidenceReader: (evidenceReaderTarget) => set({ evidenceReaderTarget }),
  closeEvidenceReader: () => set({ evidenceReaderTarget: null }),
  openKbReader: (kbReaderTarget) => set({ kbReaderTarget }),
  closeKbReader: () => set({ kbReaderTarget: null }),
  setPromptDialog: (promptDialog) => set({ promptDialog }),
  setUnsavedModal: sessionOps.setUnsavedModal,
  resolveUnsavedModal: sessionOps.resolveUnsavedModal,
  registerTabCloseHandler: sessionOps.registerTabCloseHandler,
  requestCloseTab: sessionOps.requestCloseTab,
  openCreateDocModal: (opts) =>
    set({
      createDocModal: {
        open: true,
        category: opts?.category ?? "chapter",
        targetDirRelPath: opts?.targetDirRelPath,
        targetBookId: opts?.targetBookId,
        targetBookRoot: opts?.targetBookRoot
      }
    }),
  closeCreateDocModal: () => set({ createDocModal: null }),
  clearLastCreatedBookId: () => set({ lastCreatedBookId: null }),
  setQuittingLocked: (quittingLocked) => set({ quittingLocked }),
  setViewState: sessionOps.setViewState,
  saveWorkspaceSessionNow: sessionOps.saveWorkspaceSessionNow,
  restoreAllRecoverableDrafts: sessionOps.restoreAllRecoverableDrafts,
  discardAllRecoverableDrafts: sessionOps.discardAllRecoverableDrafts,
  clearError: () => set({ errorMessage: null }),

  flashStatus: (msg) => {
    set({ statusMessage: msg });
    if (statusTimer) clearTimeout(statusTimer);
    statusTimer = setTimeout(() => set({ statusMessage: null }), 3200);
  }
  };
});

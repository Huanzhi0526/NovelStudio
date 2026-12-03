import { create } from "zustand";
import type { NovelBridgeApi } from "../../preload/index";
import type { BookshelfBookEntry, WorkspaceSnapshot } from "../../shared/types";
import { openWorkspaceTab } from "../layout/dockview-bridge";
import { clampSidebarWidth } from "../layout/useLayoutBudget";
import { bumpBufferGen, bumpWorkspaceEpoch, createFileStoreActions } from "./workspace-file-ops";
import { buildUnsavedFilesList, createSessionStoreActions } from "./workspace-session-ops";
import {
  findFirstChapterRelPath,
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

let statusTimer: ReturnType<typeof setTimeout> | null = null;
let bookshelfReqSeq = 0;
let workspaceTransitionSeq = 0;
let workspaceTransitionQueue: Promise<void> = Promise.resolve();
let committingTransition = false;

function enqueueRendererTransition<T>(fn: (seq: number) => Promise<T>): Promise<T> {
  const seq = ++workspaceTransitionSeq;
  const next = workspaceTransitionQueue.then(() => fn(seq), () => fn(seq));
  workspaceTransitionQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function createEmptyBuffersReset(): Partial<WorkspaceState> {
  return {
    bookLocked: false,
    openFiles: {},
    activeRelPath: null,
    dockedDocRelPath: null,
    entityModalRelPath: null,
    compareRelPath: null,
    pendingEditorJump: null,
    recoverableDrafts: [],
    viewStates: {},
    searchResults: []
  };
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => {
  const applyOpenedSnapshot = async (
    snap: WorkspaceSnapshot | null,
    statusText: string,
    expectedSeq?: number
  ): Promise<boolean> => {
    const api = getApi();
    if (!api) return false;
    if (expectedSeq !== undefined && expectedSeq !== workspaceTransitionSeq) {
      return false;
    }
    bumpWorkspaceEpoch();
    const settingsRes = await api.workspace.getSettings();
    if (expectedSeq !== undefined && expectedSeq !== workspaceTransitionSeq) {
      return false;
    }
    set({
      ...createEmptyBuffersReset(),
      snapshot: snap,
      activeBookId: pickInitialBookId(snap, null),
      settings: settingsRes.ok ? settingsRes.data : get().settings,
      errorMessage: null,
      ...(snap ? { viewMode: "workbench" as const } : {})
    });
    if (snap) {
      get().flashStatus(`${statusText}：${snap.workspaceName}`);
      await sessionOps.restoreSessionAndDrafts(snap);
    }
    return true;
  };

  const performOpenWorkspace = async (
    targetPath?: string,
    opts?: {
      guardUnsaved?: boolean;
      onUnsavedAbort?: (dirty: Array<{ relPath: string; name: string }>) => void;
    }
  ): Promise<boolean> =>
    enqueueRendererTransition(async (seq) => {
      const api = getApi();
      if (!api || seq !== workspaceTransitionSeq) return false;
      committingTransition = true;
      try {
        await get().saveWorkspaceSessionNow();
        if (seq !== workspaceTransitionSeq) return false;
        if (opts?.guardUnsaved) {
          const remainingDirty = await flushDirtyIfAutoSaveEnabled();
          if (seq !== workspaceTransitionSeq) return false;
          if (remainingDirty.length > 0) {
            opts.onUnsavedAbort?.(remainingDirty);
            return false;
          }
        }
        const res = await api.workspace.open(targetPath);
        if (seq !== workspaceTransitionSeq) return false;
        if (!res.ok) {
          set({ errorMessage: res.error });
          return false;
        }
        return await applyOpenedSnapshot(res.data, "已打开工作区", seq);
      } finally {
        committingTransition = false;
      }
    });

  const performCreateDemoVault = async () =>
    enqueueRendererTransition(async (seq) => {
      const api = getApi();
      if (!api || seq !== workspaceTransitionSeq) return;
      committingTransition = true;
      try {
        await get().saveWorkspaceSessionNow();
        if (seq !== workspaceTransitionSeq) return;
        const res = await api.workspace.createDemoVault();
        if (seq !== workspaceTransitionSeq) return;
        if (!res.ok) {
          set({ errorMessage: res.error });
          return;
        }
        if (!res.data) return;
        await applyOpenedSnapshot(res.data, "已创建示例书库", seq);
        void get().loadBookshelfCatalog();
      } finally {
        committingTransition = false;
      }
    });

  const performCloseWorkspace = async (): Promise<boolean> =>
    enqueueRendererTransition(async (seq) => {
      const api = getApi();
      if (!api || seq !== workspaceTransitionSeq) return false;
      committingTransition = true;
      try {
        await get().saveWorkspaceSessionNow();
        if (seq !== workspaceTransitionSeq) return false;
        const res = await api.workspace.close();
        if (seq !== workspaceTransitionSeq) return false;
        if (!res.ok) {
          set({ errorMessage: res.error });
          return false;
        }
        bumpWorkspaceEpoch();
        set({
          ...createEmptyBuffersReset(),
          snapshot: null,
          activeBookId: null,
          rightRailTab: "assistant"
        });
        return true;
      } finally {
        committingTransition = false;
      }
    });

  const ensureBookHasOpenTab = async (snap: WorkspaceSnapshot, targetBookId: string) => {
    const state = get();
    const activeMatches =
      state.activeRelPath &&
      resolveBookIdForRelPath(snap, state.activeRelPath) === targetBookId &&
      Boolean(state.openFiles[state.activeRelPath]);
    if (activeMatches) return;

    const existingPath = Object.keys(state.openFiles).find(
      (p) => resolveBookIdForRelPath(snap, p) === targetBookId
    );
    if (existingPath) {
      await openWorkspaceTab(existingPath);
      return;
    }
    const firstChapter = findFirstChapterRelPath(snap, targetBookId);
    if (firstChapter) {
      await openWorkspaceTab(firstChapter);
    }
  };

  const upsertOpenBookTab = (tab: OpenBookTab) => {
    const platform = getApi()?.platform;
    set((state) => {
      const idx = state.openBookTabs.findIndex((t) =>
        sameWorkspacePath(t.bookRoot, tab.bookRoot, platform)
      );
      if (idx >= 0) {
        const next = [...state.openBookTabs];
        next[idx] = { ...next[idx], ...tab };
        return { openBookTabs: next };
      }
      return { openBookTabs: [...state.openBookTabs, tab] };
    });
  };

  const flushDirtyIfAutoSaveEnabled = async (): Promise<Array<{ relPath: string; name: string }>> => {
    const state = get();
    const dirtyFiles = buildUnsavedFilesList(state);
    if (dirtyFiles.length === 0) return [];
    const autoSaveEnabled = state.settings?.autoSaveEnabled !== false;
    if (!autoSaveEnabled) return dirtyFiles;

    for (const item of dirtyFiles) {
      await get().saveFile(item.relPath);
    }
    return buildUnsavedFilesList(get());
  };

  const performOpenBookshelfBook = async (entry: BookshelfBookEntry) => {
    // v0.6.0: Always open the individual book folder directly so the workbench is 100% single-book scoped.
    const opened = await performOpenWorkspace(entry.bookRoot, {
      guardUnsaved: true,
      onUnsavedAbort: (dirty) =>
        sessionOps.openUnsavedPromptForAction({ kind: "open-bookshelf-book", entry }, dirty)
    });
    if (!opened) return;
    const snap = get().snapshot;
    if (
      !snap ||
      !sameWorkspacePath(snap.workspaceRoot, entry.bookRoot, getApi()?.platform)
    ) {
      return;
    }
    const targetBookId = snap.books[0]?.id ?? ".";
    upsertOpenBookTab({
      bookRoot: snap.workspaceRoot,
      title: entry.title || snap.workspaceName,
      coverColorIndex: entry.coverColorIndex
    });

    set({
      activeBookId: targetBookId,
      viewMode: "workbench",
      searchQuery: "",
      searchResults: []
    });
    await ensureBookHasOpenTab(snap, targetBookId);
  };

  const performSwitchBookTab = async (bookRoot: string): Promise<boolean> => {
    const platform = getApi()?.platform;
    const existingTab = get().openBookTabs.find((t) =>
      sameWorkspacePath(t.bookRoot, bookRoot, platform)
    );
    const opened = await performOpenWorkspace(bookRoot, {
      guardUnsaved: true,
      onUnsavedAbort: (dirty) =>
        sessionOps.openUnsavedPromptForAction({ kind: "switch-book-tab", bookRoot }, dirty)
    });
    if (!opened) return false;
    const snap = get().snapshot;
    if (!snap || !sameWorkspacePath(snap.workspaceRoot, bookRoot, platform)) {
      return false;
    }
    const targetBookId = snap.books[0]?.id ?? ".";
    upsertOpenBookTab({
      bookRoot: snap.workspaceRoot,
      title: existingTab?.title || snap.workspaceName,
      coverColorIndex: existingTab?.coverColorIndex
    });
    set({
      activeBookId: targetBookId,
      viewMode: "workbench",
      searchQuery: "",
      searchResults: []
    });
    await ensureBookHasOpenTab(snap, targetBookId);
    return true;
  };

  const performCloseBookTab = async (bookRoot: string) => {
    const platform = getApi()?.platform;
    const state = get();
    const closedIdx = state.openBookTabs.findIndex((t) =>
      sameWorkspacePath(t.bookRoot, bookRoot, platform)
    );
    const remaining = state.openBookTabs.filter(
      (t) => !sameWorkspacePath(t.bookRoot, bookRoot, platform)
    );
    const isClosingActive = Boolean(
      state.snapshot && sameWorkspacePath(state.snapshot.workspaceRoot, bookRoot, platform)
    );

    if (!isClosingActive) {
      set({ openBookTabs: remaining });
      return;
    }

    // Try replacement tabs in order BEFORE mutating openBookTabs so a missing/moved
    // replacement never leaves the current active book orphaned without a tab.
    let candidates = [...remaining];
    let preferredIdx = closedIdx >= 0 ? Math.min(closedIdx, Math.max(0, candidates.length - 1)) : candidates.length - 1;
    while (candidates.length > 0) {
      const nextTab = candidates[preferredIdx] ?? candidates[candidates.length - 1];
      const switched = await performSwitchBookTab(nextTab.bookRoot);
      if (switched) {
        set({ openBookTabs: candidates });
        return;
      }
      // If an unsaved modal interrupted closing, preserve current tabs intact
      if (get().unsavedModal) {
        return;
      }
      // Replacement folder was likely moved/deleted; drop dead tab and try next
      candidates = candidates.filter(
        (t) => !sameWorkspacePath(t.bookRoot, nextTab.bookRoot, platform)
      );
      preferredIdx = Math.min(preferredIdx, Math.max(0, candidates.length - 1));
    }

    const closed = await performCloseWorkspace();
    if (!closed) return;
    set({ openBookTabs: [], viewMode: "home" });
    await get().loadBookshelfCatalog();
  };

  const performCloseBookToHome = async () => {
    const activeRoot = get().snapshot?.workspaceRoot;
    if (activeRoot) {
      await performCloseBookTab(activeRoot);
      return;
    }
    await performCloseWorkspace();
    set({ viewMode: "home", openBookTabs: [] });
    await get().loadBookshelfCatalog();
  };

  const ensureBufferLoaded = (relPath: string) => {
    const state = get();
    if (state.openFiles[relPath]) return;
    void state.openFile(relPath, false, { activate: false });
  };

  const sessionOps = createSessionStoreActions(set, get, {
    performOpenWorkspace,
    performCreateDemoVault,
    performCloseWorkspace,
    performOpenBookshelfBook,
    performSwitchBookTab,
    performCloseBookTab,
    performCloseBookToHome
  });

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

    openBookFromBookshelf: async (entry) => {
      const state = get();
      const platform = getApi()?.platform;
      if (
        state.snapshot &&
        sameWorkspacePath(state.snapshot.workspaceRoot, entry.bookRoot, platform)
      ) {
        const targetBookId = state.snapshot.books[0]?.id ?? ".";
        upsertOpenBookTab({
          bookRoot: state.snapshot.workspaceRoot,
          title: entry.title || state.snapshot.workspaceName,
          coverColorIndex: entry.coverColorIndex
        });
        set({
          activeBookId: targetBookId,
          viewMode: "workbench"
        });
        await ensureBookHasOpenTab(state.snapshot, targetBookId);
        return true;
      }

      const remainingDirty = await flushDirtyIfAutoSaveEnabled();
      if (remainingDirty.length > 0) {
        sessionOps.openUnsavedPromptForAction(
          { kind: "open-bookshelf-book", entry },
          remainingDirty
        );
        return false;
      }
      await performOpenBookshelfBook(entry);
      const after = get();
      return Boolean(
        after.snapshot &&
          sameWorkspacePath(after.snapshot.workspaceRoot, entry.bookRoot, platform)
      );
    },

    switchBookTab: async (bookRoot) => {
      const state = get();
      const platform = getApi()?.platform;
      if (
        state.snapshot &&
        sameWorkspacePath(state.snapshot.workspaceRoot, bookRoot, platform)
      ) {
        set({ viewMode: "workbench" });
        return true;
      }

      const remainingDirty = await flushDirtyIfAutoSaveEnabled();
      if (remainingDirty.length > 0) {
        sessionOps.openUnsavedPromptForAction(
          { kind: "switch-book-tab", bookRoot },
          remainingDirty
        );
        return false;
      }
      await performSwitchBookTab(bookRoot);
      const after = get();
      return Boolean(
        after.snapshot && sameWorkspacePath(after.snapshot.workspaceRoot, bookRoot, platform)
      );
    },

    closeBookTab: async (bookRoot, options) => {
      const state = get();
      const platform = getApi()?.platform;
      const isClosingActive = Boolean(
        state.snapshot && sameWorkspacePath(state.snapshot.workspaceRoot, bookRoot, platform)
      );
      if (isClosingActive && options?.confirmUnsaved) {
        const remainingDirty = await flushDirtyIfAutoSaveEnabled();
        if (remainingDirty.length > 0) {
          sessionOps.openUnsavedPromptForAction(
            { kind: "close-book-tab", bookRoot },
            remainingDirty
          );
          return;
        }
      }
      await performCloseBookTab(bookRoot);
    },

    closeActiveBookToHome: async (options) => {
      const activeRoot = get().snapshot?.workspaceRoot;
      if (activeRoot) {
        await get().closeBookTab(activeRoot, options);
        return;
      }
      await performCloseBookToHome();
    },

    setRightRailTab: (tab) =>
      set((state) => ({
        rightRailTab: tab,
        ...(state.rightSidebarOpen ? {} : { rightSidebarOpen: true })
      })),

    openRightRailTab: (tab) => {
      get().setRightRailTab(tab);
    },

    openEntityDocModal: (relPath) => {
      ensureBufferLoaded(relPath);
      set({ entityModalRelPath: relPath });
    },

    closeEntityDocModal: () => set({ entityModalRelPath: null }),

    dockEntityDocToSidebar: (relPath) => {
      ensureBufferLoaded(relPath);
      set({
        entityModalRelPath: null,
        dockedDocRelPath: relPath,
        rightRailTab: "docked-doc",
        rightSidebarOpen: true
      });
    },

    closeDockedDoc: () => set({ dockedDocRelPath: null, rightRailTab: "assistant" }),

    setCompareRelPath: (relPath) => {
      if (relPath) {
        ensureBufferLoaded(relPath);
      }
      set({ compareRelPath: relPath });
    },

    jumpToDocumentLocation: async (relPath, opts) => {
      await openWorkspaceTab(relPath);
      set({
        viewMode: "workbench",
        pendingEditorJump: {
          relPath,
          snippet: opts?.snippet,
          line: opts?.line,
          ts: Date.now()
        }
      });
    },

    clearPendingEditorJump: () => set({ pendingEditorJump: null }),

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
    if (committingTransition) return;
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
    const state = get();
    set({
      leftSidebarWidth: clampSidebarWidth(width, 180, vw, {
        otherSidebarWidth: state.rightSidebarWidth,
        otherSidebarOpen: state.rightSidebarOpen
      })
    });
  },
  toggleRightSidebar: () => set((s) => ({ rightSidebarOpen: !s.rightSidebarOpen, focusMode: false })),
  setRightSidebarOpen: (open) => set({ rightSidebarOpen: open, ...(open ? { focusMode: false } : {}) }),
  setRightSidebarWidth: (width) => {
    const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
    const state = get();
    set({
      rightSidebarWidth: clampSidebarWidth(width, 240, vw, {
        otherSidebarWidth: state.leftSidebarWidth,
        otherSidebarOpen: state.leftSidebarOpen
      })
    });
  },
  toggleBottomDrawer: () => set((s) => ({ bottomDrawerOpen: !s.bottomDrawerOpen, focusMode: false })),
  setBottomDrawerOpen: (open) => set({ bottomDrawerOpen: open }),
  setBottomDrawerHeight: (height) => set({ bottomDrawerHeight: Math.min(680, Math.max(180, height)) }),
  toggleBottomDrawerMaximized: () => set((s) => ({ bottomDrawerMaximized: !s.bottomDrawerMaximized })),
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

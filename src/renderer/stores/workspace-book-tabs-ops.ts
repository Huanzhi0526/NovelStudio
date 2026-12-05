import type { StoreApi } from "zustand";
import type { NovelBridgeApi } from "../../preload/index";
import type { BookshelfBookEntry, WorkspaceSnapshot } from "../../shared/types";
import { openWorkspaceTab } from "../layout/dockview-bridge";
import { bumpWorkspaceEpoch } from "./workspace-file-ops";
import { buildUnsavedFilesList } from "./workspace-session-ops";
import {
  findFirstChapterRelPath,
  pickInitialBookId,
  resolveBookIdForRelPath,
  sameWorkspacePath,
  type OpenBookTab,
  type UnsavedChangesAction,
  type UnsavedChangesFileItem,
  type WorkspaceState
} from "./workspace-state-types";

type SetState = StoreApi<WorkspaceState>["setState"];
type GetState = StoreApi<WorkspaceState>["getState"];

let workspaceTransitionSeq = 0;
let workspaceTransitionQueue: Promise<void> = Promise.resolve();
let committingTransition = false;

export function isCommittingWorkspaceTransition(): boolean {
  return committingTransition;
}

function enqueueRendererTransition<T>(fn: (seq: number) => Promise<T>): Promise<T> {
  const seq = ++workspaceTransitionSeq;
  const next = workspaceTransitionQueue.then(() => fn(seq), () => fn(seq));
  workspaceTransitionQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

export function createEmptyBuffersReset(): Partial<WorkspaceState> {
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

export interface BookTabsSessionHooks {
  restoreSessionAndDrafts: (snap: WorkspaceSnapshot) => Promise<void>;
  openUnsavedPromptForAction: (
    action: UnsavedChangesAction,
    dirtyFiles: UnsavedChangesFileItem[]
  ) => void;
}

export function createWorkspaceTransitionsAndBookTabs(
  set: SetState,
  get: GetState,
  getApi: () => NovelBridgeApi | undefined,
  getSessionHooks: () => BookTabsSessionHooks
) {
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
      await getSessionHooks().restoreSessionAndDrafts(snap);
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

  const performOpenBookshelfBook = async (entry: BookshelfBookEntry) => {
    const opened = await performOpenWorkspace(entry.bookRoot, {
      guardUnsaved: true,
      onUnsavedAbort: (dirty) =>
        getSessionHooks().openUnsavedPromptForAction(
          { kind: "open-bookshelf-book", entry },
          dirty
        )
    });
    if (!opened) return;
    const snap = get().snapshot;
    if (!snap || !sameWorkspacePath(snap.workspaceRoot, entry.bookRoot, getApi()?.platform)) {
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
        getSessionHooks().openUnsavedPromptForAction({ kind: "switch-book-tab", bookRoot }, dirty)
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

    let candidates = [...remaining];
    let preferredIdx =
      closedIdx >= 0
        ? Math.min(closedIdx, Math.max(0, candidates.length - 1))
        : candidates.length - 1;
    while (candidates.length > 0) {
      const nextTab = candidates[preferredIdx] ?? candidates[candidates.length - 1];
      const switched = await performSwitchBookTab(nextTab.bookRoot);
      if (switched) {
        set({ openBookTabs: candidates });
        return;
      }
      if (get().unsavedModal) return;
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

  const publicActions = {
    openBookFromBookshelf: async (entry: BookshelfBookEntry) => {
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
        set({ activeBookId: targetBookId, viewMode: "workbench" });
        await ensureBookHasOpenTab(state.snapshot, targetBookId);
        return true;
      }
      const remainingDirty = await flushDirtyIfAutoSaveEnabled();
      if (remainingDirty.length > 0) {
        getSessionHooks().openUnsavedPromptForAction(
          { kind: "open-bookshelf-book", entry },
          remainingDirty
        );
        return false;
      }
      await performOpenBookshelfBook(entry);
      const after = get();
      return Boolean(
        after.snapshot && sameWorkspacePath(after.snapshot.workspaceRoot, entry.bookRoot, platform)
      );
    },

    switchBookTab: async (bookRoot: string) => {
      const state = get();
      const platform = getApi()?.platform;
      if (state.snapshot && sameWorkspacePath(state.snapshot.workspaceRoot, bookRoot, platform)) {
        set({ viewMode: "workbench" });
        return true;
      }
      const remainingDirty = await flushDirtyIfAutoSaveEnabled();
      if (remainingDirty.length > 0) {
        getSessionHooks().openUnsavedPromptForAction(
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

    closeBookTab: async (bookRoot: string, options?: { confirmUnsaved?: boolean }) => {
      const state = get();
      const platform = getApi()?.platform;
      const isClosingActive = Boolean(
        state.snapshot && sameWorkspacePath(state.snapshot.workspaceRoot, bookRoot, platform)
      );
      if (isClosingActive && options?.confirmUnsaved) {
        const remainingDirty = await flushDirtyIfAutoSaveEnabled();
        if (remainingDirty.length > 0) {
          getSessionHooks().openUnsavedPromptForAction(
            { kind: "close-book-tab", bookRoot },
            remainingDirty
          );
          return;
        }
      }
      await performCloseBookTab(bookRoot);
    },

    closeActiveBookToHome: async (options?: { confirmUnsaved?: boolean }) => {
      const activeRoot = get().snapshot?.workspaceRoot;
      if (activeRoot) {
        await get().closeBookTab(activeRoot, options);
        return;
      }
      await performCloseBookToHome();
    }
  };

  return {
    performOpenWorkspace,
    performCreateDemoVault,
    performCloseWorkspace,
    performOpenBookshelfBook,
    performSwitchBookTab,
    performCloseBookTab,
    performCloseBookToHome,
    publicActions
  };
}

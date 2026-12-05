import type { StoreApi } from "zustand";
import type { NovelBridgeApi } from "../../preload/index";
import type { DocCreateCategory } from "../../shared/doc-templates";
import { openWorkspaceTab } from "../layout/dockview-bridge";
import { clampSidebarWidth } from "../layout/useLayoutBudget";
import type {
  EvidenceReaderTarget,
  KbReaderTarget,
  PromptDialogState,
  RightRailTab,
  SidebarTab,
  WorkspaceState
} from "./workspace-state-types";

type SetState = StoreApi<WorkspaceState>["setState"];
type GetState = StoreApi<WorkspaceState>["getState"];

let statusTimer: ReturnType<typeof setTimeout> | null = null;

export function createWorkspaceUiActions(
  set: SetState,
  get: GetState,
  getApi: () => NovelBridgeApi | undefined
) {
  const ensureBufferLoaded = (relPath: string) => {
    const state = get();
    if (state.openFiles[relPath]) return;
    void state.openFile(relPath, false, { activate: false });
  };

  const flushSecondaryDirtyBuffer = (relPath: string | null) => {
    if (!relPath) return;
    const state = get();
    const buf = state.openFiles[relPath];
    if (!buf || (!buf.dirty && !buf.saving) || buf.loading || buf.error) return;
    if (state.settings?.autoSaveEnabled === false) return;
    const rootAtStart = state.snapshot?.workspaceRoot ?? null;
    void (async () => {
      for (let pass = 0; pass < 2; pass++) {
        const cur = get();
        if ((cur.snapshot?.workspaceRoot ?? null) !== rootAtStart) return;
        const latest = cur.openFiles[relPath];
        if (!latest || (!latest.dirty && !latest.saving) || latest.loading || latest.error) return;
        const ok = await cur.saveFile(relPath);
        if (!ok) return;
      }
    })();
  };

  return {
    setRightRailTab: (tab: RightRailTab) => {
      const prev = get();
      if (prev.rightRailTab === "compare" && tab !== "compare") {
        flushSecondaryDirtyBuffer(prev.compareRelPath);
      }
      if (prev.rightRailTab === "docked-doc" && tab !== "docked-doc") {
        flushSecondaryDirtyBuffer(prev.dockedDocRelPath);
      }
      set((state) => ({
        rightRailTab: tab,
        ...(state.rightSidebarOpen ? {} : { rightSidebarOpen: true })
      }));
    },

    openRightRailTab: (tab: RightRailTab) => {
      get().setRightRailTab(tab);
    },

    openEntityDocModal: (relPath: string) => {
      ensureBufferLoaded(relPath);
      set({ entityModalRelPath: relPath });
    },

    closeEntityDocModal: () => {
      flushSecondaryDirtyBuffer(get().entityModalRelPath);
      set({ entityModalRelPath: null });
    },

    dockEntityDocToSidebar: (relPath: string) => {
      ensureBufferLoaded(relPath);
      set({
        entityModalRelPath: null,
        dockedDocRelPath: relPath,
        rightRailTab: "docked-doc",
        rightSidebarOpen: true
      });
    },

    closeDockedDoc: () => {
      flushSecondaryDirtyBuffer(get().dockedDocRelPath);
      set({ dockedDocRelPath: null, rightRailTab: "assistant" });
    },

    setCompareRelPath: (relPath: string | null) => {
      const prev = get().compareRelPath;
      if (prev && prev !== relPath) {
        flushSecondaryDirtyBuffer(prev);
      }
      if (relPath) ensureBufferLoaded(relPath);
      set({ compareRelPath: relPath });
    },

    jumpToDocumentLocation: async (relPath: string, opts?: { snippet?: string; line?: number }) => {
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

    setSidebarTab: (sidebarTab: SidebarTab) => set({ sidebarTab, leftSidebarOpen: true }),
    setSearchQuery: (searchQuery: string) => set({ searchQuery }),
    setSearchOnlyActiveBook: (searchOnlyActiveBook: boolean) => set({ searchOnlyActiveBook }),

    runSearch: async (explicitQuery?: string) => {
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
    setLeftSidebarOpen: (open: boolean) =>
      set({ leftSidebarOpen: open, ...(open ? { focusMode: false } : {}) }),
    setLeftSidebarWidth: (width: number) => {
      const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
      const state = get();
      set({
        leftSidebarWidth: clampSidebarWidth(width, 180, vw, {
          otherSidebarWidth: state.rightSidebarWidth,
          otherSidebarOpen: state.rightSidebarOpen
        })
      });
    },
    toggleRightSidebar: () =>
      set((s) => ({ rightSidebarOpen: !s.rightSidebarOpen, focusMode: false })),
    setRightSidebarOpen: (open: boolean) =>
      set({ rightSidebarOpen: open, ...(open ? { focusMode: false } : {}) }),
    setRightSidebarWidth: (width: number) => {
      const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
      const state = get();
      set({
        rightSidebarWidth: clampSidebarWidth(width, 240, vw, {
          otherSidebarWidth: state.leftSidebarWidth,
          otherSidebarOpen: state.leftSidebarOpen
        })
      });
    },
    toggleBottomDrawer: () =>
      set((s) => ({ bottomDrawerOpen: !s.bottomDrawerOpen, focusMode: false })),
    setBottomDrawerOpen: (open: boolean) => set({ bottomDrawerOpen: open }),
    setBottomDrawerHeight: (height: number) =>
      set({ bottomDrawerHeight: Math.min(680, Math.max(180, height)) }),
    toggleBottomDrawerMaximized: () =>
      set((s) => ({ bottomDrawerMaximized: !s.bottomDrawerMaximized })),
    toggleFocusMode: () => set((s) => ({ focusMode: !s.focusMode })),
    setCommandPaletteOpen: (commandPaletteOpen: boolean) => set({ commandPaletteOpen }),
    setExportModalOpen: (exportModalOpen: boolean) => set({ exportModalOpen }),
    openEvidenceReader: (evidenceReaderTarget: EvidenceReaderTarget) => set({ evidenceReaderTarget }),
    closeEvidenceReader: () => set({ evidenceReaderTarget: null }),
    openKbReader: (kbReaderTarget: KbReaderTarget) => set({ kbReaderTarget }),
    closeKbReader: () => set({ kbReaderTarget: null }),
    setPromptDialog: (promptDialog: PromptDialogState | null) => set({ promptDialog }),
    openCreateDocModal: (opts?: {
      category?: DocCreateCategory;
      targetDirRelPath?: string;
      targetBookId?: string;
      targetBookRoot?: string;
    }) =>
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
    setQuittingLocked: (quittingLocked: boolean) => set({ quittingLocked }),
    clearError: () => set({ errorMessage: null }),

    flashStatus: (msg: string) => {
      set({ statusMessage: msg });
      if (statusTimer) clearTimeout(statusTimer);
      statusTimer = setTimeout(() => set({ statusMessage: null }), 3200);
    }
  };
}

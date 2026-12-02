import { create } from "zustand";
import type { NovelBridgeApi } from "../../preload/index";
import type {
  BoardChangedEvent,
  BoardPatchOp,
  BookContextInfo,
  BookVisualBoard,
  OutlinePresetData,
  WorkspaceMode
} from "../../shared/types";

export interface BoardStoreState {
  bookId: string | null;
  bookRoot: string | null;
  loadedBookRoot: string | null;
  board: BookVisualBoard | null;
  outlinePreset: OutlinePresetData | null;
  summariesByRelPath: Record<string, string>;
  loading: boolean;
  presetLoading: boolean;
  saving: boolean;
  saveStatus: "idle" | "saving" | "saved" | "error";
  error: string | null;
  scratchpadOpen: boolean;

  loadBoard(bookId: string, bookRoot: string): Promise<void>;
  loadOutlinePresetData(
    bookId: string,
    bookRoot: string,
    options?: { sourceDir?: string; relPaths?: string[] }
  ): Promise<void>;
  mergeOutlinePresetData(bookRoot: string, data: OutlinePresetData): void;
  writeBoard(nextBoard: BookVisualBoard): Promise<boolean>;
  patchBoard(
    ops: BoardPatchOp[],
    optimisticUpdater?: (prev: BookVisualBoard) => BookVisualBoard
  ): Promise<boolean>;
  applyRemoteBoardChanged(event: BoardChangedEvent): void;
  initBoardSubscription(): () => void;
  toggleScratchpad(): void;
  setScratchpadOpen(open: boolean): void;
  clearBoard(): void;
}

function normalizePathCompare(pathStr: string | null | undefined): string {
  return String(pathStr ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
}

function collectBoardPaths(board: BookVisualBoard | null): string[] {
  if (!board) return [];
  const set = new Set<string>();
  for (const page of board.pages) {
    for (const node of page.nodes) {
      if (node.linkedRelPath) set.add(node.linkedRelPath);
    }
  }
  for (const card of board.scratchpad) {
    if (card.linkedRelPath) set.add(card.linkedRelPath);
  }
  return Array.from(set);
}

export function toWorkspaceRelPath(
  book: Pick<BookContextInfo, "id"> | null,
  mode: WorkspaceMode,
  bookRelPath: string
): string {
  const clean = bookRelPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!clean) return "";
  if (mode === "single-book" || !book || book.id === ".") {
    return clean;
  }
  const prefix = `${book.id}/`;
  return clean.startsWith(prefix) ? clean : `${prefix}${clean}`;
}

export function toBookRelPath(
  book: Pick<BookContextInfo, "id"> | null,
  mode: WorkspaceMode,
  workspaceRelPath: string
): string {
  const clean = workspaceRelPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!clean) return "";
  if (mode === "single-book" || !book || book.id === ".") {
    return clean;
  }
  const prefix = `${book.id}/`;
  return clean.startsWith(prefix) ? clean.slice(prefix.length) : clean;
}

let savedTimer: ReturnType<typeof setTimeout> | null = null;
let boardReqSeq = 0;
let presetReqSeq = 0;

function markSavedTransient(set: (partial: Partial<BoardStoreState>) => void) {
  set({ saving: false, saveStatus: "saved", error: null });
  if (savedTimer) clearTimeout(savedTimer);
  savedTimer = setTimeout(() => {
    set({ saveStatus: "idle" });
  }, 1800);
}

function getApi(): NovelBridgeApi | undefined {
  if (typeof window !== "undefined") {
    return (window as unknown as { novelApi?: NovelBridgeApi }).novelApi;
  }
  return (globalThis as unknown as { novelApi?: NovelBridgeApi }).novelApi;
}

export const useBoardStore = create<BoardStoreState>((set, get) => ({
  bookId: null,
  bookRoot: null,
  loadedBookRoot: null,
  board: null,
  outlinePreset: null,
  summariesByRelPath: {},
  loading: false,
  presetLoading: false,
  saving: false,
  saveStatus: "idle",
  error: null,
  scratchpadOpen: true,

  loadBoard: async (bookId, bookRoot) => {
    const api = getApi();
    if (!api) return;
    const seq = ++boardReqSeq;
    const isSameLoadedBook =
      normalizePathCompare(get().loadedBookRoot) === normalizePathCompare(bookRoot) &&
      get().board !== null;
    if (isSameLoadedBook) {
      set({ bookId, bookRoot, error: null });
    } else {
      set({
        bookId,
        bookRoot,
        loadedBookRoot: null,
        board: null,
        outlinePreset: null,
        summariesByRelPath: {},
        loading: true,
        saving: false,
        saveStatus: "idle",
        error: null
      });
    }
    const res = await api.board.read({ bookId, bookRoot });
    if (
      seq !== boardReqSeq ||
      normalizePathCompare(get().bookRoot) !== normalizePathCompare(bookRoot)
    ) {
      return;
    }
    if (!res.ok) {
      set({
        loading: false,
        ...(isSameLoadedBook ? {} : { loadedBookRoot: null }),
        error: res.error
      });
      return;
    }
    set({ board: res.data, loadedBookRoot: bookRoot, loading: false, error: null });
    const activePage =
      res.data.pages.find((p) => p.id === res.data.activePageId) ?? res.data.pages[0];
    void get().loadOutlinePresetData(bookId, bookRoot, {
      sourceDir: activePage?.presetSourceDir,
      relPaths: collectBoardPaths(res.data)
    });
  },

  loadOutlinePresetData: async (bookId, bookRoot, options) => {
    const api = getApi();
    if (!api?.board?.getOutlinePresetData) return;
    const seq = ++presetReqSeq;
    set({ presetLoading: true });
    const mergedRelPaths = Array.from(
      new Set([...collectBoardPaths(get().board), ...(options?.relPaths ?? [])])
    );
    const res = await api.board.getOutlinePresetData({
      bookId,
      bookRoot,
      sourceDir: options?.sourceDir,
      relPaths: mergedRelPaths
    });
    if (
      seq !== presetReqSeq ||
      normalizePathCompare(get().bookRoot) !== normalizePathCompare(bookRoot)
    ) {
      return;
    }
    if (!res.ok) {
      set({ presetLoading: false });
      return;
    }
    set((state) => ({
      outlinePreset: res.data,
      summariesByRelPath: {
        ...state.summariesByRelPath,
        ...res.data.summariesByRelPath
      },
      presetLoading: false
    }));
  },

  mergeOutlinePresetData: (bookRoot, data) => {
    if (normalizePathCompare(get().bookRoot) !== normalizePathCompare(bookRoot)) {
      return;
    }
    set((state) => ({
      outlinePreset: data,
      summariesByRelPath: {
        ...state.summariesByRelPath,
        ...data.summariesByRelPath
      },
      presetLoading: false
    }));
  },

  writeBoard: async (nextBoard) => {
    const api = getApi();
    const { bookId, bookRoot, loadedBookRoot, board: prevBoard } = get();
    if (
      !api ||
      !bookId ||
      !bookRoot ||
      !prevBoard ||
      normalizePathCompare(loadedBookRoot) !== normalizePathCompare(bookRoot)
    ) {
      return false;
    }

    const optimistic: BookVisualBoard = {
      ...nextBoard,
      version: 2,
      updatedAt: new Date().toISOString()
    };
    set({ board: optimistic, saving: true, saveStatus: "saving", error: null });

    const res = await api.board.write({ bookId, bookRoot, board: optimistic });
    if (normalizePathCompare(get().bookRoot) !== normalizePathCompare(bookRoot)) {
      return false;
    }
    if (!res.ok) {
      set({
        board: prevBoard,
        saving: false,
        saveStatus: "error",
        error: res.error
      });
      return false;
    }
    set({ board: res.data, loadedBookRoot: bookRoot });
    markSavedTransient(set);
    return true;
  },

  patchBoard: async (ops, optimisticUpdater) => {
    const api = getApi();
    const { bookId, bookRoot, loadedBookRoot, board: prevBoard } = get();
    if (
      !api ||
      !bookId ||
      !bookRoot ||
      !prevBoard ||
      normalizePathCompare(loadedBookRoot) !== normalizePathCompare(bookRoot) ||
      ops.length === 0
    ) {
      return false;
    }

    if (optimisticUpdater) {
      const next = optimisticUpdater(prevBoard);
      set({
        board: { ...next, version: 2, updatedAt: new Date().toISOString() },
        saving: true,
        saveStatus: "saving",
        error: null
      });
    } else {
      set({ saving: true, saveStatus: "saving", error: null });
    }

    const res = await api.board.patch({ bookId, bookRoot, ops });
    if (normalizePathCompare(get().bookRoot) !== normalizePathCompare(bookRoot)) {
      return false;
    }
    if (!res.ok) {
      set({
        board: prevBoard,
        saving: false,
        saveStatus: "error",
        error: res.error
      });
      return false;
    }
    set({ board: res.data, loadedBookRoot: bookRoot });
    markSavedTransient(set);
    return true;
  },

  applyRemoteBoardChanged: (event) => {
    const currentRoot = normalizePathCompare(get().bookRoot);
    const eventRoot = normalizePathCompare(event.bookRoot);
    if (!currentRoot || currentRoot !== eventRoot) return;
    set({ board: event.board, loadedBookRoot: event.bookRoot, error: null });
  },

  initBoardSubscription: () => {
    const api = getApi();
    if (!api) return () => {};
    return api.onBoardChanged((event) => {
      get().applyRemoteBoardChanged(event);
    });
  },

  toggleScratchpad: () => set((s) => ({ scratchpadOpen: !s.scratchpadOpen })),
  setScratchpadOpen: (scratchpadOpen) => set({ scratchpadOpen }),

  clearBoard: () => {
    boardReqSeq++;
    presetReqSeq++;
    set({
      bookId: null,
      bookRoot: null,
      loadedBookRoot: null,
      board: null,
      outlinePreset: null,
      summariesByRelPath: {},
      loading: false,
      presetLoading: false,
      saving: false,
      saveStatus: "idle",
      error: null
    });
  }
}));

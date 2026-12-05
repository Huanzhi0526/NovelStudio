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

export interface PendingBoardFocusTarget {
  pageId: string;
  nodeIds: string[];
  ts: number;
}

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
  pendingFocusTarget: PendingBoardFocusTarget | null;
  revision: number;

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
  focusBoardTarget(pageId: string, nodeIds: string[]): void;
  clearPendingFocusTarget(): void;
  clearBoard(): void;
}

function normalizePathCompare(pathStr: string | null | undefined): string {
  const clean = String(pathStr ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  const isWin = getApi()?.platform === "win32" || /^[a-z]:/i.test(clean);
  return isWin ? clean.toLowerCase() : clean;
}

function collectBoardPaths(_board: BookVisualBoard | null): string[] {
  // Cards and their doc origins live in useCardStore (.novel-studio/cards.json).
  return [];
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
  pendingFocusTarget: null,
  revision: 0,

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
        error: null,
        pendingFocusTarget: null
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
    void get().loadOutlinePresetData(bookId, bookRoot, {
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
    const { bookId, bookRoot, loadedBookRoot, board: prevBoard, revision: startRev } = get();
    if (
      !api ||
      !bookId ||
      !bookRoot ||
      !prevBoard ||
      normalizePathCompare(loadedBookRoot) !== normalizePathCompare(bookRoot)
    ) {
      return false;
    }

    const myRev = startRev + 1;
    const optimistic: BookVisualBoard = {
      ...nextBoard,
      version: 3,
      updatedAt: new Date().toISOString()
    };
    set({ board: optimistic, revision: myRev, saving: true, saveStatus: "saving", error: null });

    const res = await api.board.write({ bookId, bookRoot, board: optimistic });
    if (normalizePathCompare(get().bookRoot) !== normalizePathCompare(bookRoot)) {
      return false;
    }
    if (!res.ok) {
      // Only roll back if no newer remote or local revision superseded this request
      set((cur) => ({
        ...(cur.revision === myRev ? { board: prevBoard } : {}),
        saving: false,
        saveStatus: "error",
        error: res.error
      }));
      return false;
    }
    set((cur) =>
      cur.revision > myRev
        ? { loadedBookRoot: bookRoot }
        : { board: res.data, revision: myRev, loadedBookRoot: bookRoot }
    );
    markSavedTransient(set);
    return true;
  },

  patchBoard: async (ops, optimisticUpdater) => {
    const api = getApi();
    const { bookId, bookRoot, loadedBookRoot, board: prevBoard, revision: startRev } = get();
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

    const myRev = startRev + 1;
    if (optimisticUpdater) {
      const next = optimisticUpdater(prevBoard);
      set({
        board: { ...next, version: 3, updatedAt: new Date().toISOString() },
        revision: myRev,
        saving: true,
        saveStatus: "saving",
        error: null
      });
    } else {
      set({ revision: myRev, saving: true, saveStatus: "saving", error: null });
    }

    const res = await api.board.patch({ bookId, bookRoot, ops });
    if (normalizePathCompare(get().bookRoot) !== normalizePathCompare(bookRoot)) {
      return false;
    }
    if (!res.ok) {
      set((cur) => ({
        ...(cur.revision === myRev ? { board: prevBoard } : {}),
        saving: false,
        saveStatus: "error",
        error: res.error
      }));
      return false;
    }
    set((cur) =>
      cur.revision > myRev
        ? { loadedBookRoot: bookRoot }
        : { board: res.data, revision: myRev, loadedBookRoot: bookRoot }
    );
    markSavedTransient(set);
    return true;
  },

  applyRemoteBoardChanged: (event) => {
    const currentRoot = normalizePathCompare(get().bookRoot);
    const eventRoot = normalizePathCompare(event.bookRoot);
    if (!currentRoot || currentRoot !== eventRoot) return;
    set((cur) => ({
      board: event.board,
      revision: cur.revision + 1,
      loadedBookRoot: event.bookRoot,
      error: null
    }));
  },

  initBoardSubscription: () => {
    const api = getApi();
    if (!api) return () => {};
    return api.onBoardChanged((event) => {
      get().applyRemoteBoardChanged(event);
    });
  },

  focusBoardTarget: (pageId, nodeIds) => {
    set({
      pendingFocusTarget: {
        pageId,
        nodeIds: [...nodeIds],
        ts: Date.now()
      }
    });
    const { board, patchBoard } = get();
    if (
      board &&
      board.activePageId !== pageId &&
      board.pages.some((page) => page.id === pageId)
    ) {
      void patchBoard([{ op: "setActivePage", id: pageId }], (prev) => ({
        ...prev,
        activePageId: pageId
      }));
    }
  },

  clearPendingFocusTarget: () => {
    if (get().pendingFocusTarget !== null) {
      set({ pendingFocusTarget: null });
    }
  },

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
      error: null,
      pendingFocusTarget: null,
      revision: 0
    });
  }
}));

import { create } from "zustand";
import type { NovelBridgeApi } from "../../preload/index";
import type {
  AutoOutlineItem,
  BoardChangedEvent,
  BoardPatchOp,
  BookContextInfo,
  BookVisualBoard,
  WorkspaceMode
} from "../../shared/types";

export interface BoardStoreState {
  bookId: string | null;
  bookRoot: string | null;
  loadedBookRoot: string | null;
  board: BookVisualBoard | null;
  autoOutline: AutoOutlineItem[];
  loading: boolean;
  outlineLoading: boolean;
  saving: boolean;
  saveStatus: "idle" | "saving" | "saved" | "error";
  error: string | null;

  loadBoard(bookId: string, bookRoot: string): Promise<void>;
  loadAutoOutline(bookId: string, bookRoot: string): Promise<void>;
  writeBoard(nextBoard: BookVisualBoard): Promise<boolean>;
  patchBoard(
    ops: BoardPatchOp[],
    optimisticUpdater?: (prev: BookVisualBoard) => BookVisualBoard
  ): Promise<boolean>;
  applyRemoteBoardChanged(event: BoardChangedEvent): void;
  initBoardSubscription(): () => void;
  clearBoard(): void;
}

function normalizePathCompare(pathStr: string | null | undefined): string {
  return String(pathStr ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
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
let outlineReqSeq = 0;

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
  autoOutline: [],
  loading: false,
  outlineLoading: false,
  saving: false,
  saveStatus: "idle",
  error: null,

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
        autoOutline: [],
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
  },

  loadAutoOutline: async (bookId, bookRoot) => {
    const api = getApi();
    if (!api) return;
    const seq = ++outlineReqSeq;
    set({ outlineLoading: true });
    const res = await api.board.getAutoOutline({ bookId, bookRoot });
    if (
      seq !== outlineReqSeq ||
      normalizePathCompare(get().bookRoot) !== normalizePathCompare(bookRoot)
    ) {
      return;
    }
    if (!res.ok) {
      set({ outlineLoading: false, error: res.error });
      return;
    }
    set({ autoOutline: res.data, outlineLoading: false });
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
      version: 1,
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
        board: { ...next, updatedAt: new Date().toISOString() },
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

  clearBoard: () => {
    boardReqSeq++;
    outlineReqSeq++;
    set({
      bookId: null,
      bookRoot: null,
      loadedBookRoot: null,
      board: null,
      autoOutline: [],
      loading: false,
      outlineLoading: false,
      saving: false,
      saveStatus: "idle",
      error: null
    });
  }
}));

import { create } from "zustand";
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

function markSavedTransient(set: (partial: Partial<BoardStoreState>) => void) {
  set({ saving: false, saveStatus: "saved", error: null });
  if (savedTimer) clearTimeout(savedTimer);
  savedTimer = setTimeout(() => {
    set({ saveStatus: "idle" });
  }, 1800);
}

export const useBoardStore = create<BoardStoreState>((set, get) => ({
  bookId: null,
  bookRoot: null,
  board: null,
  autoOutline: [],
  loading: false,
  outlineLoading: false,
  saving: false,
  saveStatus: "idle",
  error: null,

  loadBoard: async (bookId, bookRoot) => {
    const api = window.novelApi;
    if (!api) return;
    set({ bookId, bookRoot, loading: true, error: null });
    const res = await api.board.read({ bookId, bookRoot });
    if (normalizePathCompare(get().bookRoot) !== normalizePathCompare(bookRoot)) {
      return;
    }
    if (!res.ok) {
      set({ loading: false, error: res.error });
      return;
    }
    set({ board: res.data, loading: false, error: null });
  },

  loadAutoOutline: async (bookId, bookRoot) => {
    const api = window.novelApi;
    if (!api) return;
    set({ outlineLoading: true });
    const res = await api.board.getAutoOutline({ bookId, bookRoot });
    if (normalizePathCompare(get().bookRoot) !== normalizePathCompare(bookRoot)) {
      return;
    }
    if (!res.ok) {
      set({ outlineLoading: false, error: res.error });
      return;
    }
    set({ autoOutline: res.data, outlineLoading: false });
  },

  writeBoard: async (nextBoard) => {
    const api = window.novelApi;
    const { bookId, bookRoot, board: prevBoard } = get();
    if (!api || !bookId || !bookRoot) return false;

    const optimistic: BookVisualBoard = {
      ...nextBoard,
      version: 1,
      updatedAt: new Date().toISOString()
    };
    set({ board: optimistic, saving: true, saveStatus: "saving", error: null });

    const res = await api.board.write({ bookId, bookRoot, board: optimistic });
    if (!res.ok) {
      set({
        board: prevBoard,
        saving: false,
        saveStatus: "error",
        error: res.error
      });
      return false;
    }
    set({ board: res.data });
    markSavedTransient(set);
    return true;
  },

  patchBoard: async (ops, optimisticUpdater) => {
    const api = window.novelApi;
    const { bookId, bookRoot, board: prevBoard } = get();
    if (!api || !bookId || !bookRoot || ops.length === 0) return false;

    if (prevBoard && optimisticUpdater) {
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
    if (!res.ok) {
      set({
        board: prevBoard,
        saving: false,
        saveStatus: "error",
        error: res.error
      });
      return false;
    }
    set({ board: res.data });
    markSavedTransient(set);
    return true;
  },

  applyRemoteBoardChanged: (event) => {
    const currentRoot = normalizePathCompare(get().bookRoot);
    const eventRoot = normalizePathCompare(event.bookRoot);
    if (!currentRoot || currentRoot !== eventRoot) return;
    set({ board: event.board, error: null });
  },

  initBoardSubscription: () => {
    const api = window.novelApi;
    if (!api) return () => {};
    return api.onBoardChanged((event) => {
      get().applyRemoteBoardChanged(event);
    });
  },

  clearBoard: () => {
    set({
      bookId: null,
      bookRoot: null,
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

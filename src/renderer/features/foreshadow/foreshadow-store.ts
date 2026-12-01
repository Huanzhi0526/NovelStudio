import { create } from "zustand";
import type { NovelBridgeApi } from "../../../preload/index";
import type {
  BookForeshadowStore,
  ForeshadowChangedEvent,
  ForeshadowItem,
  ForeshadowStatus,
  ForeshadowUpsertInput
} from "../../../shared/types";

export interface ForeshadowScrollTarget {
  workspaceRelPath: string;
  id: string;
  anchorText: string;
  contextBefore: string;
  contextAfter: string;
  requestedAt: number;
}

export interface ForeshadowStoreState {
  bookId: string | null;
  bookRoot: string | null;
  items: ForeshadowItem[];
  updatedAt: string | null;
  loading: boolean;
  error: string | null;
  pendingScrollTarget: ForeshadowScrollTarget | null;

  loadForeshadows(bookId: string, bookRoot: string): Promise<void>;
  upsertForeshadow(
    bookId: string,
    bookRoot: string,
    input: ForeshadowUpsertInput
  ): Promise<ForeshadowItem | null>;
  toggleStatus(
    bookId: string,
    bookRoot: string,
    id: string,
    status: ForeshadowStatus,
    resolvedRelPath?: string
  ): Promise<ForeshadowItem | null>;
  deleteForeshadow(bookId: string, bookRoot: string, id: string): Promise<boolean>;
  applyRemoteChanged(event: ForeshadowChangedEvent): void;
  initSubscription(): () => void;
  clearForeshadows(): void;
  requestScrollTarget(target: Omit<ForeshadowScrollTarget, "requestedAt">): void;
  clearScrollTarget(): void;
}

function getApi(): NovelBridgeApi | undefined {
  if (typeof window !== "undefined") {
    return (window as unknown as { novelApi?: NovelBridgeApi }).novelApi;
  }
  return (globalThis as unknown as { novelApi?: NovelBridgeApi }).novelApi;
}

function normalizePathCompare(pathStr: string | null | undefined): string {
  return String(pathStr ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
}

let loadSeq = 0;

function applyStorePayload(store: BookForeshadowStore): Partial<ForeshadowStoreState> {
  return {
    items: store.items,
    updatedAt: store.updatedAt,
    loading: false,
    error: null
  };
}

export const useForeshadowStore = create<ForeshadowStoreState>((set, get) => ({
  bookId: null,
  bookRoot: null,
  items: [],
  updatedAt: null,
  loading: false,
  error: null,
  pendingScrollTarget: null,

  loadForeshadows: async (bookId, bookRoot) => {
    const api = getApi();
    if (!api?.foreshadow) return;
    const seq = ++loadSeq;
    set({ bookId, bookRoot, loading: true, error: null });
    const res = await api.foreshadow.list({ bookId, bookRoot });
    if (seq !== loadSeq) return;
    if (!res.ok) {
      set({ loading: false, error: res.error });
      return;
    }
    set({
      bookId,
      bookRoot,
      ...applyStorePayload(res.data)
    });
  },

  upsertForeshadow: async (bookId, bookRoot, input) => {
    const api = getApi();
    if (!api?.foreshadow) return null;
    const res = await api.foreshadow.upsert({ bookId, bookRoot, input });
    if (!res.ok) {
      set({ error: res.error });
      return null;
    }
    if (normalizePathCompare(get().bookRoot) === normalizePathCompare(bookRoot)) {
      set(applyStorePayload(res.data.store));
    }
    return res.data.item;
  },

  toggleStatus: async (bookId, bookRoot, id, status, resolvedRelPath) => {
    const api = getApi();
    if (!api?.foreshadow) return null;
    const res = await api.foreshadow.toggleStatus({
      bookId,
      bookRoot,
      id,
      status,
      resolvedRelPath
    });
    if (!res.ok) {
      set({ error: res.error });
      return null;
    }
    if (normalizePathCompare(get().bookRoot) === normalizePathCompare(bookRoot)) {
      set(applyStorePayload(res.data.store));
    }
    return res.data.item;
  },

  deleteForeshadow: async (bookId, bookRoot, id) => {
    const api = getApi();
    if (!api?.foreshadow) return false;
    const res = await api.foreshadow.delete({ bookId, bookRoot, id });
    if (!res.ok) {
      set({ error: res.error });
      return false;
    }
    if (normalizePathCompare(get().bookRoot) === normalizePathCompare(bookRoot)) {
      set(applyStorePayload(res.data.store));
    }
    return res.data.deleted;
  },

  applyRemoteChanged: (event) => {
    const curRoot = get().bookRoot;
    if (!curRoot) return;
    if (normalizePathCompare(curRoot) !== normalizePathCompare(event.bookRoot)) return;
    set(applyStorePayload(event.store));
  },

  initSubscription: () => {
    const api = getApi();
    if (!api?.onForeshadowChanged) return () => {};
    return api.onForeshadowChanged((ev) => {
      get().applyRemoteChanged(ev);
    });
  },

  clearForeshadows: () => {
    loadSeq += 1;
    set({
      bookId: null,
      bookRoot: null,
      items: [],
      updatedAt: null,
      loading: false,
      error: null,
      pendingScrollTarget: null
    });
  },

  requestScrollTarget: (target) => {
    set({
      pendingScrollTarget: {
        ...target,
        requestedAt: Date.now()
      }
    });
  },

  clearScrollTarget: () => set({ pendingScrollTarget: null })
}));

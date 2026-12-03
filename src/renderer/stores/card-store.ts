import { create } from "zustand";
import type { NovelBridgeApi } from "../../preload/index";
import type {
  BookCard,
  BookCardChangedEvent,
  BookCardUpsertInput,
  ExportCardToMdResult
} from "../../shared/types";

export const CARD_DND_MIME = "application/x-novel-studio-card";

const MAX_FLOATING_CARDS = 3;
export const FLOATING_CARD_WIDTH = 264;
const FLOATING_CARD_HEIGHT = 200;
export const FLOATING_CARD_MIN_Y = 48;

export function clampFloatingPosition(pos: { x: number; y: number }): { x: number; y: number } {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const maxX = Math.max(12, vw - FLOATING_CARD_WIDTH - 12);
  const maxY = Math.max(FLOATING_CARD_MIN_Y, vh - 72);
  return {
    x: Math.round(Math.max(12, Math.min(maxX, pos.x))),
    y: Math.round(Math.max(FLOATING_CARD_MIN_Y, Math.min(maxY, pos.y)))
  };
}

export interface ExportCardToMdInput {
  cardId?: string;
  title?: string;
  content?: string;
  targetDir?: string;
  bindOrigin?: boolean;
}

export interface CardStoreState {
  bookId: string | null;
  bookRoot: string | null;
  cards: BookCard[];
  loading: boolean;
  error: string | null;
  floatingCardIds: string[];
  floatingPositions: Record<string, { x: number; y: number }>;

  loadCards(bookId: string, bookRoot: string): Promise<void>;
  upsertCard(input: BookCardUpsertInput): Promise<BookCard | null>;
  upsertCardForBook(
    bookId: string,
    bookRoot: string,
    input: BookCardUpsertInput
  ): Promise<{ ok: true; card: BookCard } | { ok: false; error: string }>;
  deleteCard(id: string): Promise<boolean>;
  exportCardToMd(
    payloadOrCardId: string | ExportCardToMdInput,
    targetDir?: string
  ): Promise<ExportCardToMdResult | null>;
  applyRemoteCardsChanged(event: BookCardChangedEvent): void;
  initCardsSubscription(): () => void;
  pinFloatingCard(id: string): "pinned" | "already" | "limit";
  unpinFloatingCard(id: string): void;
  toggleFloatingCard(id: string): "pinned" | "unpinned" | "limit";
  setFloatingPosition(id: string, pos: { x: number; y: number }): void;
  clearCards(): void;
}

function getApi(): NovelBridgeApi | undefined {
  if (typeof window !== "undefined") {
    return (window as unknown as { novelApi?: NovelBridgeApi }).novelApi;
  }
  return (globalThis as unknown as { novelApi?: NovelBridgeApi }).novelApi;
}

function normalizePathCompare(pathStr: string | null | undefined): string {
  const clean = String(pathStr ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  const isWin = getApi()?.platform === "win32";
  return isWin ? clean.toLowerCase() : clean;
}

function allocateFloatingPosition(
  existingIds: readonly string[],
  existingPositions: Record<string, { x: number; y: number }>
): { x: number; y: number } {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;

  const baseX = Math.max(24, Math.min(vw - FLOATING_CARD_WIDTH - 24, vw - 660));
  const candidateSlots: Array<{ x: number; y: number }> = [
    { x: baseX, y: 84 },
    { x: baseX, y: Math.min(vh - FLOATING_CARD_HEIGHT - 24, 304) },
    { x: Math.max(24, baseX - FLOATING_CARD_WIDTH - 16), y: 84 },
    { x: Math.max(24, baseX - 36), y: Math.min(vh - FLOATING_CARD_HEIGHT - 24, 148) }
  ];

  const occupied = existingIds
    .map((id) => existingPositions[id])
    .filter((pos): pos is { x: number; y: number } => Boolean(pos));

  for (const slot of candidateSlots) {
    const overlaps = occupied.some(
      (pos) => Math.abs(pos.x - slot.x) < 180 && Math.abs(pos.y - slot.y) < 140
    );
    if (!overlaps) {
      return {
        x: Math.max(16, Math.min(vw - FLOATING_CARD_WIDTH - 16, slot.x)),
        y: Math.max(52, Math.min(vh - FLOATING_CARD_HEIGHT - 16, slot.y))
      };
    }
  }

  const index = occupied.length;
  return {
    x: Math.max(16, Math.min(vw - FLOATING_CARD_WIDTH - 16, baseX - index * 28)),
    y: Math.max(52, Math.min(vh - FLOATING_CARD_HEIGHT - 16, 84 + index * 40))
  };
}

function pruneFloatingIds(ids: readonly string[], cards: readonly BookCard[]): string[] {
  const validIds = new Set(cards.map((c) => c.id));
  return ids.filter((id) => validIds.has(id)).slice(0, MAX_FLOATING_CARDS);
}

let cardsReqSeq = 0;

export const useCardStore = create<CardStoreState>((set, get) => ({
  bookId: null,
  bookRoot: null,
  cards: [],
  loading: false,
  error: null,
  floatingCardIds: [],
  floatingPositions: {},

  loadCards: async (bookId, bookRoot) => {
    const api = getApi();
    if (!api?.cards) return;
    const seq = ++cardsReqSeq;
    const sameBook = normalizePathCompare(get().bookRoot) === normalizePathCompare(bookRoot);
    set({
      bookId,
      bookRoot,
      loading: true,
      error: null,
      ...(sameBook
        ? {}
        : {
            cards: [],
            floatingCardIds: [],
            floatingPositions: {}
          })
    });

    const res = await api.cards.list({ bookId, bookRoot });
    if (
      seq !== cardsReqSeq ||
      normalizePathCompare(get().bookRoot) !== normalizePathCompare(bookRoot)
    ) {
      return;
    }

    if (!res.ok) {
      set({ loading: false, error: res.error });
      return;
    }

    const nextCards = res.data.cards ?? [];
    set((state) => ({
      cards: nextCards,
      floatingCardIds: pruneFloatingIds(state.floatingCardIds, nextCards),
      loading: false,
      error: null
    }));
  },

  upsertCard: async (input) => {
    const api = getApi();
    const { bookId, bookRoot } = get();
    if (!api?.cards || !bookId || !bookRoot) return null;

    const reqRoot = bookRoot;
    const res = await api.cards.upsert({ bookId, bookRoot, input });
    if (normalizePathCompare(get().bookRoot) !== normalizePathCompare(reqRoot)) {
      return null;
    }

    if (!res.ok) {
      set({ error: res.error });
      return null;
    }

    set({
      cards: res.data.collection.cards,
      error: null
    });
    return res.data.card;
  },

  upsertCardForBook: async (bookId, bookRoot, input) => {
    const api = getApi();
    if (!api?.cards || !bookId || !bookRoot) {
      return { ok: false, error: "卡片服务暂不可用" };
    }
    const res = await api.cards.upsert({ bookId, bookRoot, input });
    if (!res.ok) {
      if (normalizePathCompare(get().bookRoot) === normalizePathCompare(bookRoot)) {
        set({ error: res.error });
      }
      return { ok: false, error: res.error };
    }
    if (normalizePathCompare(get().bookRoot) === normalizePathCompare(bookRoot)) {
      set({
        cards: res.data.collection.cards,
        error: null
      });
    }
    return { ok: true, card: res.data.card };
  },

  deleteCard: async (id) => {
    const api = getApi();
    const { bookId, bookRoot } = get();
    if (!api?.cards || !bookId || !bookRoot) return false;

    const reqRoot = bookRoot;
    const res = await api.cards.delete({ bookId, bookRoot, id });
    if (normalizePathCompare(get().bookRoot) !== normalizePathCompare(reqRoot)) {
      return false;
    }

    if (!res.ok) {
      set({ error: res.error });
      return false;
    }

    set((state) => {
      const nextPositions = { ...state.floatingPositions };
      delete nextPositions[id];
      return {
        cards: res.data.collection.cards,
        floatingCardIds: state.floatingCardIds.filter((fid) => fid !== id),
        floatingPositions: nextPositions,
        error: null
      };
    });
    return res.data.deleted;
  },

  exportCardToMd: async (payloadOrCardId, legacyTargetDir) => {
    const api = getApi();
    const { bookId, bookRoot } = get();
    if (!api?.cards || !bookId || !bookRoot) return null;

    const input: ExportCardToMdInput =
      typeof payloadOrCardId === "string"
        ? { cardId: payloadOrCardId, targetDir: legacyTargetDir }
        : payloadOrCardId;

    const reqRoot = bookRoot;
    const res = await api.cards.exportToMd({
      bookId,
      bookRoot,
      ...(input.cardId !== undefined ? { cardId: input.cardId } : {}),
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.content !== undefined ? { content: input.content } : {}),
      ...(input.targetDir !== undefined ? { targetDir: input.targetDir } : {}),
      ...(input.bindOrigin !== undefined ? { bindOrigin: input.bindOrigin } : {})
    });
    if (normalizePathCompare(get().bookRoot) !== normalizePathCompare(reqRoot)) {
      return null;
    }

    if (!res.ok) {
      set({ error: res.error });
      return null;
    }

    if (res.data.collection) {
      const nextCards = res.data.collection.cards ?? [];
      set((state) => ({
        cards: nextCards,
        floatingCardIds: pruneFloatingIds(state.floatingCardIds, nextCards),
        error: null
      }));
    } else {
      set({ error: null });
    }
    return res.data;
  },

  applyRemoteCardsChanged: (event) => {
    const currentRoot = normalizePathCompare(get().bookRoot);
    const eventRoot = normalizePathCompare(event.bookRoot);
    if (!currentRoot || currentRoot !== eventRoot) return;
    const nextCards = event.collection.cards ?? [];
    set((state) => ({
      cards: nextCards,
      floatingCardIds: pruneFloatingIds(state.floatingCardIds, nextCards),
      error: null
    }));
  },

  initCardsSubscription: () => {
    const api = getApi();
    if (!api?.onCardsChanged) return () => {};
    return api.onCardsChanged((event) => {
      get().applyRemoteCardsChanged(event);
    });
  },

  pinFloatingCard: (id) => {
    const cur = get();
    if (cur.floatingCardIds.includes(id)) return "already";
    if (cur.floatingCardIds.length >= MAX_FLOATING_CARDS) return "limit";
    set((state) => {
      if (state.floatingCardIds.includes(id)) return state;
      if (state.floatingCardIds.length >= MAX_FLOATING_CARDS) return state;
      const existingPos = state.floatingPositions[id];
      const rawPos =
        existingPos ?? allocateFloatingPosition(state.floatingCardIds, state.floatingPositions);
      return {
        floatingCardIds: [...state.floatingCardIds, id],
        floatingPositions: {
          ...state.floatingPositions,
          [id]: clampFloatingPosition(rawPos)
        }
      };
    });
    return "pinned";
  },

  unpinFloatingCard: (id) => {
    set((state) => ({
      floatingCardIds: state.floatingCardIds.filter((fid) => fid !== id)
    }));
  },

  toggleFloatingCard: (id) => {
    const { floatingCardIds, pinFloatingCard, unpinFloatingCard } = get();
    if (floatingCardIds.includes(id)) {
      unpinFloatingCard(id);
      return "unpinned";
    }
    const outcome = pinFloatingCard(id);
    return outcome === "limit" ? "limit" : "pinned";
  },

  setFloatingPosition: (id, pos) => {
    const clamped = clampFloatingPosition(pos);
    set((state) => ({
      floatingPositions: {
        ...state.floatingPositions,
        [id]: clamped
      }
    }));
  },

  clearCards: () => {
    cardsReqSeq += 1;
    set({
      bookId: null,
      bookRoot: null,
      cards: [],
      loading: false,
      error: null,
      floatingCardIds: [],
      floatingPositions: {}
    });
  }
}));

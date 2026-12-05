import type { StoreApi } from "zustand";
import type { BookPreferences } from "../../shared/types";
import { getRendererNovelApi, normalizeBookCacheKey } from "./editor-prefs-persistence";
import type { EditorPrefsState } from "./editor-prefs-store";

type SetState = StoreApi<EditorPrefsState>["setState"];
type GetState = StoreApi<EditorPrefsState>["getState"];

let bookContextLoadSeq = 0;
const indexLoadSeqByKey = new Map<string, number>();
const statsLoadSeqByKey = new Map<string, number>();

async function persistBookPrefs(
  bookId: string | null | undefined,
  bookRoot: string | undefined,
  nextPrefs: BookPreferences
): Promise<void> {
  const api = getRendererNovelApi();
  if (!api || !bookId) return;
  await api.book.savePrefs({ bookId, bookRoot, prefs: nextPrefs });
}

function resolveExistingBookPrefs(cur: EditorPrefsState, cacheKey: string): BookPreferences {
  return (
    (cacheKey && cur.bookPrefsById[cacheKey]) || {
      version: 1 as const,
      dailyWordGoal: cur.dailyWordGoal,
      firstLineIndent: cur.firstLineIndent,
      entityHighlightEnabled: cur.entityHighlightEnabled,
      typewriterMode: cur.typewriterMode
    }
  );
}

export function createEditorBookContextActions(set: SetState, get: GetState) {
  const updateBookPrefField = async <
    K extends "firstLineIndent" | "entityHighlightEnabled" | "typewriterMode" | "dailyWordGoal"
  >(
    field: K,
    nextVal: BookPreferences[K],
    bookId?: string | null,
    bookRoot?: string
  ) => {
    const cur = get();
    const cacheKey = normalizeBookCacheKey(bookId, bookRoot);
    const updated: BookPreferences = {
      ...resolveExistingBookPrefs(cur, cacheKey),
      [field]: nextVal
    };
    set((s) => ({
      [field]: nextVal,
      ...(cacheKey ? { bookPrefsById: { ...s.bookPrefsById, [cacheKey]: updated } } : {})
    }));
    await persistBookPrefs(bookId, bookRoot, updated);
  };

  return {
    loadBookContextData: async (bookId: string, bookRoot?: string) => {
      const api = getRendererNovelApi();
      const cacheKey = normalizeBookCacheKey(bookId, bookRoot);
      if (!api || !bookId || !cacheKey) return;

      const seq = ++bookContextLoadSeq;
      const indexSeq = (indexLoadSeqByKey.get(cacheKey) ?? 0) + 1;
      const statsSeq = (statsLoadSeqByKey.get(cacheKey) ?? 0) + 1;
      indexLoadSeqByKey.set(cacheKey, indexSeq);
      statsLoadSeqByKey.set(cacheKey, statsSeq);
      set({ activeBookCacheKey: cacheKey });

      const [prefsRes, indexRes, statsRes] = await Promise.all([
        api.book.getPrefs({ bookId, bookRoot }),
        api.book.getIndex({ bookId, bookRoot }),
        api.book.getWritingStats({ bookId, bookRoot })
      ]);

      set((state) => {
        const next: Partial<EditorPrefsState> = {};
        const isCurrentActive = seq === bookContextLoadSeq && state.activeBookCacheKey === cacheKey;
        if (prefsRes.ok) {
          if (isCurrentActive) {
            next.firstLineIndent = prefsRes.data.firstLineIndent;
            next.entityHighlightEnabled = prefsRes.data.entityHighlightEnabled;
            next.typewriterMode = prefsRes.data.typewriterMode;
            next.dailyWordGoal = prefsRes.data.dailyWordGoal;
          }
          next.bookPrefsById = { ...state.bookPrefsById, [cacheKey]: prefsRes.data };
        }
        if (indexRes.ok && indexLoadSeqByKey.get(cacheKey) === indexSeq) {
          next.bookIndexById = { ...state.bookIndexById, [cacheKey]: indexRes.data };
        }
        if (statsRes.ok && statsLoadSeqByKey.get(cacheKey) === statsSeq) {
          next.writingStatsById = { ...state.writingStatsById, [cacheKey]: statsRes.data };
        }
        return next;
      });
    },

    refreshBookIndex: async (bookId: string, bookRoot?: string) => {
      const api = getRendererNovelApi();
      const cacheKey = normalizeBookCacheKey(bookId, bookRoot);
      if (!api || !bookId || !cacheKey) return;
      const seq = (indexLoadSeqByKey.get(cacheKey) ?? 0) + 1;
      indexLoadSeqByKey.set(cacheKey, seq);
      const res = await api.book.getIndex({ bookId, bookRoot });
      if (res.ok && indexLoadSeqByKey.get(cacheKey) === seq) {
        set((state) => ({
          bookIndexById: { ...state.bookIndexById, [cacheKey]: res.data }
        }));
      }
    },

    refreshWritingStats: async (bookId: string, bookRoot?: string) => {
      const api = getRendererNovelApi();
      const cacheKey = normalizeBookCacheKey(bookId, bookRoot);
      if (!api || !bookId || !cacheKey) return;
      const seq = (statsLoadSeqByKey.get(cacheKey) ?? 0) + 1;
      statsLoadSeqByKey.set(cacheKey, seq);
      const res = await api.book.getWritingStats({ bookId, bookRoot });
      if (res.ok && statsLoadSeqByKey.get(cacheKey) === seq) {
        set((state) => ({
          writingStatsById: { ...state.writingStatsById, [cacheKey]: res.data }
        }));
      }
    },

    toggleFirstLineIndent: async (bookId?: string | null, bookRoot?: string) => {
      await updateBookPrefField("firstLineIndent", !get().firstLineIndent, bookId, bookRoot);
    },

    toggleEntityHighlight: async (bookId?: string | null, bookRoot?: string) => {
      await updateBookPrefField(
        "entityHighlightEnabled",
        !get().entityHighlightEnabled,
        bookId,
        bookRoot
      );
    },

    toggleTypewriterMode: async (bookId?: string | null, bookRoot?: string) => {
      await updateBookPrefField("typewriterMode", !get().typewriterMode, bookId, bookRoot);
    },

    setDailyWordGoal: async (goal: number, bookId?: string | null, bookRoot?: string) => {
      const safeGoal = Math.max(100, Math.min(200_000, Math.round(goal)));
      await updateBookPrefField("dailyWordGoal", safeGoal, bookId, bookRoot);
      if (bookId) {
        await get().refreshWritingStats(bookId, bookRoot);
      }
    },

    clearBookCaches: () => {
      bookContextLoadSeq += 1;
      indexLoadSeqByKey.clear();
      statsLoadSeqByKey.clear();
      set({
        activeBookCacheKey: null,
        bookIndexById: {},
        writingStatsById: {},
        bookPrefsById: {}
      });
    }
  };
}

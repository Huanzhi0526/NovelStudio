import { create } from "zustand";
import type { NovelBridgeApi } from "../../preload/index";
import type {
  BookIndexData,
  BookPreferences,
  BookWritingStats,
  ExpansionTargetLength,
  ExpansionTriggerSyntax,
  SelectionQuickAction
} from "../../shared/types";
import {
  applyEditorComfortCssVars,
  applyEditorFontCssVar,
  applyEditorWidthCssVars,
  DEFAULT_SELECTION_QUICK_ACTIONS,
  EDITOR_COMFORT_PRESETS,
  EDITOR_FONT_PRESETS,
  EDITOR_WIDTH_PRESETS,
  type EditorComfortPreset,
  type EditorFontPreset,
  type EditorWidthPreset
} from "./editor-comfort-presets";

export {
  applyEditorComfortCssVars,
  applyEditorFontCssVar,
  applyEditorWidthCssVars,
  DEFAULT_SELECTION_QUICK_ACTIONS,
  EDITOR_COMFORT_PRESETS,
  EDITOR_FONT_PRESETS,
  EDITOR_WIDTH_PRESETS,
  type EditorComfortPreset,
  type EditorFontPreset,
  type EditorWidthPreset
};

const PREFS_STORAGE_KEY = "novel-studio:editor-prefs:v1";

interface PersistedGlobalPrefs {
  livePreview: boolean;
  editorComfort: EditorComfortPreset;
  editorWidthPreset: EditorWidthPreset;
  editorFontPreset: EditorFontPreset;
  customEditorFont: string;
  expansionSyntax: ExpansionTriggerSyntax;
  expansionPrefix: string;
  expansionQuickMode: boolean;
  expansionDefaultLength: ExpansionTargetLength;
  autoIncludeMaterials: boolean;
  selectionQuickActions: SelectionQuickAction[];
}

function loadPersistedGlobalPrefs(): PersistedGlobalPrefs {
  const fallback: PersistedGlobalPrefs = {
    livePreview: true,
    editorComfort: "standard",
    editorWidthPreset: "wide",
    editorFontPreset: "noto-serif",
    customEditorFont: "",
    expansionSyntax: "double",
    expansionPrefix: "AI",
    expansionQuickMode: true,
    expansionDefaultLength: "default",
    autoIncludeMaterials: true,
    selectionQuickActions: DEFAULT_SELECTION_QUICK_ACTIONS
  };
  if (typeof window === "undefined" || !window.localStorage) return fallback;
  try {
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PersistedGlobalPrefs>;
    return {
      livePreview: typeof parsed.livePreview === "boolean" ? parsed.livePreview : fallback.livePreview,
      editorComfort:
        parsed.editorComfort === "compact" ||
        parsed.editorComfort === "standard" ||
        parsed.editorComfort === "relaxed"
          ? parsed.editorComfort
          : fallback.editorComfort,
      editorWidthPreset:
        parsed.editorWidthPreset === "standard" ||
        parsed.editorWidthPreset === "wide" ||
        parsed.editorWidthPreset === "full"
          ? parsed.editorWidthPreset
          : fallback.editorWidthPreset,
      editorFontPreset:
        parsed.editorFontPreset === "noto-serif" ||
        parsed.editorFontPreset === "lxgw-wenkai" ||
        parsed.editorFontPreset === "sans" ||
        parsed.editorFontPreset === "custom"
          ? parsed.editorFontPreset
          : fallback.editorFontPreset,
      customEditorFont:
        typeof parsed.customEditorFont === "string"
          ? parsed.customEditorFont
          : fallback.customEditorFont,
      expansionSyntax:
        parsed.expansionSyntax === "paren" ||
        parsed.expansionSyntax === "double" ||
        parsed.expansionSyntax === "prefixed"
          ? parsed.expansionSyntax
          : fallback.expansionSyntax,
      expansionPrefix:
        typeof parsed.expansionPrefix === "string" && parsed.expansionPrefix.trim()
          ? parsed.expansionPrefix.trim()
          : fallback.expansionPrefix,
      expansionQuickMode:
        typeof parsed.expansionQuickMode === "boolean"
          ? parsed.expansionQuickMode
          : fallback.expansionQuickMode,
      expansionDefaultLength:
        parsed.expansionDefaultLength === "default" ||
        parsed.expansionDefaultLength === "short" ||
        parsed.expansionDefaultLength === "medium" ||
        parsed.expansionDefaultLength === "long"
          ? parsed.expansionDefaultLength
          : fallback.expansionDefaultLength,
      autoIncludeMaterials:
        typeof parsed.autoIncludeMaterials === "boolean"
          ? parsed.autoIncludeMaterials
          : fallback.autoIncludeMaterials,
      selectionQuickActions:
        Array.isArray(parsed.selectionQuickActions) && parsed.selectionQuickActions.length === 4
          ? parsed.selectionQuickActions
          : fallback.selectionQuickActions
    };
  } catch {
    return fallback;
  }
}

function savePersistedGlobalPrefs(prefs: PersistedGlobalPrefs): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  try {
    window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota failures
  }
}

export interface ActiveEditorActionHandlers {
  jumpToNextExpansion: () => void;
  copyPureManuscript: () => Promise<void>;
}

let activeEditorHandlers: ActiveEditorActionHandlers | null = null;

export function registerActiveEditorHandlers(handlers: ActiveEditorActionHandlers | null): void {
  activeEditorHandlers = handlers;
}

export function getActiveEditorHandlers(): ActiveEditorActionHandlers | null {
  return activeEditorHandlers;
}

export interface EditorPrefsState extends PersistedGlobalPrefs {
  firstLineIndent: boolean;
  entityHighlightEnabled: boolean;
  typewriterMode: boolean;
  dailyWordGoal: number;
  lastLostDraft: string | null;
  bookIndexById: Record<string, BookIndexData>;
  writingStatsById: Record<string, BookWritingStats>;
  bookPrefsById: Record<string, BookPreferences>;

  loadBookContextData(bookId: string, bookRoot?: string): Promise<void>;
  refreshBookIndex(bookId: string, bookRoot?: string): Promise<void>;
  refreshWritingStats(bookId: string, bookRoot?: string): Promise<void>;
  toggleLivePreview(): void;
  setEditorComfort(preset: EditorComfortPreset): void;
  setEditorWidthPreset(preset: EditorWidthPreset): void;
  setEditorFontPreset(preset: EditorFontPreset): void;
  setCustomEditorFont(font: string): void;
  toggleFirstLineIndent(bookId?: string | null, bookRoot?: string): Promise<void>;
  toggleEntityHighlight(bookId?: string | null, bookRoot?: string): Promise<void>;
  toggleTypewriterMode(bookId?: string | null, bookRoot?: string): Promise<void>;
  setExpansionSyntax(syntax: ExpansionTriggerSyntax, prefix?: string): void;
  setExpansionQuickMode(enabled: boolean): void;
  setExpansionDefaultLength(length: ExpansionTargetLength): void;
  setAutoIncludeMaterials(enabled: boolean): void;
  setDailyWordGoal(goal: number, bookId?: string | null, bookRoot?: string): Promise<void>;
  setLastLostDraft(draft: string | null): void;
  updateSelectionQuickAction(id: string, patch: Partial<SelectionQuickAction>): void;
  syncFromAppSettings(expansionPrefs?: import("../../shared/types").ExpansionGlobalPreferences): void;
  clearBookCaches(): void;
}

const initialGlobal = loadPersistedGlobalPrefs();
applyEditorComfortCssVars(initialGlobal.editorComfort);
applyEditorWidthCssVars(initialGlobal.editorWidthPreset);
applyEditorFontCssVar(initialGlobal.editorFontPreset, initialGlobal.customEditorFont);

function getApi(): NovelBridgeApi | undefined {
  if (typeof window !== "undefined") {
    return (window as unknown as { novelApi?: NovelBridgeApi }).novelApi;
  }
  return (globalThis as unknown as { novelApi?: NovelBridgeApi }).novelApi;
}

function persistFromState(s: EditorPrefsState): void {
  savePersistedGlobalPrefs({
    livePreview: s.livePreview,
    editorComfort: s.editorComfort,
    editorWidthPreset: s.editorWidthPreset,
    editorFontPreset: s.editorFontPreset,
    customEditorFont: s.customEditorFont,
    expansionSyntax: s.expansionSyntax,
    expansionPrefix: s.expansionPrefix,
    expansionQuickMode: s.expansionQuickMode,
    expansionDefaultLength: s.expansionDefaultLength,
    autoIncludeMaterials: s.autoIncludeMaterials,
    selectionQuickActions: s.selectionQuickActions
  });
  const api = getApi();
  if (api?.settings?.updateApp) {
    void api.settings.updateApp({
      expansionPrefs: {
        syntax: s.expansionSyntax,
        prefix: s.expansionPrefix,
        quickMode: s.expansionQuickMode,
        defaultLength: s.expansionDefaultLength,
        autoIncludeMaterials: s.autoIncludeMaterials,
        selectionQuickActions: s.selectionQuickActions
      }
    });
  }
}

async function persistBookPrefs(
  bookId: string | null | undefined,
  bookRoot: string | undefined,
  nextPrefs: BookPreferences
): Promise<void> {
  const api = getApi();
  if (!api || !bookId) return;
  await api.book.savePrefs({ bookId, bookRoot, prefs: nextPrefs });
}

export const useEditorPrefsStore = create<EditorPrefsState>((set, get) => ({
  ...initialGlobal,
  firstLineIndent: true,
  entityHighlightEnabled: true,
  typewriterMode: false,
  dailyWordGoal: 4000,
  lastLostDraft: null,
  bookIndexById: {},
  writingStatsById: {},
  bookPrefsById: {},

  loadBookContextData: async (bookId, bookRoot) => {
    const api = getApi();
    if (!api || !bookId) return;

    const [prefsRes, indexRes, statsRes] = await Promise.all([
      api.book.getPrefs({ bookId, bookRoot }),
      api.book.getIndex({ bookId, bookRoot }),
      api.book.getWritingStats({ bookId, bookRoot })
    ]);

    set((state) => {
      const next: Partial<EditorPrefsState> = {};
      if (prefsRes.ok) {
        next.firstLineIndent = prefsRes.data.firstLineIndent;
        next.entityHighlightEnabled = prefsRes.data.entityHighlightEnabled;
        next.typewriterMode = prefsRes.data.typewriterMode;
        next.dailyWordGoal = prefsRes.data.dailyWordGoal;
        next.bookPrefsById = { ...state.bookPrefsById, [bookId]: prefsRes.data };
      }
      if (indexRes.ok) {
        next.bookIndexById = { ...state.bookIndexById, [bookId]: indexRes.data };
      }
      if (statsRes.ok) {
        next.writingStatsById = { ...state.writingStatsById, [bookId]: statsRes.data };
      }
      return next;
    });
  },

  refreshBookIndex: async (bookId, bookRoot) => {
    const api = getApi();
    if (!api || !bookId) return;
    const res = await api.book.getIndex({ bookId, bookRoot });
    if (res.ok) {
      set((state) => ({
        bookIndexById: { ...state.bookIndexById, [bookId]: res.data }
      }));
    }
  },

  refreshWritingStats: async (bookId, bookRoot) => {
    const api = getApi();
    if (!api || !bookId) return;
    const res = await api.book.getWritingStats({ bookId, bookRoot });
    if (res.ok) {
      set((state) => ({
        writingStatsById: { ...state.writingStatsById, [bookId]: res.data }
      }));
    }
  },

  toggleLivePreview: () => {
    set((s) => {
      const next = { ...s, livePreview: !s.livePreview };
      persistFromState(next);
      return { livePreview: next.livePreview };
    });
  },

  setEditorComfort: (editorComfort) => {
    applyEditorComfortCssVars(editorComfort);
    set((s) => {
      const next = { ...s, editorComfort };
      persistFromState(next);
      return { editorComfort };
    });
  },

  setEditorWidthPreset: (editorWidthPreset) => {
    applyEditorWidthCssVars(editorWidthPreset);
    set((s) => {
      const next = { ...s, editorWidthPreset };
      persistFromState(next);
      return { editorWidthPreset };
    });
  },

  setEditorFontPreset: (editorFontPreset) => {
    const customFont = get().customEditorFont;
    applyEditorFontCssVar(editorFontPreset, customFont);
    set((s) => {
      const next = { ...s, editorFontPreset };
      persistFromState(next);
      return { editorFontPreset };
    });
  },

  setCustomEditorFont: (customEditorFont) => {
    const preset = get().editorFontPreset;
    applyEditorFontCssVar(preset, customEditorFont);
    set((s) => {
      const next = { ...s, customEditorFont };
      persistFromState(next);
      return { customEditorFont };
    });
  },

  toggleFirstLineIndent: async (bookId, bookRoot) => {
    const cur = get();
    const nextVal = !cur.firstLineIndent;
    const existing = (bookId && cur.bookPrefsById[bookId]) || {
      version: 1 as const,
      dailyWordGoal: cur.dailyWordGoal,
      firstLineIndent: cur.firstLineIndent,
      entityHighlightEnabled: cur.entityHighlightEnabled,
      typewriterMode: cur.typewriterMode
    };
    const updated: BookPreferences = { ...existing, firstLineIndent: nextVal };
    set((s) => ({
      firstLineIndent: nextVal,
      ...(bookId ? { bookPrefsById: { ...s.bookPrefsById, [bookId]: updated } } : {})
    }));
    await persistBookPrefs(bookId, bookRoot, updated);
  },

  toggleEntityHighlight: async (bookId, bookRoot) => {
    const cur = get();
    const nextVal = !cur.entityHighlightEnabled;
    const existing = (bookId && cur.bookPrefsById[bookId]) || {
      version: 1 as const,
      dailyWordGoal: cur.dailyWordGoal,
      firstLineIndent: cur.firstLineIndent,
      entityHighlightEnabled: cur.entityHighlightEnabled,
      typewriterMode: cur.typewriterMode
    };
    const updated: BookPreferences = { ...existing, entityHighlightEnabled: nextVal };
    set((s) => ({
      entityHighlightEnabled: nextVal,
      ...(bookId ? { bookPrefsById: { ...s.bookPrefsById, [bookId]: updated } } : {})
    }));
    await persistBookPrefs(bookId, bookRoot, updated);
  },

  toggleTypewriterMode: async (bookId, bookRoot) => {
    const cur = get();
    const nextVal = !cur.typewriterMode;
    const existing = (bookId && cur.bookPrefsById[bookId]) || {
      version: 1 as const,
      dailyWordGoal: cur.dailyWordGoal,
      firstLineIndent: cur.firstLineIndent,
      entityHighlightEnabled: cur.entityHighlightEnabled,
      typewriterMode: cur.typewriterMode
    };
    const updated: BookPreferences = { ...existing, typewriterMode: nextVal };
    set((s) => ({
      typewriterMode: nextVal,
      ...(bookId ? { bookPrefsById: { ...s.bookPrefsById, [bookId]: updated } } : {})
    }));
    await persistBookPrefs(bookId, bookRoot, updated);
  },

  setExpansionSyntax: (syntax, prefix) => {
    set((s) => {
      const next = {
        ...s,
        expansionSyntax: syntax,
        expansionPrefix: prefix !== undefined ? prefix.trim() || "AI" : s.expansionPrefix
      };
      persistFromState(next);
      return {
        expansionSyntax: next.expansionSyntax,
        expansionPrefix: next.expansionPrefix
      };
    });
  },

  setExpansionQuickMode: (enabled) => {
    set((s) => {
      const next = { ...s, expansionQuickMode: enabled };
      persistFromState(next);
      return { expansionQuickMode: enabled };
    });
  },

  setExpansionDefaultLength: (length) => {
    set((s) => {
      const next = { ...s, expansionDefaultLength: length };
      persistFromState(next);
      return { expansionDefaultLength: length };
    });
  },

  setAutoIncludeMaterials: (enabled) => {
    set((s) => {
      const next = { ...s, autoIncludeMaterials: enabled };
      persistFromState(next);
      return { autoIncludeMaterials: enabled };
    });
  },

  setDailyWordGoal: async (goal, bookId, bookRoot) => {
    const safeGoal = Math.max(100, Math.min(200_000, Math.round(goal)));
    const cur = get();
    const existing = (bookId && cur.bookPrefsById[bookId]) || {
      version: 1 as const,
      dailyWordGoal: cur.dailyWordGoal,
      firstLineIndent: cur.firstLineIndent,
      entityHighlightEnabled: cur.entityHighlightEnabled,
      typewriterMode: cur.typewriterMode
    };
    const updated: BookPreferences = { ...existing, dailyWordGoal: safeGoal };
    set((s) => ({
      dailyWordGoal: safeGoal,
      ...(bookId ? { bookPrefsById: { ...s.bookPrefsById, [bookId]: updated } } : {})
    }));
    await persistBookPrefs(bookId, bookRoot, updated);
    if (bookId) {
      await get().refreshWritingStats(bookId, bookRoot);
    }
  },

  setLastLostDraft: (draft) => set({ lastLostDraft: draft }),

  updateSelectionQuickAction: (id, patch) => {
    set((s) => {
      const updated = s.selectionQuickActions.map((a) => (a.id === id ? { ...a, ...patch } : a));
      const next = { ...s, selectionQuickActions: updated };
      persistFromState(next);
      return { selectionQuickActions: updated };
    });
  },

  syncFromAppSettings: (ep) => {
    if (!ep) return;
    set((s) => {
      const next: EditorPrefsState = {
        ...s,
        expansionSyntax: ep.syntax,
        expansionPrefix: ep.prefix,
        expansionQuickMode: ep.quickMode,
        expansionDefaultLength: ep.defaultLength,
        autoIncludeMaterials: ep.autoIncludeMaterials,
        selectionQuickActions:
          ep.selectionQuickActions && ep.selectionQuickActions.length === 4
            ? ep.selectionQuickActions
            : s.selectionQuickActions
      };
      savePersistedGlobalPrefs({
        livePreview: next.livePreview,
        editorComfort: next.editorComfort,
        editorWidthPreset: next.editorWidthPreset,
        editorFontPreset: next.editorFontPreset,
        customEditorFont: next.customEditorFont,
        expansionSyntax: next.expansionSyntax,
        expansionPrefix: next.expansionPrefix,
        expansionQuickMode: next.expansionQuickMode,
        expansionDefaultLength: next.expansionDefaultLength,
        autoIncludeMaterials: next.autoIncludeMaterials,
        selectionQuickActions: next.selectionQuickActions
      });
      return {
        expansionSyntax: next.expansionSyntax,
        expansionPrefix: next.expansionPrefix,
        expansionQuickMode: next.expansionQuickMode,
        expansionDefaultLength: next.expansionDefaultLength,
        autoIncludeMaterials: next.autoIncludeMaterials,
        selectionQuickActions: next.selectionQuickActions
      };
    });
  },

  clearBookCaches: () =>
    set({
      bookIndexById: {},
      writingStatsById: {},
      bookPrefsById: {}
    })
}));

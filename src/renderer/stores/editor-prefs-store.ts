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
  applyEditorTypographyCssVars,
  applyEditorWidthCssVars,
  clampEditorFontSize,
  clampEditorLineHeight,
  clampEditorLineWidthPx,
  COMFORT_TO_METRICS,
  DEFAULT_EDITOR_FONT_SIZE,
  DEFAULT_EDITOR_LINE_HEIGHT,
  DEFAULT_EDITOR_LINE_WIDTH_PX,
  DEFAULT_SELECTION_QUICK_ACTIONS,
  EDITOR_COMFORT_PRESETS,
  EDITOR_FONT_PRESETS,
  EDITOR_WIDTH_PRESETS,
  WIDTH_PRESET_TO_PX,
  type EditorComfortPreset,
  type EditorFontPreset,
  type EditorGridLinesMode,
  type EditorWidthPreset
} from "./editor-comfort-presets";

export {
  applyEditorComfortCssVars,
  applyEditorFontCssVar,
  applyEditorTypographyCssVars,
  applyEditorWidthCssVars,
  DEFAULT_SELECTION_QUICK_ACTIONS,
  EDITOR_COMFORT_PRESETS,
  EDITOR_FONT_PRESETS,
  EDITOR_WIDTH_PRESETS,
  type EditorComfortPreset,
  type EditorFontPreset,
  type EditorGridLinesMode,
  type EditorWidthPreset
};

const PREFS_STORAGE_KEY = "novel-studio:editor-prefs:v1";
const CURRENT_PREFS_SCHEMA_VERSION = 2;

/**
 * Computes a canonical cache key for per-book editor metadata (`bookIndexById`,
 * `writingStatsById`, `bookPrefsById`). Prefers the normalized `bookRoot` so two
 * single-book workspaces (both having `bookId === "."`) never collide.
 */
export function normalizeBookCacheKey(
  bookId: string | null | undefined,
  bookRoot?: string | null
): string {
  const trimmedRoot = bookRoot?.trim();
  if (trimmedRoot) {
    const unified = trimmedRoot.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
    return /^[a-z]:/i.test(unified) ? unified.toLowerCase() : unified;
  }
  return bookId?.trim() || "";
}

function isValidSelectionQuickAction(item: unknown): item is SelectionQuickAction {
  if (!item || typeof item !== "object") return false;
  const rec = item as Record<string, unknown>;
  return (
    typeof rec.id === "string" &&
    rec.id.trim().length > 0 &&
    typeof rec.label === "string" &&
    rec.label.trim().length > 0 &&
    typeof rec.prompt === "string" &&
    rec.prompt.trim().length > 0
  );
}

function sanitizeSelectionQuickActions(raw: unknown): SelectionQuickAction[] | null {
  if (!Array.isArray(raw) || raw.length !== 4) return null;
  if (!raw.every(isValidSelectionQuickAction)) return null;
  return raw.map((item) => ({
    id: item.id.trim(),
    label: item.label.trim(),
    prompt: item.prompt.trim()
  }));
}

let bookContextLoadSeq = 0;
const indexLoadSeqByKey = new Map<string, number>();
const statsLoadSeqByKey = new Map<string, number>();

interface PersistedGlobalPrefs {
  prefsSchemaVersion?: number;
  livePreview: boolean;
  editorComfort: EditorComfortPreset;
  editorWidthPreset: EditorWidthPreset;
  editorFontPreset: EditorFontPreset;
  customEditorFont: string;
  editorFontSize: number;
  editorLineHeight: number;
  editorLineWidthPx: number;
  editorBoldText: boolean;
  editorParagraphGap: boolean;
  editorGridLines: EditorGridLinesMode;
  expansionSyntax: ExpansionTriggerSyntax;
  expansionPrefix: string;
  expansionQuickMode: boolean;
  expansionDefaultLength: ExpansionTargetLength;
  autoIncludeMaterials: boolean;
  selectionQuickActions: SelectionQuickAction[];
}

function loadPersistedGlobalPrefs(): PersistedGlobalPrefs {
  const fallback: PersistedGlobalPrefs = {
    prefsSchemaVersion: CURRENT_PREFS_SCHEMA_VERSION,
    livePreview: true,
    editorComfort: "standard",
    editorWidthPreset: "wide",
    editorFontPreset: "sans",
    customEditorFont: "",
    editorFontSize: DEFAULT_EDITOR_FONT_SIZE,
    editorLineHeight: DEFAULT_EDITOR_LINE_HEIGHT,
    editorLineWidthPx: DEFAULT_EDITOR_LINE_WIDTH_PX,
    editorBoldText: false,
    editorParagraphGap: true,
    editorGridLines: "none",
    expansionSyntax: "double",
    expansionPrefix: "AI",
    expansionQuickMode: true,
    expansionDefaultLength: "default",
    autoIncludeMaterials: true,
    selectionQuickActions: DEFAULT_SELECTION_QUICK_ACTIONS
  };
  if (typeof window === "undefined") return fallback;
  try {
    const storage = window.localStorage;
    if (!storage) return fallback;
    const raw = storage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PersistedGlobalPrefs>;
    if (!parsed || typeof parsed !== "object") return fallback;
    const rawSchemaVersion =
      typeof parsed.prefsSchemaVersion === "number" && Number.isFinite(parsed.prefsSchemaVersion)
        ? Math.floor(parsed.prefsSchemaVersion)
        : 1;
    const editorComfort: EditorComfortPreset =
      parsed.editorComfort === "compact" ||
      parsed.editorComfort === "standard" ||
      parsed.editorComfort === "relaxed"
        ? parsed.editorComfort
        : fallback.editorComfort;
    const editorWidthPreset: EditorWidthPreset =
      parsed.editorWidthPreset === "standard" ||
      parsed.editorWidthPreset === "wide" ||
      parsed.editorWidthPreset === "full"
        ? parsed.editorWidthPreset
        : fallback.editorWidthPreset;
    const comfortDefaults = COMFORT_TO_METRICS[editorComfort];
    const widthDefaultPx = WIDTH_PRESET_TO_PX[editorWidthPreset];

    // v0.6.0 migration: v0.4.0 persisted "noto-serif" as the implicit default.
    // Migrate legacy schema v1 "noto-serif" once to crisp sans-serif ("sans"),
    // while honoring any explicit choice saved under schema >= 2.
    const rawFontPreset =
      parsed.editorFontPreset === "noto-serif" ||
      parsed.editorFontPreset === "lxgw-wenkai" ||
      parsed.editorFontPreset === "sans" ||
      parsed.editorFontPreset === "custom"
        ? parsed.editorFontPreset
        : fallback.editorFontPreset;
    const editorFontPreset: EditorFontPreset =
      rawSchemaVersion < CURRENT_PREFS_SCHEMA_VERSION && rawFontPreset === "noto-serif"
        ? "sans"
        : rawFontPreset;

    const validatedQuickActions = sanitizeSelectionQuickActions(parsed.selectionQuickActions);

    const migrated: PersistedGlobalPrefs = {
      prefsSchemaVersion: CURRENT_PREFS_SCHEMA_VERSION,
      livePreview: typeof parsed.livePreview === "boolean" ? parsed.livePreview : fallback.livePreview,
      editorComfort,
      editorWidthPreset,
      editorFontPreset,
      customEditorFont:
        typeof parsed.customEditorFont === "string"
          ? parsed.customEditorFont
          : fallback.customEditorFont,
      editorFontSize:
        typeof parsed.editorFontSize === "number"
          ? clampEditorFontSize(parsed.editorFontSize)
          : comfortDefaults.fontSize,
      editorLineHeight:
        typeof parsed.editorLineHeight === "number"
          ? clampEditorLineHeight(parsed.editorLineHeight)
          : comfortDefaults.lineHeight,
      editorLineWidthPx:
        typeof parsed.editorLineWidthPx === "number"
          ? clampEditorLineWidthPx(parsed.editorLineWidthPx)
          : widthDefaultPx,
      editorBoldText:
        typeof parsed.editorBoldText === "boolean" ? parsed.editorBoldText : fallback.editorBoldText,
      editorParagraphGap:
        typeof parsed.editorParagraphGap === "boolean"
          ? parsed.editorParagraphGap
          : fallback.editorParagraphGap,
      editorGridLines:
        parsed.editorGridLines === "solid" ||
        parsed.editorGridLines === "dashed" ||
        parsed.editorGridLines === "none"
          ? parsed.editorGridLines
          : fallback.editorGridLines,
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
      selectionQuickActions: validatedQuickActions ?? fallback.selectionQuickActions
    };
    if (rawSchemaVersion < CURRENT_PREFS_SCHEMA_VERSION) {
      savePersistedGlobalPrefs(migrated);
    }
    return migrated;
  } catch {
    return fallback;
  }
}

function savePersistedGlobalPrefs(prefs: PersistedGlobalPrefs): void {
  if (typeof window === "undefined") return;
  try {
    const storage = window.localStorage;
    if (!storage) return;
    storage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota or security restriction failures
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
  activeBookCacheKey: string | null;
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
  setEditorFontSize(size: number): void;
  setEditorLineHeight(lineHeight: number): void;
  setEditorLineWidthPx(widthPx: number): void;
  setEditorBoldText(bold: boolean): void;
  setEditorParagraphGap(gap: boolean): void;
  setEditorGridLines(mode: EditorGridLinesMode): void;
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
applyEditorTypographyCssVars({
  fontSize: initialGlobal.editorFontSize,
  lineHeight: initialGlobal.editorLineHeight,
  lineWidthPx: initialGlobal.editorLineWidthPx,
  boldText: initialGlobal.editorBoldText,
  paragraphGap: initialGlobal.editorParagraphGap,
  gridLines: initialGlobal.editorGridLines
});

function getApi(): NovelBridgeApi | undefined {
  if (typeof window !== "undefined") {
    return (window as unknown as { novelApi?: NovelBridgeApi }).novelApi;
  }
  return (globalThis as unknown as { novelApi?: NovelBridgeApi }).novelApi;
}

function syncTypographyFromState(s: Pick<
  EditorPrefsState,
  | "editorFontSize"
  | "editorLineHeight"
  | "editorLineWidthPx"
  | "editorBoldText"
  | "editorParagraphGap"
  | "editorGridLines"
>): void {
  applyEditorTypographyCssVars({
    fontSize: s.editorFontSize,
    lineHeight: s.editorLineHeight,
    lineWidthPx: s.editorLineWidthPx,
    boldText: s.editorBoldText,
    paragraphGap: s.editorParagraphGap,
    gridLines: s.editorGridLines
  });
}

function persistFromState(s: EditorPrefsState): void {
  savePersistedGlobalPrefs({
    prefsSchemaVersion: CURRENT_PREFS_SCHEMA_VERSION,
    livePreview: s.livePreview,
    editorComfort: s.editorComfort,
    editorWidthPreset: s.editorWidthPreset,
    editorFontPreset: s.editorFontPreset,
    customEditorFont: s.customEditorFont,
    editorFontSize: s.editorFontSize,
    editorLineHeight: s.editorLineHeight,
    editorLineWidthPx: s.editorLineWidthPx,
    editorBoldText: s.editorBoldText,
    editorParagraphGap: s.editorParagraphGap,
    editorGridLines: s.editorGridLines,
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
  activeBookCacheKey: null,
  bookIndexById: {},
  writingStatsById: {},
  bookPrefsById: {},

  loadBookContextData: async (bookId, bookRoot) => {
    const api = getApi();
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

  refreshBookIndex: async (bookId, bookRoot) => {
    const api = getApi();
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

  refreshWritingStats: async (bookId, bookRoot) => {
    const api = getApi();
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

  toggleLivePreview: () => {
    set((s) => {
      const next = { ...s, livePreview: !s.livePreview };
      persistFromState(next);
      return { livePreview: next.livePreview };
    });
  },

  setEditorComfort: (editorComfort) => {
    applyEditorComfortCssVars(editorComfort);
    const metrics = COMFORT_TO_METRICS[editorComfort] ?? COMFORT_TO_METRICS.standard;
    set((s) => {
      const next = {
        ...s,
        editorComfort,
        editorFontSize: metrics.fontSize,
        editorLineHeight: metrics.lineHeight
      };
      syncTypographyFromState(next);
      persistFromState(next);
      return {
        editorComfort,
        editorFontSize: metrics.fontSize,
        editorLineHeight: metrics.lineHeight
      };
    });
  },

  setEditorWidthPreset: (editorWidthPreset) => {
    applyEditorWidthCssVars(editorWidthPreset);
    const widthPx = WIDTH_PRESET_TO_PX[editorWidthPreset] ?? DEFAULT_EDITOR_LINE_WIDTH_PX;
    set((s) => {
      const next = { ...s, editorWidthPreset, editorLineWidthPx: widthPx };
      syncTypographyFromState(next);
      persistFromState(next);
      return { editorWidthPreset, editorLineWidthPx: widthPx };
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

  setEditorFontSize: (rawSize) => {
    const editorFontSize = clampEditorFontSize(rawSize);
    set((s) => {
      const next = { ...s, editorFontSize };
      syncTypographyFromState(next);
      persistFromState(next);
      return { editorFontSize };
    });
  },

  setEditorLineHeight: (rawLh) => {
    const editorLineHeight = clampEditorLineHeight(rawLh);
    set((s) => {
      const next = { ...s, editorLineHeight };
      syncTypographyFromState(next);
      persistFromState(next);
      return { editorLineHeight };
    });
  },

  setEditorLineWidthPx: (rawPx) => {
    const editorLineWidthPx = clampEditorLineWidthPx(rawPx);
    const editorWidthPreset: EditorWidthPreset =
      editorLineWidthPx === 0 ? "full" : editorLineWidthPx <= 780 ? "standard" : "wide";
    set((s) => {
      const next = { ...s, editorLineWidthPx, editorWidthPreset };
      syncTypographyFromState(next);
      persistFromState(next);
      return { editorLineWidthPx, editorWidthPreset };
    });
  },

  setEditorBoldText: (editorBoldText) => {
    set((s) => {
      const next = { ...s, editorBoldText };
      syncTypographyFromState(next);
      persistFromState(next);
      return { editorBoldText };
    });
  },

  setEditorParagraphGap: (editorParagraphGap) => {
    set((s) => {
      const next = { ...s, editorParagraphGap };
      syncTypographyFromState(next);
      persistFromState(next);
      return { editorParagraphGap };
    });
  },

  setEditorGridLines: (editorGridLines) => {
    set((s) => {
      const next = { ...s, editorGridLines };
      syncTypographyFromState(next);
      persistFromState(next);
      return { editorGridLines };
    });
  },

  toggleFirstLineIndent: async (bookId, bookRoot) => {
    const cur = get();
    const cacheKey = normalizeBookCacheKey(bookId, bookRoot);
    const nextVal = !cur.firstLineIndent;
    const existing = (cacheKey && cur.bookPrefsById[cacheKey]) || {
      version: 1 as const,
      dailyWordGoal: cur.dailyWordGoal,
      firstLineIndent: cur.firstLineIndent,
      entityHighlightEnabled: cur.entityHighlightEnabled,
      typewriterMode: cur.typewriterMode
    };
    const updated: BookPreferences = { ...existing, firstLineIndent: nextVal };
    set((s) => ({
      firstLineIndent: nextVal,
      ...(cacheKey ? { bookPrefsById: { ...s.bookPrefsById, [cacheKey]: updated } } : {})
    }));
    await persistBookPrefs(bookId, bookRoot, updated);
  },

  toggleEntityHighlight: async (bookId, bookRoot) => {
    const cur = get();
    const cacheKey = normalizeBookCacheKey(bookId, bookRoot);
    const nextVal = !cur.entityHighlightEnabled;
    const existing = (cacheKey && cur.bookPrefsById[cacheKey]) || {
      version: 1 as const,
      dailyWordGoal: cur.dailyWordGoal,
      firstLineIndent: cur.firstLineIndent,
      entityHighlightEnabled: cur.entityHighlightEnabled,
      typewriterMode: cur.typewriterMode
    };
    const updated: BookPreferences = { ...existing, entityHighlightEnabled: nextVal };
    set((s) => ({
      entityHighlightEnabled: nextVal,
      ...(cacheKey ? { bookPrefsById: { ...s.bookPrefsById, [cacheKey]: updated } } : {})
    }));
    await persistBookPrefs(bookId, bookRoot, updated);
  },

  toggleTypewriterMode: async (bookId, bookRoot) => {
    const cur = get();
    const cacheKey = normalizeBookCacheKey(bookId, bookRoot);
    const nextVal = !cur.typewriterMode;
    const existing = (cacheKey && cur.bookPrefsById[cacheKey]) || {
      version: 1 as const,
      dailyWordGoal: cur.dailyWordGoal,
      firstLineIndent: cur.firstLineIndent,
      entityHighlightEnabled: cur.entityHighlightEnabled,
      typewriterMode: cur.typewriterMode
    };
    const updated: BookPreferences = { ...existing, typewriterMode: nextVal };
    set((s) => ({
      typewriterMode: nextVal,
      ...(cacheKey ? { bookPrefsById: { ...s.bookPrefsById, [cacheKey]: updated } } : {})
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
    const cacheKey = normalizeBookCacheKey(bookId, bookRoot);
    const existing = (cacheKey && cur.bookPrefsById[cacheKey]) || {
      version: 1 as const,
      dailyWordGoal: cur.dailyWordGoal,
      firstLineIndent: cur.firstLineIndent,
      entityHighlightEnabled: cur.entityHighlightEnabled,
      typewriterMode: cur.typewriterMode
    };
    const updated: BookPreferences = { ...existing, dailyWordGoal: safeGoal };
    set((s) => ({
      dailyWordGoal: safeGoal,
      ...(cacheKey ? { bookPrefsById: { ...s.bookPrefsById, [cacheKey]: updated } } : {})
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
      const sanitizedActions = sanitizeSelectionQuickActions(ep.selectionQuickActions);
      const next: EditorPrefsState = {
        ...s,
        expansionSyntax: ep.syntax,
        expansionPrefix: ep.prefix,
        expansionQuickMode: ep.quickMode,
        expansionDefaultLength: ep.defaultLength,
        autoIncludeMaterials: ep.autoIncludeMaterials,
        selectionQuickActions: sanitizedActions ?? s.selectionQuickActions
      };
      savePersistedGlobalPrefs({
        prefsSchemaVersion: CURRENT_PREFS_SCHEMA_VERSION,
        livePreview: next.livePreview,
        editorComfort: next.editorComfort,
        editorWidthPreset: next.editorWidthPreset,
        editorFontPreset: next.editorFontPreset,
        customEditorFont: next.customEditorFont,
        editorFontSize: next.editorFontSize,
        editorLineHeight: next.editorLineHeight,
        editorLineWidthPx: next.editorLineWidthPx,
        editorBoldText: next.editorBoldText,
        editorParagraphGap: next.editorParagraphGap,
        editorGridLines: next.editorGridLines,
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
}));

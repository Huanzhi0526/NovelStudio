import { create } from "zustand";
import type {
  BookIndexData,
  BookPreferences,
  BookWritingStats,
  ExpansionGlobalPreferences,
  ExpansionTargetLength,
  ExpansionTriggerSyntax,
  SelectionQuickAction
} from "../../shared/types";
import { createEditorBookContextActions } from "./editor-book-context-ops";
import {
  applyEditorComfortCssVars,
  applyEditorFontCssVar,
  applyEditorTypographyCssVars,
  applyEditorWidthCssVars,
  clampEditorFontSize,
  clampEditorLineHeight,
  clampEditorLineWidthPx,
  COMFORT_TO_METRICS,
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
import {
  applyInitialEditorCssVars,
  extractPersistedGlobalPrefs,
  getActiveEditorHandlers,
  hasPendingAppPrefsSync,
  loadPersistedGlobalPrefs,
  normalizeBookCacheKey,
  persistGlobalPrefsAndSyncApp,
  registerActiveEditorHandlers,
  registerAppSettingsSyncListener,
  sanitizeSelectionQuickActions,
  savePersistedGlobalPrefs,
  syncTypographyFromState,
  type ActiveEditorActionHandlers,
  type PersistedGlobalPrefs
} from "./editor-prefs-persistence";

export {
  applyEditorComfortCssVars,
  applyEditorFontCssVar,
  applyEditorTypographyCssVars,
  applyEditorWidthCssVars,
  DEFAULT_SELECTION_QUICK_ACTIONS,
  EDITOR_COMFORT_PRESETS,
  EDITOR_FONT_PRESETS,
  EDITOR_WIDTH_PRESETS,
  getActiveEditorHandlers,
  normalizeBookCacheKey,
  registerActiveEditorHandlers,
  registerAppSettingsSyncListener,
  type ActiveEditorActionHandlers,
  type EditorComfortPreset,
  type EditorFontPreset,
  type EditorGridLinesMode,
  type EditorWidthPreset
};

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
  setExpansionStylePrompt(stylePrompt: string): void;
  setDailyWordGoal(goal: number, bookId?: string | null, bookRoot?: string): Promise<void>;
  setLastLostDraft(draft: string | null): void;
  updateSelectionQuickAction(id: string, patch: Partial<SelectionQuickAction>): void;
  syncFromAppSettings(expansionPrefs?: ExpansionGlobalPreferences): void;
  clearBookCaches(): void;
}

const initialGlobal = loadPersistedGlobalPrefs();
applyInitialEditorCssVars(initialGlobal);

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

  ...createEditorBookContextActions(set, get),

  toggleLivePreview: () => {
    set((s) => {
      const next = { ...s, livePreview: !s.livePreview };
      persistGlobalPrefsAndSyncApp(next);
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
      persistGlobalPrefsAndSyncApp(next);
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
      persistGlobalPrefsAndSyncApp(next);
      return { editorWidthPreset, editorLineWidthPx: widthPx };
    });
  },

  setEditorFontPreset: (editorFontPreset) => {
    applyEditorFontCssVar(editorFontPreset, get().customEditorFont);
    set((s) => {
      const next = { ...s, editorFontPreset };
      persistGlobalPrefsAndSyncApp(next);
      return { editorFontPreset };
    });
  },

  setCustomEditorFont: (customEditorFont) => {
    applyEditorFontCssVar(get().editorFontPreset, customEditorFont);
    set((s) => {
      const next = { ...s, customEditorFont };
      persistGlobalPrefsAndSyncApp(next, { immediate: false });
      return { customEditorFont };
    });
  },

  setEditorFontSize: (rawSize) => {
    const editorFontSize = clampEditorFontSize(rawSize);
    set((s) => {
      const next = { ...s, editorFontSize };
      syncTypographyFromState(next);
      persistGlobalPrefsAndSyncApp(next);
      return { editorFontSize };
    });
  },

  setEditorLineHeight: (rawLh) => {
    const editorLineHeight = clampEditorLineHeight(rawLh);
    set((s) => {
      const next = { ...s, editorLineHeight };
      syncTypographyFromState(next);
      persistGlobalPrefsAndSyncApp(next);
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
      persistGlobalPrefsAndSyncApp(next);
      return { editorLineWidthPx, editorWidthPreset };
    });
  },

  setEditorBoldText: (editorBoldText) => {
    set((s) => {
      const next = { ...s, editorBoldText };
      syncTypographyFromState(next);
      persistGlobalPrefsAndSyncApp(next);
      return { editorBoldText };
    });
  },

  setEditorParagraphGap: (editorParagraphGap) => {
    set((s) => {
      const next = { ...s, editorParagraphGap };
      syncTypographyFromState(next);
      persistGlobalPrefsAndSyncApp(next);
      return { editorParagraphGap };
    });
  },

  setEditorGridLines: (editorGridLines) => {
    set((s) => {
      const next = { ...s, editorGridLines };
      syncTypographyFromState(next);
      persistGlobalPrefsAndSyncApp(next);
      return { editorGridLines };
    });
  },

  setExpansionSyntax: (syntax, prefix) => {
    set((s) => {
      const next = {
        ...s,
        expansionSyntax: syntax,
        expansionPrefix: prefix !== undefined ? prefix.trim() || "AI" : s.expansionPrefix
      };
      persistGlobalPrefsAndSyncApp(next);
      return {
        expansionSyntax: next.expansionSyntax,
        expansionPrefix: next.expansionPrefix
      };
    });
  },

  setExpansionQuickMode: (enabled) => {
    set((s) => {
      const next = { ...s, expansionQuickMode: enabled };
      persistGlobalPrefsAndSyncApp(next);
      return { expansionQuickMode: enabled };
    });
  },

  setExpansionDefaultLength: (length) => {
    set((s) => {
      const next = { ...s, expansionDefaultLength: length };
      persistGlobalPrefsAndSyncApp(next);
      return { expansionDefaultLength: length };
    });
  },

  setAutoIncludeMaterials: (enabled) => {
    set((s) => {
      const next = { ...s, autoIncludeMaterials: enabled };
      persistGlobalPrefsAndSyncApp(next);
      return { autoIncludeMaterials: enabled };
    });
  },

  setExpansionStylePrompt: (rawStylePrompt) => {
    const expansionStylePrompt = rawStylePrompt.slice(0, 300);
    set((s) => {
      const next = { ...s, expansionStylePrompt };
      persistGlobalPrefsAndSyncApp(next, { immediate: false });
      return { expansionStylePrompt };
    });
  },

  setLastLostDraft: (draft) => set({ lastLostDraft: draft }),

  updateSelectionQuickAction: (id, patch) => {
    set((s) => {
      const updated = s.selectionQuickActions.map((a) => (a.id === id ? { ...a, ...patch } : a));
      const next = { ...s, selectionQuickActions: updated };
      persistGlobalPrefsAndSyncApp(next, { immediate: false });
      return { selectionQuickActions: updated };
    });
  },

  syncFromAppSettings: (ep) => {
    if (!ep || hasPendingAppPrefsSync()) return;
    set((s) => {
      const sanitizedActions = sanitizeSelectionQuickActions(ep.selectionQuickActions);
      const remoteStyle = (ep.stylePrompt ?? "").trim().slice(0, 300);
      const nextStyle =
        remoteStyle !== s.expansionStylePrompt.trim() ? remoteStyle : s.expansionStylePrompt;
      const next: EditorPrefsState = {
        ...s,
        expansionSyntax: ep.syntax,
        expansionPrefix: ep.prefix,
        expansionQuickMode: ep.quickMode,
        expansionDefaultLength: ep.defaultLength,
        autoIncludeMaterials: ep.autoIncludeMaterials,
        expansionStylePrompt: nextStyle,
        selectionQuickActions: sanitizedActions ?? s.selectionQuickActions
      };
      savePersistedGlobalPrefs(extractPersistedGlobalPrefs(next));
      return {
        expansionSyntax: next.expansionSyntax,
        expansionPrefix: next.expansionPrefix,
        expansionQuickMode: next.expansionQuickMode,
        expansionDefaultLength: next.expansionDefaultLength,
        autoIncludeMaterials: next.autoIncludeMaterials,
        expansionStylePrompt: next.expansionStylePrompt,
        selectionQuickActions: next.selectionQuickActions
      };
    });
  }
}));

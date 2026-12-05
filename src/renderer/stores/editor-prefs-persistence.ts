import type { NovelBridgeApi } from "../../preload/index";
import type {
  AppSettings,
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
  WIDTH_PRESET_TO_PX,
  type EditorComfortPreset,
  type EditorFontPreset,
  type EditorGridLinesMode,
  type EditorWidthPreset
} from "./editor-comfort-presets";

export const PREFS_STORAGE_KEY = "novel-studio:editor-prefs:v1";
export const CURRENT_PREFS_SCHEMA_VERSION = 2;

export interface PersistedGlobalPrefs {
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
  expansionStylePrompt: string;
  selectionQuickActions: SelectionQuickAction[];
}

export interface ActiveEditorActionHandlers {
  jumpToNextExpansion: () => void;
  copyPureManuscript: () => Promise<void>;
}

let activeEditorHandlers: ActiveEditorActionHandlers | null = null;
let activeEditorOwnerToken: symbol | null = null;
let appSettingsSyncListener: ((settings: AppSettings) => void) | null = null;
let appSyncTimer: ReturnType<typeof setTimeout> | null = null;
let appSyncSeq = 0;
let appSyncInFlightSeq = 0;
let pendingAppSyncPrefs: PersistedGlobalPrefs | null = null;

const APP_PREFS_SYNC_DEBOUNCE_MS = 250;

export function hasPendingAppPrefsSync(): boolean {
  return appSyncTimer !== null || appSyncInFlightSeq !== 0;
}

export function getRendererNovelApi(): NovelBridgeApi | undefined {
  if (typeof window !== "undefined") {
    return (window as unknown as { novelApi?: NovelBridgeApi }).novelApi;
  }
  return (globalThis as unknown as { novelApi?: NovelBridgeApi }).novelApi;
}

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

export function sanitizeSelectionQuickActions(raw: unknown): SelectionQuickAction[] | null {
  if (!Array.isArray(raw) || raw.length !== 4) return null;
  if (!raw.every(isValidSelectionQuickAction)) return null;
  return raw.map((item) => ({
    id: item.id.trim(),
    label: item.label.trim(),
    prompt: item.prompt.trim()
  }));
}

export function registerAppSettingsSyncListener(
  listener: ((settings: AppSettings) => void) | null
): void {
  appSettingsSyncListener = listener;
}

export function registerActiveEditorHandlers(
  handlers: ActiveEditorActionHandlers | null,
  ownerToken?: symbol
): void {
  if (handlers === null) {
    if (!ownerToken || activeEditorOwnerToken === ownerToken) {
      activeEditorHandlers = null;
      activeEditorOwnerToken = null;
    }
    return;
  }
  activeEditorHandlers = handlers;
  activeEditorOwnerToken = ownerToken ?? null;
}

export function getActiveEditorHandlers(): ActiveEditorActionHandlers | null {
  return activeEditorHandlers;
}

export function savePersistedGlobalPrefs(prefs: PersistedGlobalPrefs): void {
  if (typeof window === "undefined") return;
  try {
    const storage = window.localStorage;
    if (!storage) return;
    storage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota or security restriction failures
  }
}

export function loadPersistedGlobalPrefs(): PersistedGlobalPrefs {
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
    expansionStylePrompt: "",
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
      expansionStylePrompt:
        typeof parsed.expansionStylePrompt === "string"
          ? parsed.expansionStylePrompt.trim().slice(0, 300)
          : fallback.expansionStylePrompt,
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

export function extractPersistedGlobalPrefs(s: PersistedGlobalPrefs): PersistedGlobalPrefs {
  return {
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
    expansionStylePrompt: s.expansionStylePrompt.trim().slice(0, 300),
    selectionQuickActions: s.selectionQuickActions
  };
}

export function syncTypographyFromState(
  s: Pick<
    PersistedGlobalPrefs,
    | "editorFontSize"
    | "editorLineHeight"
    | "editorLineWidthPx"
    | "editorBoldText"
    | "editorParagraphGap"
    | "editorGridLines"
  >
): void {
  applyEditorTypographyCssVars({
    fontSize: s.editorFontSize,
    lineHeight: s.editorLineHeight,
    lineWidthPx: s.editorLineWidthPx,
    boldText: s.editorBoldText,
    paragraphGap: s.editorParagraphGap,
    gridLines: s.editorGridLines
  });
}

export function applyInitialEditorCssVars(initial: PersistedGlobalPrefs): void {
  applyEditorComfortCssVars(initial.editorComfort);
  applyEditorWidthCssVars(initial.editorWidthPreset);
  applyEditorFontCssVar(initial.editorFontPreset, initial.customEditorFont);
  syncTypographyFromState(initial);
}

function dispatchAppPrefsSync(seq: number): void {
  if (seq !== appSyncSeq) return;
  const snapshot = pendingAppSyncPrefs;
  if (!snapshot) return;
  const api = getRendererNovelApi();
  if (!api?.settings?.updateApp) return;
  appSyncInFlightSeq = seq;
  void api.settings
    .updateApp({
      expansionPrefs: {
        syntax: snapshot.expansionSyntax,
        prefix: snapshot.expansionPrefix,
        quickMode: snapshot.expansionQuickMode,
        defaultLength: snapshot.expansionDefaultLength,
        autoIncludeMaterials: snapshot.autoIncludeMaterials,
        stylePrompt: snapshot.expansionStylePrompt.trim().slice(0, 300),
        selectionQuickActions: snapshot.selectionQuickActions
      }
    })
    .then((res) => {
      if (seq !== appSyncSeq) return;
      appSyncInFlightSeq = 0;
      if (res.ok) {
        appSettingsSyncListener?.(res.data);
      }
    })
    .catch(() => {
      if (seq === appSyncSeq) {
        appSyncInFlightSeq = 0;
      }
    });
}

export function persistGlobalPrefsAndSyncApp(
  s: PersistedGlobalPrefs,
  options?: { immediate?: boolean }
): void {
  const extracted = extractPersistedGlobalPrefs(s);
  savePersistedGlobalPrefs(extracted);
  pendingAppSyncPrefs = extracted;
  const seq = ++appSyncSeq;
  if (appSyncTimer) {
    clearTimeout(appSyncTimer);
    appSyncTimer = null;
  }
  if (options?.immediate === false) {
    appSyncTimer = setTimeout(() => {
      appSyncTimer = null;
      dispatchAppPrefsSync(seq);
    }, APP_PREFS_SYNC_DEBOUNCE_MS);
    return;
  }
  dispatchAppPrefsSync(seq);
}

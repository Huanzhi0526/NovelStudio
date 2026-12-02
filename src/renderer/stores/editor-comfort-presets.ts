import type { SelectionQuickAction } from "../../shared/types";

export type EditorComfortPreset = "compact" | "standard" | "relaxed";
export type EditorWidthPreset = "standard" | "wide" | "full";
export type EditorFontPreset = "noto-serif" | "lxgw-wenkai" | "sans" | "custom";
export type EditorGridLinesMode = "none" | "solid" | "dashed";

export const DEFAULT_EDITOR_FONT_SIZE = 17;
export const DEFAULT_EDITOR_LINE_HEIGHT = 1.9;
export const DEFAULT_EDITOR_LINE_WIDTH_PX = 900;

export function clampEditorFontSize(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_EDITOR_FONT_SIZE;
  const clamped = Math.max(14, Math.min(26, value));
  return Math.round(clamped * 2) / 2;
}

export function clampEditorLineHeight(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_EDITOR_LINE_HEIGHT;
  const clamped = Math.max(1.5, Math.min(2.4, value));
  return Math.round(clamped * 100) / 100;
}

export function clampEditorLineWidthPx(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_EDITOR_LINE_WIDTH_PX;
  if (value <= 0) return 0;
  return Math.round(Math.max(620, Math.min(1280, value)));
}

export const EDITOR_COMFORT_PRESETS: Record<
  EditorComfortPreset,
  {
    label: string;
    desc: string;
    fontSize: string;
    lineHeight: string;
    measure: string;
    letterSpacing: string;
  }
> = {
  compact: {
    label: "紧凑",
    desc: "15.5px · 1.75 行高 · 40字宽",
    fontSize: "15.5px",
    lineHeight: "1.75",
    measure: "40em",
    letterSpacing: "0.01em"
  },
  standard: {
    label: "标准",
    desc: "17px · 1.9 行高 · 36字宽",
    fontSize: "17px",
    lineHeight: "1.9",
    measure: "36em",
    letterSpacing: "0.02em"
  },
  relaxed: {
    label: "宽松",
    desc: "18.5px · 2.05 行高 · 33字宽",
    fontSize: "18.5px",
    lineHeight: "2.05",
    measure: "33em",
    letterSpacing: "0.03em"
  }
};

export const EDITOR_WIDTH_PRESETS: Record<
  EditorWidthPreset,
  {
    label: string;
    desc: string;
    width: string;
    padX: string;
  }
> = {
  standard: {
    label: "标准",
    desc: "78% · 上限 740px",
    width: "min(78%, 740px)",
    padX: "clamp(20px, 3.6vw, 44px)"
  },
  wide: {
    label: "宽幅（默认）",
    desc: "84% · 上限 920px",
    width: "min(84%, 920px)",
    padX: "clamp(24px, 4.5vw, 56px)"
  },
  full: {
    label: "铺满",
    desc: "100% 全幅舒展",
    width: "100%",
    padX: "clamp(24px, 4.5vw, 56px)"
  }
};

export const COMFORT_TO_METRICS: Record<EditorComfortPreset, { fontSize: number; lineHeight: number }> = {
  compact: { fontSize: 15.5, lineHeight: 1.75 },
  standard: { fontSize: 17, lineHeight: 1.9 },
  relaxed: { fontSize: 18.5, lineHeight: 2.05 }
};

export const WIDTH_PRESET_TO_PX: Record<EditorWidthPreset, number> = {
  standard: 740,
  wide: 900,
  full: 0
};

export const EDITOR_FONT_PRESETS: Record<
  EditorFontPreset,
  {
    label: string;
    desc: string;
    fontFamily: string;
  }
> = {
  sans: {
    label: "思源黑体（默认）",
    desc: "清晰现代开源无衬线黑体",
    fontFamily:
      '"Inter", "Noto Sans SC", "PingFang SC", "Microsoft YaHei UI", system-ui, sans-serif'
  },
  "lxgw-wenkai": {
    label: "霞鹜文楷",
    desc: "温润书卷手写楷韵",
    fontFamily:
      '"LXGW WenKai Lite", "LXGW WenKai", "Kaiti SC", "STKaiti", "Noto Serif SC", serif'
  },
  "noto-serif": {
    label: "思源宋体",
    desc: "典雅出版印刷衬线体",
    fontFamily:
      '"Noto Serif SC", "Noto Serif CJK SC", "Source Han Serif SC", "Songti SC", Georgia, serif'
  },
  custom: {
    label: "自定义字体",
    desc: "填写本机已安装字体名称",
    fontFamily:
      '"Inter", "Noto Sans SC", "PingFang SC", "Microsoft YaHei UI", system-ui, sans-serif'
  }
};

export function resolveEditorFontFamily(preset: EditorFontPreset, customFont: string): string {
  if (preset === "custom") {
    const cleaned = customFont
      .replace(/[;{}<>]/g, "")
      .trim();
    if (cleaned) {
      const hasCommaOrQuote = cleaned.includes(",") || cleaned.includes('"') || cleaned.includes("'");
      const primary = hasCommaOrQuote ? cleaned : `"${cleaned}"`;
      return `${primary}, "Noto Sans SC", "PingFang SC", sans-serif`;
    }
    return EDITOR_FONT_PRESETS["noto-serif"].fontFamily;
  }
  return (EDITOR_FONT_PRESETS[preset] ?? EDITOR_FONT_PRESETS["sans"]).fontFamily;
}

export function applyEditorComfortCssVars(preset: EditorComfortPreset): void {
  if (typeof document === "undefined") return;
  const spec = EDITOR_COMFORT_PRESETS[preset] ?? EDITOR_COMFORT_PRESETS.standard;
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty("--editor-font-size", spec.fontSize);
  rootStyle.setProperty("--editor-line-height", spec.lineHeight);
  rootStyle.setProperty("--editor-measure", spec.measure);
  rootStyle.setProperty("--editor-letter-spacing", spec.letterSpacing);
}

export function applyEditorWidthCssVars(preset: EditorWidthPreset): void {
  if (typeof document === "undefined") return;
  const spec = EDITOR_WIDTH_PRESETS[preset] ?? EDITOR_WIDTH_PRESETS.wide;
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty("--editor-page-width", spec.width);
  rootStyle.setProperty("--editor-page-pad-x", spec.padX);
}

export function applyEditorFontCssVar(preset: EditorFontPreset, customFont: string): void {
  if (typeof document === "undefined") return;
  document.documentElement.style.setProperty(
    "--font-editor",
    resolveEditorFontFamily(preset, customFont)
  );
}

export function applyEditorTypographyCssVars(params: {
  fontSize: number;
  lineHeight: number;
  lineWidthPx: number;
  boldText: boolean;
  paragraphGap: boolean;
  gridLines: EditorGridLinesMode;
}): void {
  if (typeof document === "undefined") return;
  const size = clampEditorFontSize(params.fontSize);
  const lh = clampEditorLineHeight(params.lineHeight);
  const widthPx = clampEditorLineWidthPx(params.lineWidthPx);
  // Round stride to exact whole CSS pixels so background ruled tiles never drift over long chapters
  const stridePx = Math.max(20, Math.round(size * lh));
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty("--editor-font-size", `${size}px`);
  rootStyle.setProperty("--editor-line-height", String(lh));
  rootStyle.setProperty("--editor-line-stride", `${stridePx}px`);
  rootStyle.setProperty("--editor-font-weight", params.boldText ? "600" : "400");
  rootStyle.setProperty("--editor-paragraph-gap", params.paragraphGap ? "0.65em" : "0px");
  rootStyle.setProperty(
    "--editor-page-width",
    widthPx === 0 ? "100%" : `min(88%, ${widthPx}px)`
  );
  document.documentElement.dataset.editorGrid = params.gridLines;
  document.documentElement.dataset.editorParaGap = params.paragraphGap ? "1" : "0";
}

export const DEFAULT_SELECTION_QUICK_ACTIONS: SelectionQuickAction[] = [
  {
    id: "polish",
    label: "润色文笔",
    prompt: "请在不改变原剧情事实与人设的前提下，润色所选片段的画面感、节奏与对话张力。"
  },
  {
    id: "continuity",
    label: "排查设定冲突",
    prompt: "请结合本书人物卡、世界观设定与时间线，检查所选片段是否存在吃书、战力或称呼矛盾。"
  },
  {
    id: "tighten",
    label: "压缩提炼",
    prompt: "请评估所选片段是否存在冗余水字或重复描写，给出更紧凑有力的改写建议。"
  },
  {
    id: "continue",
    label: "推演后续",
    prompt: "请基于所选片段与当前卷纲，推演接下来 2~3 个自然衔接的场景推进方向。"
  }
];

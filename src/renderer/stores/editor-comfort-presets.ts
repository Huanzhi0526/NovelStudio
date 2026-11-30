import type { SelectionQuickAction } from "../../shared/types";

export type EditorComfortPreset = "compact" | "standard" | "relaxed";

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

export function applyEditorComfortCssVars(preset: EditorComfortPreset): void {
  if (typeof document === "undefined") return;
  const spec = EDITOR_COMFORT_PRESETS[preset] ?? EDITOR_COMFORT_PRESETS.standard;
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty("--editor-font-size", spec.fontSize);
  rootStyle.setProperty("--editor-line-height", spec.lineHeight);
  rootStyle.setProperty("--editor-measure", spec.measure);
  rootStyle.setProperty("--editor-letter-spacing", spec.letterSpacing);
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

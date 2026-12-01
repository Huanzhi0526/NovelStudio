import type { ThemeMode } from "../../shared/types";

export interface ThemeCardSpec {
  id: ThemeMode;
  label: string;
  shortLabel: string;
}

export const THEME_CATALOG: readonly ThemeCardSpec[] = [
  { id: "cornflower", label: "矢车菊蓝", shortLabel: "矢车菊" },
  { id: "bamboo", label: "竹青护眼", shortLabel: "竹青" },
  { id: "iris", label: "雾霭紫", shortLabel: "雾紫" },
  { id: "light", label: "温润纸墨", shortLabel: "纸墨" },
  { id: "sepia", label: "暖黄羊皮", shortLabel: "羊皮" },
  { id: "dark", label: "暗夜矢车菊", shortLabel: "暗夜" }
];

export function getThemeCardSpec(theme: ThemeMode): ThemeCardSpec {
  return THEME_CATALOG.find((item) => item.id === theme) ?? THEME_CATALOG[0];
}

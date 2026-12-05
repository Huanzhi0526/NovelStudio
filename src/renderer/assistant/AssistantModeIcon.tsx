import {
  BookOpen,
  Compass,
  Feather,
  SlidersHorizontal,
  Sparkle,
  Stethoscope,
  TreeStructure,
  Users
} from "@phosphor-icons/react";
import type { AssistantModeIcon } from "../../shared/types";

export const ASSISTANT_MODE_ICON_OPTIONS: ReadonlyArray<{
  id: AssistantModeIcon;
  label: string;
}> = [
  { id: "sparkle", label: "灵光" },
  { id: "compass", label: "指南针" },
  { id: "tree", label: "结构树" },
  { id: "users", label: "人物" },
  { id: "stethoscope", label: "诊断" },
  { id: "feather", label: "羽毛笔" },
  { id: "book", label: "书卷" },
  { id: "sliders", label: "自定义" }
];

export function AssistantModeIconGlyph({
  icon,
  size = 13,
  weight = "regular"
}: {
  icon?: AssistantModeIcon;
  size?: number;
  weight?: "regular" | "duotone" | "bold";
}) {
  switch (icon) {
    case "compass":
      return <Compass size={size} weight={weight} aria-hidden="true" />;
    case "tree":
      return <TreeStructure size={size} weight={weight} aria-hidden="true" />;
    case "users":
      return <Users size={size} weight={weight} aria-hidden="true" />;
    case "stethoscope":
      return <Stethoscope size={size} weight={weight} aria-hidden="true" />;
    case "feather":
      return <Feather size={size} weight={weight} aria-hidden="true" />;
    case "book":
      return <BookOpen size={size} weight={weight} aria-hidden="true" />;
    case "sliders":
      return <SlidersHorizontal size={size} weight={weight} aria-hidden="true" />;
    case "sparkle":
    default:
      return <Sparkle size={size} weight={weight} aria-hidden="true" />;
  }
}

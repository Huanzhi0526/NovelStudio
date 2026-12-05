export type BuiltinAssistantModeId = "free" | "topic" | "outline" | "character" | "plot";

export type AssistantModeIcon =
  | "sparkle"
  | "compass"
  | "tree"
  | "users"
  | "stethoscope"
  | "feather"
  | "book"
  | "sliders";

export const DEFAULT_ASSISTANT_MODE_ID: BuiltinAssistantModeId = "free";

export const BUILTIN_PRESET_SKILL_IDS = [
  "preset-topic-conception",
  "preset-story-outline",
  "preset-character-design",
  "preset-plot-diagnosis"
] as const;

export type BuiltinPresetSkillId = (typeof BUILTIN_PRESET_SKILL_IDS)[number];

export interface AssistantModeSpec {
  id: string;
  name: string;
  icon: AssistantModeIcon;
  description: string;
  roleDirective: string;
  boundSkillIds: string[];
  starterPrompts: string[];
  builtIn: boolean;
}

export interface AssistantModeSavePayload {
  id?: string;
  name: string;
  icon?: AssistantModeIcon;
  description?: string;
  roleDirective: string;
  boundSkillIds: string[];
  starterPrompts?: string[];
}

export interface AssistantModesOverview {
  modes: AssistantModeSpec[];
}

export type AssistantManuscriptPermissionScope = "session" | "book";

export interface AssistantManuscriptPermissionState {
  enabled: boolean;
  sessionAllowed: boolean;
  bookAllowed: boolean;
}

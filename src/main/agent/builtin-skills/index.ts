import { createHash } from "node:crypto";
import type { BuiltinAssistantModeId, BuiltinPresetSkillId } from "../../../shared/assistant-mode-types";
import { CHARACTER_PRESET_SKILL } from "./character-skill";
import { OUTLINE_PRESET_SKILL } from "./outline-skill";
import { PLOT_PRESET_SKILL } from "./plot-skill";
import { TOPIC_PRESET_SKILL } from "./topic-skill";

export const BUILTIN_SKILL_SEED_VERSION = 2;

export interface BuiltinPresetSkillSeed {
  id: BuiltinPresetSkillId;
  presetModeId: BuiltinAssistantModeId;
  files: Readonly<Record<string, string>>;
  contentHash: string;
}

export function computeSkillFilesHash(files: Readonly<Record<string, string>>): string {
  const hash = createHash("sha256");
  const sortedPaths = Object.keys(files).sort((a, b) => a.localeCompare(b, "en"));
  for (const relPath of sortedPaths) {
    const normalizedRel = relPath.replace(/\\/g, "/");
    const normalizedContent = (files[relPath] ?? "").replace(/\r\n?/g, "\n");
    hash.update(normalizedRel);
    hash.update("\0");
    hash.update(normalizedContent);
    hash.update("\0");
  }
  return hash.digest("hex");
}

function withContentHash(raw: {
  id: BuiltinPresetSkillId;
  presetModeId: BuiltinAssistantModeId;
  files: Readonly<Record<string, string>>;
}): BuiltinPresetSkillSeed {
  return {
    id: raw.id,
    presetModeId: raw.presetModeId,
    files: raw.files,
    contentHash: computeSkillFilesHash(raw.files)
  };
}

export const BUILTIN_PRESET_SKILLS: readonly BuiltinPresetSkillSeed[] = [
  withContentHash(TOPIC_PRESET_SKILL),
  withContentHash(OUTLINE_PRESET_SKILL),
  withContentHash(CHARACTER_PRESET_SKILL),
  withContentHash(PLOT_PRESET_SKILL)
];

export const BUILTIN_PRESET_SKILL_BY_ID: ReadonlyMap<string, BuiltinPresetSkillSeed> = new Map(
  BUILTIN_PRESET_SKILLS.map((item) => [item.id, item])
);

export function getBuiltinPresetSkill(skillId: string): BuiltinPresetSkillSeed | undefined {
  return BUILTIN_PRESET_SKILL_BY_ID.get(skillId);
}

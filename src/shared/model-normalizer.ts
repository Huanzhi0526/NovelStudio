import type {
  CliModelOption,
  NormalizedModelOption,
  ReasoningEffortLevel
} from "./agent-types";
import { CLI_DEFAULT_MODEL_ID } from "./safety-tier";

export const REASONING_EFFORT_ORDER: readonly ReasoningEffortLevel[] = [
  "off",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra"
];

export const DEFAULT_API_REASONING_EFFORTS: readonly ReasoningEffortLevel[] = [
  "off",
  "low",
  "medium",
  "high",
  "xhigh"
];

export const REASONING_EFFORT_LABELS: Record<ReasoningEffortLevel, string> = {
  default: "默认",
  off: "关闭",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最高",
  ultra: "超深"
};

const EFFORT_ID_SUFFIX_RE = /^(.+?)[-_](xhigh|high|medium|low|off|max|ultra)$/i;
const EFFORT_NAME_SUFFIX_RE = /^(.+?)\s*[（(](xhigh|high|medium|low|off|max|ultra)[)）]$/i;

export function isReasoningEffortLevel(value: unknown): value is ReasoningEffortLevel {
  return (
    value === "default" ||
    value === "off" ||
    value === "low" ||
    value === "medium" ||
    value === "high" ||
    value === "xhigh" ||
    value === "max" ||
    value === "ultra"
  );
}

export function normalizeEffortToken(token: string): ReasoningEffortLevel | null {
  switch (token.trim().toLowerCase()) {
    case "off":
    case "none":
    case "disabled":
      return "off";
    case "low":
    case "minimal":
      return "low";
    case "medium":
    case "med":
    case "normal":
      return "medium";
    case "high":
      return "high";
    case "xhigh":
    case "extra-high":
    case "extra_high":
      return "xhigh";
    case "max":
    case "maximum":
      return "max";
    case "ultra":
      return "ultra";
    default:
      return null;
  }
}

function sortEfforts(efforts: Iterable<ReasoningEffortLevel>): ReasoningEffortLevel[] {
  const set = new Set(efforts);
  return REASONING_EFFORT_ORDER.filter((lvl) => set.has(lvl));
}

export function inferSupportedEfforts(
  cliId: string,
  modelId: string
): ReasoningEffortLevel[] {
  const cleanCli = cliId.trim().toLowerCase();
  const cleanModel = modelId.trim().toLowerCase();
  if (!cleanModel || cleanModel === CLI_DEFAULT_MODEL_ID) {
    return cleanCli === "codex" ? ["low", "medium", "high"] : [];
  }

  if (cleanCli === "codex") {
    return ["low", "medium", "high"];
  }

  if (
    cleanCli === "claude" ||
    /claude-(?:3[.-]7|4|sonnet-4|opus-4|haiku-4)/.test(cleanModel)
  ) {
    return ["low", "medium", "high"];
  }

  if (/(?:^|[-_/])o[134](?:[-_]|$)|gpt-5/.test(cleanModel)) {
    return ["low", "medium", "high"];
  }

  if (/deepseek-reasoner|deepseek-r1|(?:^|[-_/])r1(?:[-_:]|$)|\bqwq\b|thinking/.test(cleanModel)) {
    return ["off", "low", "medium", "high"];
  }

  if (/gemini-(?:2\.5|3|4)/.test(cleanModel)) {
    return ["off", "low", "medium", "high"];
  }

  return [];
}

/**
 * Returns selectable thinking effort levels for any API-imported model (`builtin-pi`),
 * ensuring arbitrary model IDs (e.g. `deepseek-flash`, `qwen3-*`, gateway models) always expose effort choices.
 */
export function inferSupportedEffortsForApi(modelId: string): ReasoningEffortLevel[] {
  const cleanModel = modelId.trim().toLowerCase();
  if (/claude|(?:^|[-_/])o[134](?:[-_]|$)|gpt-5/.test(cleanModel)) {
    return [...DEFAULT_API_REASONING_EFFORTS, "max"];
  }
  return [...DEFAULT_API_REASONING_EFFORTS];
}

interface ParsedVariant {
  baseId: string;
  baseName: string;
  effort: ReasoningEffortLevel | null;
  raw: CliModelOption;
}

function parseRawModelVariant(raw: CliModelOption): ParsedVariant {
  const rawId = raw.id.trim();
  const rawName = (raw.name || raw.id).trim();

  const idMatch = EFFORT_ID_SUFFIX_RE.exec(rawId);
  const nameMatch = EFFORT_NAME_SUFFIX_RE.exec(rawName);

  const idEffort = idMatch ? normalizeEffortToken(idMatch[2]) : null;
  const nameEffort = nameMatch ? normalizeEffortToken(nameMatch[2]) : null;
  const effort = idEffort ?? nameEffort;

  const baseId = idMatch && idEffort ? idMatch[1].trim() : rawId;
  const baseName = nameMatch && nameEffort ? nameMatch[1].trim() : rawName;

  return {
    baseId: baseId || rawId,
    baseName: baseName || baseId || rawId,
    effort,
    raw
  };
}

export function normalizeCliModels(
  cliId: string,
  rawModels: readonly CliModelOption[]
): NormalizedModelOption[] {
  interface Bucket {
    id: string;
    name: string;
    description?: string;
    hasUnsuffixedBase: boolean;
    hasExplicitSupportedEfforts: boolean;
    explicitEfforts: Set<ReasoningEffortLevel>;
    defaultEffort?: ReasoningEffortLevel;
    isDefault?: boolean;
    variantIdByEffort: Partial<Record<ReasoningEffortLevel, string>>;
    effortsFromVariants: Set<ReasoningEffortLevel>;
  }

  const buckets = new Map<string, Bucket>();

  for (const raw of rawModels) {
    if (!raw?.id?.trim()) continue;
    const parsed = parseRawModelVariant(raw);
    const key = parsed.baseId.toLowerCase();
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        id: parsed.baseId,
        name: parsed.baseName,
        ...(raw.description ? { description: raw.description } : {}),
        hasUnsuffixedBase: parsed.effort === null,
        hasExplicitSupportedEfforts: false,
        explicitEfforts: new Set(),
        variantIdByEffort: {},
        effortsFromVariants: new Set()
      };
      buckets.set(key, bucket);
    }

    if (!bucket.description && raw.description) {
      bucket.description = raw.description;
    }

    if (Array.isArray(raw.supportedEfforts)) {
      bucket.hasExplicitSupportedEfforts = true;
      for (const eff of raw.supportedEfforts) {
        if (isReasoningEffortLevel(eff) && eff !== "default") {
          bucket.explicitEfforts.add(eff);
        }
      }
    }
    if (raw.defaultEffort && isReasoningEffortLevel(raw.defaultEffort) && !bucket.defaultEffort) {
      bucket.defaultEffort = raw.defaultEffort;
    }
    if (raw.isDefault) {
      bucket.isDefault = true;
    }

    if (parsed.effort === null) {
      bucket.hasUnsuffixedBase = true;
      bucket.id = parsed.baseId;
      bucket.name = parsed.baseName;
    } else {
      bucket.effortsFromVariants.add(parsed.effort);
      if (!bucket.variantIdByEffort[parsed.effort]) {
        bucket.variantIdByEffort[parsed.effort] = raw.id.trim();
      }
    }
  }

  const out: NormalizedModelOption[] = [];
  for (const bucket of buckets.values()) {
    const hasVariants = bucket.effortsFromVariants.size > 0;
    const supportedEfforts = bucket.hasExplicitSupportedEfforts
      ? sortEfforts(
          hasVariants
            ? [...bucket.explicitEfforts, ...bucket.effortsFromVariants]
            : bucket.explicitEfforts
        )
      : hasVariants
        ? sortEfforts(bucket.effortsFromVariants)
        : inferSupportedEfforts(cliId, bucket.id);

    out.push({
      id: bucket.id,
      name: bucket.name,
      ...(bucket.description ? { description: bucket.description } : {}),
      ...(bucket.hasExplicitSupportedEfforts || supportedEfforts.length > 0
        ? { supportedEfforts }
        : {}),
      ...(bucket.defaultEffort ? { defaultEffort: bucket.defaultEffort } : {}),
      ...(bucket.isDefault ? { isDefault: true } : {}),
      ...(hasVariants ? { variantIdByEffort: bucket.variantIdByEffort } : {})
    });
  }

  return out;
}

export function resolveNormalizedSelectionForUi(
  normalizedModels: readonly NormalizedModelOption[],
  rawModelId: string,
  rawEffort?: ReasoningEffortLevel
): { baseModelId: string; effort: ReasoningEffortLevel } {
  const cleanId = rawModelId.trim();
  const cleanEffort: ReasoningEffortLevel =
    rawEffort && isReasoningEffortLevel(rawEffort) ? rawEffort : "default";

  if (!cleanId || cleanId === CLI_DEFAULT_MODEL_ID) {
    return { baseModelId: cleanId || CLI_DEFAULT_MODEL_ID, effort: cleanEffort };
  }

  const direct = normalizedModels.find((m) => m.id === cleanId);
  if (direct) {
    return { baseModelId: direct.id, effort: cleanEffort };
  }

  for (const m of normalizedModels) {
    if (!m.variantIdByEffort) continue;
    for (const [eff, variantId] of Object.entries(m.variantIdByEffort)) {
      if (variantId === cleanId) {
        return {
          baseModelId: m.id,
          effort:
            cleanEffort !== "default"
              ? cleanEffort
              : isReasoningEffortLevel(eff)
                ? eff
                : "default"
        };
      }
    }
  }

  return { baseModelId: cleanId, effort: cleanEffort };
}

export function resolveEffectiveCliModelAndEffort(
  cliId: string,
  rawModels: readonly CliModelOption[],
  selectedModelId: string,
  selectedEffort?: ReasoningEffortLevel
): {
  effectiveModelId: string;
  effectiveEffort?: Exclude<ReasoningEffortLevel, "default">;
} {
  const cleanId = selectedModelId?.trim() || CLI_DEFAULT_MODEL_ID;
  const effort =
    selectedEffort && isReasoningEffortLevel(selectedEffort) && selectedEffort !== "default"
      ? selectedEffort
      : undefined;

  if (cleanId === CLI_DEFAULT_MODEL_ID) {
    return {
      effectiveModelId: CLI_DEFAULT_MODEL_ID,
      ...(effort ? { effectiveEffort: effort } : {})
    };
  }

  const normalized = normalizeCliModels(cliId, rawModels);
  const rawIdSet = new Set(rawModels.map((m) => m.id.trim()));

  // Match either base ID directly or a legacy variant ID
  let matched = normalized.find((m) => m.id === cleanId);
  let inferredEffortFromLegacyVariant: Exclude<ReasoningEffortLevel, "default"> | undefined;

  if (!matched) {
    for (const m of normalized) {
      if (!m.variantIdByEffort) continue;
      for (const [effKey, variantId] of Object.entries(m.variantIdByEffort)) {
        if (variantId === cleanId) {
          matched = m;
          if (isReasoningEffortLevel(effKey) && effKey !== "default") {
            inferredEffortFromLegacyVariant = effKey;
          }
          break;
        }
      }
      if (matched) break;
    }
  }

  const targetEffort = effort ?? inferredEffortFromLegacyVariant;

  if (matched?.variantIdByEffort) {
    if (targetEffort && matched.variantIdByEffort[targetEffort]) {
      return {
        effectiveModelId: matched.variantIdByEffort[targetEffort]!
      };
    }
    // If rawModels doesn't expose an unsuffixed base ID, pick a sensible variant (medium -> high -> first)
    if (!rawIdSet.has(matched.id)) {
      const fallbackVariant =
        matched.variantIdByEffort.medium ??
        matched.variantIdByEffort.high ??
        matched.variantIdByEffort.low ??
        Object.values(matched.variantIdByEffort)[0];
      if (fallbackVariant) {
        return {
          effectiveModelId: fallbackVariant,
          ...(targetEffort && !matched.variantIdByEffort[targetEffort]
            ? { effectiveEffort: targetEffort }
            : {})
        };
      }
    }
  }

  return {
    effectiveModelId: matched?.id ?? cleanId,
    ...(targetEffort ? { effectiveEffort: targetEffort } : {})
  };
}

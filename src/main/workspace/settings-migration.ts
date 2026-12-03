import {
  CLI_DEFAULT_MODEL_ID,
  getDefaultModelForProvider,
  makeChannelKey,
  type AiChannelTarget,
  type ApiConnectionConfig,
  type ApiProtocolKind,
  type CustomCliConfig,
  type ExpansionGlobalPreferences,
  type HarnessId,
  type ProviderCustomConfig,
  type ProviderPresetId,
  type ReasoningEffortLevel,
  type RecentWorkspaceEntry,
  type SelectionQuickAction
} from "../../shared/types";
import { isReasoningEffortLevel } from "../../shared/model-normalizer";

const MAX_RECENT_WORKSPACES = 10;
const MAX_STANDALONE_BOOKS = 50;
const PRESET_RESERVED_IDS = new Set([
  "auto",
  "builtin-pi",
  "opencode-system",
  "gemini",
  "claude",
  "codex",
  "agy",
  "codebuddy",
  "qoder"
]);

export const VALID_PROVIDER_IDS = new Set<ProviderPresetId>([
  "deepseek",
  "kimi",
  "siliconflow",
  "dashscope",
  "zhipu",
  "openrouter",
  "openai",
  "anthropic",
  "gemini",
  "ollama"
]);

export const VALID_HARNESS_IDS = new Set<HarnessId>([
  "auto",
  "builtin-pi",
  "opencode-system",
  "gemini",
  "claude",
  "codex",
  "agy",
  "codebuddy",
  "qoder"
]);

export function isValidProviderId(id: unknown): id is ProviderPresetId {
  return typeof id === "string" && VALID_PROVIDER_IDS.has(id as ProviderPresetId);
}

export function isValidHarnessId(id: unknown): id is HarnessId {
  return typeof id === "string" && VALID_HARNESS_IDS.has(id as HarnessId);
}

export function normalizeHarnessId(id: unknown): HarnessId {
  if (id === "direct" || id === "opencode-bundled") return "auto";
  return isValidHarnessId(id) ? id : "auto";
}

export function sanitizeRecentEntries(raw: unknown): RecentWorkspaceEntry[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: RecentWorkspaceEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (
      typeof rec.path !== "string" ||
      !rec.path.trim() ||
      typeof rec.name !== "string" ||
      !rec.name.trim() ||
      (rec.mode !== "vault" && rec.mode !== "single-book") ||
      typeof rec.lastOpenedAt !== "string"
    ) {
      continue;
    }
    const cleanPath = rec.path.trim();
    if (seen.has(cleanPath)) continue;
    seen.add(cleanPath);
    out.push({
      path: cleanPath,
      name: rec.name.trim(),
      mode: rec.mode,
      lastOpenedAt: rec.lastOpenedAt
    });
    if (out.length >= MAX_RECENT_WORKSPACES) break;
  }
  return out;
}

export function sanitizeStandaloneBookPaths(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || item.includes("\0")) continue;
    const clean = item.trim();
    if (!clean) continue;
    const key = process.platform === "win32" ? clean.toLowerCase() : clean;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= MAX_STANDALONE_BOOKS) break;
  }
  return out;
}

export function sanitizeProviderConfigs(
  raw: unknown
): Partial<Record<ProviderPresetId, ProviderCustomConfig>> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Partial<Record<ProviderPresetId, ProviderCustomConfig>> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!isValidProviderId(key) || !val || typeof val !== "object" || Array.isArray(val)) {
      continue;
    }
    const rec = val as Record<string, unknown>;
    const cfg: ProviderCustomConfig = {};
    if (typeof rec.baseUrl === "string" && rec.baseUrl.trim()) {
      cfg.baseUrl = rec.baseUrl.trim();
    }
    if (typeof rec.model === "string" && rec.model.trim()) {
      cfg.model = rec.model.trim();
    }
    if (cfg.baseUrl || cfg.model) {
      out[key] = cfg;
    }
  }
  return out;
}

function sanitizeQuickActions(raw: unknown): SelectionQuickAction[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: SelectionQuickAction[] = [];
  for (const item of raw.slice(0, 4)) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (
      typeof rec.id === "string" &&
      rec.id.trim() &&
      typeof rec.label === "string" &&
      rec.label.trim() &&
      typeof rec.prompt === "string" &&
      rec.prompt.trim()
    ) {
      out.push({
        id: rec.id.trim(),
        label: rec.label.trim(),
        prompt: rec.prompt.trim()
      });
    }
  }
  return out.length === 4 ? out : undefined;
}

export function sanitizeExpansionPrefs(raw: unknown): ExpansionGlobalPreferences | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const syntax =
    rec.syntax === "paren" || rec.syntax === "double" || rec.syntax === "prefixed"
      ? rec.syntax
      : "double";
  const prefix =
    typeof rec.prefix === "string" && rec.prefix.trim() ? rec.prefix.trim().slice(0, 12) : "AI";
  const quickMode = typeof rec.quickMode === "boolean" ? rec.quickMode : true;
  const defaultLength =
    rec.defaultLength === "default" ||
    rec.defaultLength === "short" ||
    rec.defaultLength === "medium" ||
    rec.defaultLength === "long"
      ? rec.defaultLength
      : "default";
  const autoIncludeMaterials =
    typeof rec.autoIncludeMaterials === "boolean" ? rec.autoIncludeMaterials : true;
  const selectionQuickActions = sanitizeQuickActions(rec.selectionQuickActions);
  return {
    syntax,
    prefix,
    quickMode,
    defaultLength,
    autoIncludeMaterials,
    ...(selectionQuickActions ? { selectionQuickActions } : {})
  };
}

function sanitizeArgArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw.slice(0, 40)) {
    if (typeof item !== "string") continue;
    if (item.includes("\0")) continue;
    const clean = item.trim();
    if (clean) out.push(clean);
  }
  return out;
}

const BLOCKED_CUSTOM_ENV_KEYS = new Set([
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "NODE_OPTIONS",
  "ELECTRON_RUN_AS_NODE",
  "PATH",
  "COMSPEC"
]);

function sanitizeEnvVars(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const cleanKey = k.trim();
    if (!cleanKey || cleanKey.includes("=") || cleanKey.includes("\0") || typeof v !== "string") {
      continue;
    }
    if (BLOCKED_CUSTOM_ENV_KEYS.has(cleanKey.toUpperCase())) continue;
    if (v.includes("\0")) continue;
    out[cleanKey] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function sanitizeCustomClis(raw: unknown): CustomCliConfig[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: CustomCliConfig[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id.trim().toLowerCase() : "";
    if (!id || !/^[a-z0-9][a-z0-9_-]{0,47}$/.test(id) || PRESET_RESERVED_IDS.has(id) || seen.has(id)) {
      continue;
    }
    const name = typeof rec.name === "string" ? rec.name.trim().slice(0, 64) : "";
    const command = typeof rec.command === "string" ? rec.command.trim() : "";
    if (!name || !command || /[\0\r\n]/.test(command)) continue;
    const protocol = rec.protocol === "headless-cli" ? "headless-cli" : "acp-stdio";
    const args = sanitizeArgArray(rec.args);
    const expansionArgs = Array.isArray(rec.expansionArgs)
      ? sanitizeArgArray(rec.expansionArgs)
      : undefined;
    const envVars = sanitizeEnvVars(rec.envVars);
    const customModels = Array.from(
      new Set(
        (Array.isArray(rec.customModels) ? rec.customModels : [])
          .filter((m): m is string => typeof m === "string" && Boolean(m.trim()))
          .map((m) => m.trim())
      )
    );
    const defaultModel =
      typeof rec.defaultModel === "string" && rec.defaultModel.trim()
        ? rec.defaultModel.trim()
        : undefined;
    if (defaultModel && !customModels.includes(defaultModel)) {
      customModels.unshift(defaultModel);
    }
    const description =
      typeof rec.description === "string" && rec.description.trim()
        ? rec.description.trim().slice(0, 200)
        : undefined;
    seen.add(id);
    out.push({
      id,
      name,
      command,
      protocol,
      args,
      ...(expansionArgs && expansionArgs.length > 0 ? { expansionArgs } : {}),
      ...(envVars ? { envVars } : {}),
      customModels,
      ...(defaultModel ? { defaultModel } : {}),
      ...(description ? { description } : {})
    });
  }
  return out;
}

export function isValidApiProtocolKind(value: unknown): value is ApiProtocolKind {
  return value === "openai" || value === "anthropic" || value === "gemini" || value === "ollama";
}

export function sanitizeApiConnections(raw: unknown): ApiConnectionConfig[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: ApiConnectionConfig[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id.trim() : "";
    const name = typeof rec.name === "string" ? rec.name.trim().slice(0, 64) : "";
    const baseUrl = typeof rec.baseUrl === "string" ? rec.baseUrl.trim() : "";
    if (!id || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,63}$/.test(id) || seen.has(id) || !name || !baseUrl) {
      continue;
    }
    const protocol: ApiProtocolKind = isValidApiProtocolKind(rec.protocol) ? rec.protocol : "openai";
    const enabledModels = Array.from(
      new Set(
        (Array.isArray(rec.enabledModels) ? rec.enabledModels : [])
          .filter((m): m is string => typeof m === "string" && Boolean(m.trim()))
          .map((m) => m.trim())
      )
    );
    let defaultModel =
      typeof rec.defaultModel === "string" && rec.defaultModel.trim()
        ? rec.defaultModel.trim()
        : enabledModels[0] ?? "";
    if (defaultModel && !enabledModels.includes(defaultModel)) {
      enabledModels.unshift(defaultModel);
    }
    if (!defaultModel && enabledModels.length > 0) {
      defaultModel = enabledModels[0];
    }
    const apiKeyOptional =
      typeof rec.apiKeyOptional === "boolean" ? rec.apiKeyOptional : protocol === "ollama";
    seen.add(id);
    out.push({
      id,
      name,
      protocol,
      baseUrl,
      enabledModels,
      defaultModel,
      ...(apiKeyOptional ? { apiKeyOptional: true } : {})
    });
  }
  return out;
}

function sanitizeTargetOptions(raw: unknown): Record<string, string | boolean> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string | boolean> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const cleanKey = k.trim();
    if (!cleanKey) continue;
    if (typeof v === "boolean") out[cleanKey] = v;
    else if (typeof v === "string" && v.trim()) out[cleanKey] = v.trim();
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function sanitizeChannelTarget(
  raw: unknown,
  fallbackProviderId: ProviderPresetId,
  providerConfigs: Partial<Record<ProviderPresetId, ProviderCustomConfig>>,
  apiConnections?: readonly ApiConnectionConfig[]
): AiChannelTarget | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const options = sanitizeTargetOptions(rec.options);
  const rawEffort = rec.reasoningEffort;
  const reasoningEffort: ReasoningEffortLevel | undefined =
    isReasoningEffortLevel(rawEffort) && rawEffort !== "default" ? rawEffort : undefined;

  if (rec.kind === "external-cli") {
    const cliInstanceId =
      typeof rec.cliInstanceId === "string" && rec.cliInstanceId.trim()
        ? rec.cliInstanceId.trim()
        : "agy";
    const modelId =
      typeof rec.modelId === "string" && rec.modelId.trim()
        ? rec.modelId.trim()
        : CLI_DEFAULT_MODEL_ID;
    return {
      kind: "external-cli",
      cliInstanceId,
      modelId,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...(options ? { options } : {})
    };
  }
  if (rec.kind === "builtin-pi") {
    const connectionId =
      typeof rec.connectionId === "string" && rec.connectionId.trim()
        ? rec.connectionId.trim()
        : undefined;
    const isExplicitlyUnconfigured =
      !connectionId &&
      !isValidProviderId(rec.providerId) &&
      Array.isArray(apiConnections) &&
      apiConnections.length === 0 &&
      typeof rec.modelId === "string" &&
      rec.modelId.trim() === "";
    if (isExplicitlyUnconfigured) {
      return {
        kind: "builtin-pi",
        modelId: "",
        ...(reasoningEffort ? { reasoningEffort } : {}),
        ...(options ? { options } : {})
      };
    }
    const providerId = isValidProviderId(rec.providerId)
      ? rec.providerId
      : connectionId
        ? isValidProviderId(connectionId)
          ? connectionId
          : undefined
        : fallbackProviderId;
    const matchedConn = connectionId
      ? apiConnections?.find((c) => c.id === connectionId)
      : providerId
        ? apiConnections?.find((c) => c.id === providerId)
        : undefined;
    const fallbackModel =
      matchedConn?.defaultModel ||
      matchedConn?.enabledModels[0] ||
      (providerId
        ? providerConfigs[providerId]?.model?.trim() || getDefaultModelForProvider(providerId)
        : "");
    const modelId =
      typeof rec.modelId === "string" && rec.modelId.trim() ? rec.modelId.trim() : fallbackModel;
    return {
      kind: "builtin-pi",
      ...(connectionId ? { connectionId } : {}),
      ...(providerId ? { providerId } : {}),
      modelId,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...(options ? { options } : {})
    };
  }
  return null;
}

export function deriveLegacyChannelTarget(
  slot: "assistant" | "expansion",
  activeHarnessId: HarnessId,
  activeProviderId: ProviderPresetId,
  providerConfigs: Partial<Record<ProviderPresetId, ProviderCustomConfig>>
): AiChannelTarget {
  if (slot === "assistant" && activeHarnessId !== "auto" && activeHarnessId !== "builtin-pi") {
    return {
      kind: "external-cli",
      cliInstanceId: activeHarnessId,
      modelId: CLI_DEFAULT_MODEL_ID
    };
  }
  const modelId =
    providerConfigs[activeProviderId]?.model?.trim() || getDefaultModelForProvider(activeProviderId);
  return {
    kind: "builtin-pi",
    providerId: activeProviderId,
    modelId
  };
}

export function sanitizeModelByChannel(
  raw: unknown,
  target: AiChannelTarget,
  providerConfigs: Partial<Record<ProviderPresetId, ProviderCustomConfig>>,
  seedProviders = false
): Record<string, string> {
  const out: Record<string, string> = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (
        typeof k === "string" &&
        /^(builtin-pi|external-cli):[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,63}$/.test(k) &&
        typeof v === "string" &&
        v.trim()
      ) {
        out[k] = v.trim();
      }
    }
  }
  if (seedProviders) {
    for (const [pid, cfg] of Object.entries(providerConfigs)) {
      const key = `builtin-pi:${pid}`;
      if (!out[key] && cfg?.model?.trim()) {
        out[key] = cfg.model.trim();
      }
    }
  }
  const activeKey = makeChannelKey(target);
  if (target.modelId.trim()) {
    out[activeKey] = target.modelId.trim();
  }
  return out;
}

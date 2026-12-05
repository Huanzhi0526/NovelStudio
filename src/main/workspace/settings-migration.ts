import type {
  ExpansionGlobalPreferences,
  HarnessId,
  ProviderCustomConfig,
  ProviderPresetId,
  RecentWorkspaceEntry,
  SelectionQuickAction
} from "../../shared/types";
import {
  deriveLegacyChannelTarget,
  isValidApiProtocolKind,
  isValidProviderId,
  sanitizeApiConnections,
  sanitizeChannelTarget,
  sanitizeCustomClis,
  sanitizeModelByChannel,
  VALID_PROVIDER_IDS
} from "./settings-channel-sanitizers";

export {
  deriveLegacyChannelTarget,
  isValidApiProtocolKind,
  isValidProviderId,
  sanitizeApiConnections,
  sanitizeChannelTarget,
  sanitizeCustomClis,
  sanitizeModelByChannel,
  VALID_PROVIDER_IDS
};

const MAX_RECENT_WORKSPACES = 10;
const MAX_STANDALONE_BOOKS = 50;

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
    const dedupeKey = process.platform === "win32" ? cleanPath.toLowerCase() : cleanPath;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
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

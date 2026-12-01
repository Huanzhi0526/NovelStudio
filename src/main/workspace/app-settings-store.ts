import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type {
  AppSettings,
  BookExportTitleMode,
  ExpansionGlobalPreferences,
  HarnessId,
  ProviderCustomConfig,
  ProviderPresetId,
  RecentWorkspaceEntry,
  SelectionQuickAction,
  ThemeMode,
  WorkspaceMode
} from "../../shared/types";

const MAX_RECENT_WORKSPACES = 10;

const VALID_PROVIDER_IDS = new Set<ProviderPresetId>([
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

const VALID_HARNESS_IDS = new Set<HarnessId>([
  "auto",
  "builtin-pi",
  "opencode-system",
  "gemini",
  "claude",
  "codex",
  "agy"
]);

export interface AppSettingsStoreOptions {
  settingsPath: string;
}

function createDefaultSettings(): AppSettings {
  return {
    version: 1,
    theme: "light",
    lastWorkspacePath: null,
    recentWorkspaces: [],
    activeProviderId: "deepseek",
    providerConfigs: {},
    activeHarnessId: "auto",
    webSearchEnabled: true,
    autoCheckUpdates: true,
    autoSaveEnabled: false,
    exportTitleMode: "smart_dedupe"
  };
}

function isValidExportTitleMode(mode: unknown): mode is BookExportTitleMode {
  return mode === "smart_dedupe" || mode === "filename_strip_h1" || mode === "body_only";
}

function isValidTheme(theme: unknown): theme is ThemeMode {
  return theme === "light" || theme === "dark" || theme === "sepia";
}

function isValidMode(mode: unknown): mode is WorkspaceMode {
  return mode === "vault" || mode === "single-book";
}

function isValidProviderId(id: unknown): id is ProviderPresetId {
  return typeof id === "string" && VALID_PROVIDER_IDS.has(id as ProviderPresetId);
}

function isValidHarnessId(id: unknown): id is HarnessId {
  return typeof id === "string" && VALID_HARNESS_IDS.has(id as HarnessId);
}

function normalizeHarnessId(id: unknown): HarnessId {
  if (id === "direct" || id === "opencode-bundled") {
    return "auto";
  }
  return isValidHarnessId(id) ? id : "auto";
}

function sanitizeRecentEntries(raw: unknown): RecentWorkspaceEntry[] {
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
      !isValidMode(rec.mode) ||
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

function sanitizeProviderConfigs(
  raw: unknown
): Partial<Record<ProviderPresetId, ProviderCustomConfig>> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Partial<Record<ProviderPresetId, ProviderCustomConfig>> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!isValidProviderId(key) || !val || typeof val !== "object" || Array.isArray(val)) {
      continue;
    }
    const rec = val as Record<string, unknown>;
    // Never allow plaintext apiKey inside settings.json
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

function sanitizeExpansionPrefs(raw: unknown): ExpansionGlobalPreferences | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const syntax =
    rec.syntax === "paren" || rec.syntax === "double" || rec.syntax === "prefixed"
      ? rec.syntax
      : "prefixed";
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

export class AppSettingsStore {
  readonly settingsPath: string;

  constructor(options: AppSettingsStoreOptions) {
    this.settingsPath = resolve(options.settingsPath);
  }

  load(): AppSettings {
    if (!existsSync(this.settingsPath)) {
      return createDefaultSettings();
    }
    try {
      const parsed = JSON.parse(readFileSync(this.settingsPath, "utf8")) as Record<string, unknown>;
      if (!parsed || typeof parsed !== "object") {
        return createDefaultSettings();
      }
      const expansionPrefs = sanitizeExpansionPrefs(parsed.expansionPrefs);
      return {
        version: 1,
        theme: isValidTheme(parsed.theme) ? parsed.theme : "light",
        lastWorkspacePath:
          typeof parsed.lastWorkspacePath === "string" && parsed.lastWorkspacePath.trim()
            ? parsed.lastWorkspacePath.trim()
            : null,
        recentWorkspaces: sanitizeRecentEntries(parsed.recentWorkspaces),
        activeProviderId: isValidProviderId(parsed.activeProviderId)
          ? parsed.activeProviderId
          : "deepseek",
        providerConfigs: sanitizeProviderConfigs(parsed.providerConfigs),
        activeHarnessId: normalizeHarnessId(parsed.activeHarnessId),
        webSearchEnabled:
          typeof parsed.webSearchEnabled === "boolean" ? parsed.webSearchEnabled : true,
        autoCheckUpdates:
          typeof parsed.autoCheckUpdates === "boolean" ? parsed.autoCheckUpdates : true,
        autoSaveEnabled:
          typeof parsed.autoSaveEnabled === "boolean" ? parsed.autoSaveEnabled : false,
        exportTitleMode: isValidExportTitleMode(parsed.exportTitleMode)
          ? parsed.exportTitleMode
          : "smart_dedupe",
        ...(expansionPrefs ? { expansionPrefs } : {}),
        ...(typeof parsed.externalReferenceDbPath === "string" && parsed.externalReferenceDbPath.trim()
          ? { externalReferenceDbPath: parsed.externalReferenceDbPath.trim() }
          : parsed.externalReferenceDbPath === null
            ? { externalReferenceDbPath: null }
            : {})
      };
    } catch {
      return createDefaultSettings();
    }
  }

  save(next: AppSettings): AppSettings {
    const expansionPrefs = sanitizeExpansionPrefs(next.expansionPrefs);
    const normalized: AppSettings = {
      version: 1,
      theme: isValidTheme(next.theme) ? next.theme : "light",
      lastWorkspacePath:
        typeof next.lastWorkspacePath === "string" && next.lastWorkspacePath.trim()
          ? next.lastWorkspacePath.trim()
          : null,
      recentWorkspaces: sanitizeRecentEntries(next.recentWorkspaces),
      activeProviderId: isValidProviderId(next.activeProviderId)
        ? next.activeProviderId
        : "deepseek",
      providerConfigs: sanitizeProviderConfigs(next.providerConfigs),
      activeHarnessId: normalizeHarnessId(next.activeHarnessId),
      webSearchEnabled:
        typeof next.webSearchEnabled === "boolean" ? next.webSearchEnabled : true,
      autoCheckUpdates:
        typeof next.autoCheckUpdates === "boolean" ? next.autoCheckUpdates : true,
      autoSaveEnabled:
        typeof next.autoSaveEnabled === "boolean" ? next.autoSaveEnabled : false,
      exportTitleMode: isValidExportTitleMode(next.exportTitleMode)
        ? next.exportTitleMode
        : "smart_dedupe",
      ...(expansionPrefs ? { expansionPrefs } : {}),
      ...(typeof next.externalReferenceDbPath === "string" && next.externalReferenceDbPath.trim()
        ? { externalReferenceDbPath: next.externalReferenceDbPath.trim() }
        : next.externalReferenceDbPath === null
          ? { externalReferenceDbPath: null }
          : {})
    };
    const parent = dirname(this.settingsPath);
    mkdirSync(parent, { recursive: true });
    const tmpPath = `${this.settingsPath}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tmpPath, `${JSON.stringify(normalized, null, 2)}\n`, {
        encoding: "utf8",
        flag: "wx"
      });
      renameSync(tmpPath, this.settingsPath);
    } finally {
      try {
        rmSync(tmpPath, { force: true });
      } catch {
        // ignore cleanup failure
      }
    }
    return normalized;
  }

  update(patch: Partial<AppSettings>): AppSettings {
    const current = this.load();
    return this.save({
      ...current,
      ...patch,
      providerConfigs: patch.providerConfigs
        ? { ...current.providerConfigs, ...patch.providerConfigs }
        : current.providerConfigs
    });
  }

  setTheme(theme: ThemeMode): AppSettings {
    return this.update({ theme });
  }

  recordRecentWorkspace(entry: { path: string; name: string; mode: WorkspaceMode }): AppSettings {
    const current = this.load();
    const nowIso = new Date().toISOString();
    const filtered = current.recentWorkspaces.filter((item) => item.path !== entry.path);
    const updated: RecentWorkspaceEntry[] = [
      { path: entry.path, name: entry.name, mode: entry.mode, lastOpenedAt: nowIso },
      ...filtered
    ].slice(0, MAX_RECENT_WORKSPACES);

    return this.save({
      ...current,
      lastWorkspacePath: entry.path,
      recentWorkspaces: updated
    });
  }

  removeRecentWorkspace(targetPath: string): AppSettings {
    const current = this.load();
    return this.save({
      ...current,
      lastWorkspacePath: current.lastWorkspacePath === targetPath ? null : current.lastWorkspacePath,
      recentWorkspaces: current.recentWorkspaces.filter((item) => item.path !== targetPath)
    });
  }

  setLastWorkspacePath(targetPath: string | null): AppSettings {
    return this.update({ lastWorkspacePath: targetPath });
  }
}

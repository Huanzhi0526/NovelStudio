import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  CLI_DEFAULT_MODEL_ID,
  getDefaultModelForProvider,
  isThemeMode,
  makeChannelKey,
  type AiChannelSlot,
  type AiChannelTarget,
  type AppSettings,
  type BookExportTitleMode,
  type CustomCliConfig,
  type HarnessId,
  type ProviderPresetId,
  type RecentWorkspaceEntry,
  type ThemeMode,
  type WorkspaceMode
} from "../../shared/types";
import {
  assertValidHttpsUpdateUrl,
  normalizeUpdateChannelMode,
  sanitizeCustomUpdateUrl
} from "../updater/update-source-resolver";
import {
  deriveLegacyChannelTarget,
  isValidProviderId,
  normalizeHarnessId,
  sanitizeApiConnections,
  sanitizeChannelTarget,
  sanitizeCustomClis,
  sanitizeExpansionPrefs,
  sanitizeModelByChannel,
  sanitizeProviderConfigs,
  sanitizeRecentEntries,
  sanitizeStandaloneBookPaths
} from "./settings-migration";

const MAX_RECENT_WORKSPACES = 10;
export const CURRENT_SETTINGS_SCHEMA_VERSION = 2;

export interface AppSettingsStoreOptions {
  settingsPath: string;
}

function createDefaultSettings(): AppSettings {
  const defaultTarget: AiChannelTarget = {
    kind: "builtin-pi",
    providerId: "deepseek",
    modelId: getDefaultModelForProvider("deepseek")
  };
  return {
    version: 1,
    settingsSchemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION,
    theme: "cornflower",
    lastWorkspacePath: null,
    recentWorkspaces: [],
    activeProviderId: "deepseek",
    providerConfigs: {},
    activeHarnessId: "auto",
    assistantTarget: { ...defaultTarget },
    expansionTarget: { ...defaultTarget },
    assistantModelByChannel: { [makeChannelKey(defaultTarget)]: defaultTarget.modelId },
    expansionModelByChannel: { [makeChannelKey(defaultTarget)]: defaultTarget.modelId },
    customClis: [],
    webSearchEnabled: true,
    autoCheckUpdates: true,
    updateChannelMode: "auto",
    autoSaveEnabled: true,
    exportTitleMode: "smart_dedupe",
    kbPriorityEnabled: true
  };
}

function isValidExportTitleMode(mode: unknown): mode is BookExportTitleMode {
  return mode === "smart_dedupe" || mode === "filename_strip_h1" || mode === "body_only";
}

function isValidTheme(theme: unknown): theme is ThemeMode {
  return isThemeMode(theme);
}

function syncLegacyFieldsFromAssistantTarget(
  target: AiChannelTarget,
  fallbackProviderId: ProviderPresetId
): { activeHarnessId: HarnessId; activeProviderId: ProviderPresetId } {
  if (target.kind === "builtin-pi") {
    return {
      activeHarnessId: "builtin-pi",
      activeProviderId: target.providerId ?? fallbackProviderId
    };
  }
  const cliId = target.cliInstanceId;
  const legacyHarness: HarnessId =
    cliId === "agy" ||
    cliId === "codex" ||
    cliId === "claude" ||
    cliId === "gemini" ||
    cliId === "opencode-system" ||
    cliId === "codebuddy" ||
    cliId === "qoder"
      ? cliId
      : "auto";
  return {
    activeHarnessId: legacyHarness,
    activeProviderId: fallbackProviderId
  };
}

export class AppSettingsStore {
  readonly settingsPath: string;

  constructor(options: AppSettingsStoreOptions) {
    this.settingsPath = resolve(options.settingsPath);
  }

  private normalizeObject(raw: Record<string, unknown>, seedProviders: boolean): AppSettings {
    const activeProviderId: ProviderPresetId = isValidProviderId(raw.activeProviderId)
      ? raw.activeProviderId
      : "deepseek";
    const providerConfigs = sanitizeProviderConfigs(raw.providerConfigs);
    const hasApiConnectionsField = Array.isArray(raw.apiConnections);
    const apiConnections = hasApiConnectionsField
      ? sanitizeApiConnections(raw.apiConnections)
      : undefined;
    const activeHarnessId = normalizeHarnessId(raw.activeHarnessId);

    const assistantTarget =
      sanitizeChannelTarget(raw.assistantTarget, activeProviderId, providerConfigs, apiConnections) ??
      deriveLegacyChannelTarget("assistant", activeHarnessId, activeProviderId, providerConfigs);
    const expansionTarget =
      sanitizeChannelTarget(raw.expansionTarget, activeProviderId, providerConfigs, apiConnections) ??
      deriveLegacyChannelTarget("expansion", activeHarnessId, activeProviderId, providerConfigs);

    const assistantModelByChannel = sanitizeModelByChannel(
      raw.assistantModelByChannel,
      assistantTarget,
      providerConfigs,
      seedProviders
    );
    const expansionModelByChannel = sanitizeModelByChannel(
      raw.expansionModelByChannel,
      expansionTarget,
      providerConfigs,
      seedProviders
    );
    const customClis = sanitizeCustomClis(raw.customClis);
    const expansionPrefs = sanitizeExpansionPrefs(raw.expansionPrefs);
    const standaloneBookPaths = sanitizeStandaloneBookPaths(raw.standaloneBookPaths);
    const updateChannelMode = normalizeUpdateChannelMode(raw.updateChannelMode);
    const customUpdateBaseUrl = sanitizeCustomUpdateUrl(raw.customUpdateBaseUrl, {
      trailingSlash: false
    });
    const customMirrorPrefix = sanitizeCustomUpdateUrl(raw.customMirrorPrefix, {
      trailingSlash: true
    });

    const rawSchemaVersion =
      typeof raw.settingsSchemaVersion === "number" && Number.isFinite(raw.settingsSchemaVersion)
        ? Math.floor(raw.settingsSchemaVersion)
        : 1;
    // v0.6.0 migration: legacy v0.1/v0.2 installs persisted autoSaveEnabled: false before
    // default-on auto-save was introduced. One-time migrate legacy schema v1 -> v2 to true,
    // while preserving explicit user opt-outs saved under schema >= 2.
    const autoSaveEnabled =
      rawSchemaVersion < CURRENT_SETTINGS_SCHEMA_VERSION
        ? true
        : typeof raw.autoSaveEnabled === "boolean"
          ? raw.autoSaveEnabled
          : true;

    return {
      version: 1,
      settingsSchemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION,
      theme: isValidTheme(raw.theme) ? raw.theme : "cornflower",
      ...(typeof raw.primaryVaultPath === "string" && raw.primaryVaultPath.trim()
        ? { primaryVaultPath: raw.primaryVaultPath.trim() }
        : raw.primaryVaultPath === null
          ? { primaryVaultPath: null }
          : {}),
      lastWorkspacePath:
        typeof raw.lastWorkspacePath === "string" && raw.lastWorkspacePath.trim()
          ? raw.lastWorkspacePath.trim()
          : null,
      recentWorkspaces: sanitizeRecentEntries(raw.recentWorkspaces),
      activeProviderId,
      providerConfigs,
      ...(hasApiConnectionsField ? { apiConnections } : {}),
      activeHarnessId,
      assistantTarget,
      expansionTarget,
      assistantModelByChannel,
      expansionModelByChannel,
      customClis,
      webSearchEnabled: typeof raw.webSearchEnabled === "boolean" ? raw.webSearchEnabled : true,
      autoCheckUpdates: typeof raw.autoCheckUpdates === "boolean" ? raw.autoCheckUpdates : true,
      updateChannelMode,
      ...(customUpdateBaseUrl ? { customUpdateBaseUrl } : {}),
      ...(customMirrorPrefix ? { customMirrorPrefix } : {}),
      autoSaveEnabled,
      exportTitleMode: isValidExportTitleMode(raw.exportTitleMode)
        ? raw.exportTitleMode
        : "smart_dedupe",
      kbPriorityEnabled: typeof raw.kbPriorityEnabled === "boolean" ? raw.kbPriorityEnabled : true,
      ...(typeof raw.kbBookScopeMigrated === "boolean"
        ? { kbBookScopeMigrated: raw.kbBookScopeMigrated }
        : {}),
      ...(typeof raw.kbMountsScopeMigrated === "boolean"
        ? { kbMountsScopeMigrated: raw.kbMountsScopeMigrated }
        : {}),
      ...(typeof raw.kbConnectorsScopeMigrated === "boolean"
        ? { kbConnectorsScopeMigrated: raw.kbConnectorsScopeMigrated }
        : {}),
      ...(expansionPrefs ? { expansionPrefs } : {}),
      ...(typeof raw.externalReferenceDbPath === "string" && raw.externalReferenceDbPath.trim()
        ? { externalReferenceDbPath: raw.externalReferenceDbPath.trim() }
        : raw.externalReferenceDbPath === null
          ? { externalReferenceDbPath: null }
          : {}),
      ...(standaloneBookPaths.length > 0 ? { standaloneBookPaths } : {})
    };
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
      const rawSchemaVersion =
        typeof parsed.settingsSchemaVersion === "number" && Number.isFinite(parsed.settingsSchemaVersion)
          ? Math.floor(parsed.settingsSchemaVersion)
          : 1;
      const normalized = this.normalizeObject(parsed, true);
      if (rawSchemaVersion < CURRENT_SETTINGS_SCHEMA_VERSION) {
        try {
          this.save(normalized);
        } catch {
          // Ignore disk persistence error on read-only storage; keep migrated values in memory.
        }
      }
      return normalized;
    } catch {
      return createDefaultSettings();
    }
  }

  save(next: AppSettings): AppSettings {
    const normalized = this.normalizeObject(next as unknown as Record<string, unknown>, false);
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
    const nextPatch: Partial<AppSettings> = { ...patch };
    if (typeof patch.customUpdateBaseUrl === "string") {
      nextPatch.customUpdateBaseUrl = assertValidHttpsUpdateUrl(
        patch.customUpdateBaseUrl,
        "自有官网更新源",
        false
      );
    }
    if (typeof patch.customMirrorPrefix === "string") {
      nextPatch.customMirrorPrefix = assertValidHttpsUpdateUrl(
        patch.customMirrorPrefix,
        "自定义镜像前缀",
        true
      );
    }
    if (patch.updateChannelMode !== undefined) {
      nextPatch.updateChannelMode = normalizeUpdateChannelMode(patch.updateChannelMode);
    }
    return this.save({
      ...current,
      ...nextPatch,
      providerConfigs: patch.providerConfigs
        ? { ...current.providerConfigs, ...patch.providerConfigs }
        : current.providerConfigs,
      assistantModelByChannel: patch.assistantModelByChannel
        ? { ...current.assistantModelByChannel, ...patch.assistantModelByChannel }
        : current.assistantModelByChannel,
      expansionModelByChannel: patch.expansionModelByChannel
        ? { ...current.expansionModelByChannel, ...patch.expansionModelByChannel }
        : current.expansionModelByChannel
    });
  }

  /**
   * Updates ONLY the target for `slot` ("assistant" or "expansion") and its own per-channel model memory.
   * Never mutates the other slot or leaks models across channels.
   */
  setChannelTarget(slot: AiChannelSlot, rawTarget: AiChannelTarget): AppSettings {
    const current = this.load();
    const fallbackProvider = current.activeProviderId ?? "deepseek";
    const sanitized = sanitizeChannelTarget(
      rawTarget,
      fallbackProvider,
      current.providerConfigs,
      current.apiConnections
    );
    if (!sanitized) {
      throw new Error(`无效的通道目标配置（${slot}）`);
    }

    const channelKey = makeChannelKey(sanitized);
    const mapField = slot === "assistant" ? "assistantModelByChannel" : "expansionModelByChannel";
    const existingMap = { ...(current[mapField] ?? {}) };

    // If caller didn't pass an explicit modelId (or passed empty), recall ONLY this slot's own remembered model
    let effectiveModel = rawTarget.modelId?.trim();
    if (!effectiveModel) {
      const matchedConn = sanitized.kind === "builtin-pi"
        ? current.apiConnections?.find(
            (c) => c.id === (sanitized.connectionId ?? sanitized.providerId)
          )
        : undefined;
      effectiveModel =
        existingMap[channelKey] ||
        (sanitized.kind === "builtin-pi"
          ? matchedConn?.defaultModel ||
            matchedConn?.enabledModels[0] ||
            (sanitized.providerId
              ? current.providerConfigs[sanitized.providerId]?.model?.trim() ||
                getDefaultModelForProvider(sanitized.providerId)
              : current.providerConfigs[fallbackProvider]?.model?.trim() ||
                getDefaultModelForProvider(fallbackProvider))
          : CLI_DEFAULT_MODEL_ID);
    }

    const nextTarget: AiChannelTarget = {
      ...sanitized,
      modelId: effectiveModel
    };
    existingMap[channelKey] = effectiveModel;

    if (slot === "assistant") {
      const legacy = syncLegacyFieldsFromAssistantTarget(nextTarget, fallbackProvider);
      return this.save({
        ...current,
        assistantTarget: nextTarget,
        assistantModelByChannel: existingMap,
        activeHarnessId: legacy.activeHarnessId,
        activeProviderId: legacy.activeProviderId
      });
    }

    return this.save({
      ...current,
      expansionTarget: nextTarget,
      expansionModelByChannel: existingMap
    });
  }

  saveCustomCli(config: CustomCliConfig): AppSettings {
    const current = this.load();
    const list = [...(current.customClis ?? [])];
    const sanitizedList = sanitizeCustomClis([config]);
    if (sanitizedList.length === 0) {
      throw new Error("自定义 CLI 配置无效：请检查唯一 ID（仅小写字母/数字/-/_）、名称与可执行命令。");
    }
    const clean = sanitizedList[0];
    const idx = list.findIndex((c) => c.id === clean.id);
    if (idx >= 0) list[idx] = clean;
    else list.push(clean);
    return this.save({ ...current, customClis: list });
  }

  deleteCustomCli(cliId: string): AppSettings {
    const current = this.load();
    const cleanId = cliId.trim();
    const nextClis = (current.customClis ?? []).filter((c) => c.id !== cleanId);
    const fallbackTarget: AiChannelTarget = {
      kind: "builtin-pi",
      providerId: current.activeProviderId,
      modelId:
        current.providerConfigs[current.activeProviderId]?.model ||
        getDefaultModelForProvider(current.activeProviderId)
    };
    const nextAssistant =
      current.assistantTarget?.kind === "external-cli" &&
      current.assistantTarget.cliInstanceId === cleanId
        ? fallbackTarget
        : current.assistantTarget;
    const nextExpansion =
      current.expansionTarget?.kind === "external-cli" &&
      current.expansionTarget.cliInstanceId === cleanId
        ? fallbackTarget
        : current.expansionTarget;
    return this.save({
      ...current,
      customClis: nextClis,
      assistantTarget: nextAssistant,
      expansionTarget: nextExpansion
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

  addStandaloneBookPath(bookRoot: string): AppSettings {
    const clean = bookRoot.trim();
    if (!clean) return this.load();
    const current = this.load();
    const key = process.platform === "win32" ? clean.toLowerCase() : clean;
    const filtered = (current.standaloneBookPaths ?? []).filter(
      (p) => (process.platform === "win32" ? p.toLowerCase() : p) !== key
    );
    return this.save({
      ...current,
      standaloneBookPaths: [clean, ...filtered]
    });
  }

  removeStandaloneBookPath(bookRoot: string): AppSettings {
    const clean = bookRoot.trim();
    const current = this.load();
    if (!clean) return current;
    const key = process.platform === "win32" ? clean.toLowerCase() : clean;
    return this.save({
      ...current,
      standaloneBookPaths: (current.standaloneBookPaths ?? []).filter(
        (p) => (process.platform === "win32" ? p.toLowerCase() : p) !== key
      )
    });
  }
}

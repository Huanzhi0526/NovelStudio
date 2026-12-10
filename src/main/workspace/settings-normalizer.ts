import {
  CLI_DEFAULT_MODEL_ID,
  DEFAULT_ACP_TOOL_PERMISSION_MODE,
  getDefaultModelForProvider,
  isThemeMode,
  makeChannelKey,
  normalizeAcpToolPermissionMode,
  type AiChannelSlot,
  type AiChannelTarget,
  type AppSettings,
  type BookExportTitleMode,
  type HarnessId,
  type ProviderPresetId,
  type ThemeMode
} from "../../shared/types";
import {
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

export const CURRENT_SETTINGS_SCHEMA_VERSION = 2;

export function createDefaultSettings(): AppSettings {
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
    acpToolPermissionMode: DEFAULT_ACP_TOOL_PERMISSION_MODE,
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

export function syncLegacyFieldsFromAssistantTarget(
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

export function normalizeAppSettingsObject(
  raw: Record<string, unknown>,
  seedProviders: boolean
): AppSettings {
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
  const rawExpansionPrefs = raw.expansionPrefs;
  const baseExpansionPrefs = sanitizeExpansionPrefs(rawExpansionPrefs);
  const rawStylePrompt =
    rawExpansionPrefs && typeof rawExpansionPrefs === "object" && !Array.isArray(rawExpansionPrefs)
      ? (rawExpansionPrefs as Record<string, unknown>).stylePrompt
      : undefined;
  const cleanStylePrompt =
    typeof rawStylePrompt === "string" ? rawStylePrompt.trim().slice(0, 300) : "";
  const expansionPrefs = baseExpansionPrefs
    ? {
        ...baseExpansionPrefs,
        ...(cleanStylePrompt ? { stylePrompt: cleanStylePrompt } : {})
      }
    : undefined;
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
  // v0.6.0 migration: one-time migrate legacy schema v1 -> v2 autoSaveEnabled to true,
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
    acpToolPermissionMode: normalizeAcpToolPermissionMode(raw.acpToolPermissionMode),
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

export function buildUpdatedChannelTargetSettings(
  current: AppSettings,
  slot: AiChannelSlot,
  rawTarget: AiChannelTarget
): AppSettings {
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

  let effectiveModel = rawTarget.modelId?.trim();
  if (!effectiveModel) {
    const matchedConn =
      sanitized.kind === "builtin-pi"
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

  const nextTarget: AiChannelTarget = { ...sanitized, modelId: effectiveModel };
  existingMap[channelKey] = effectiveModel;

  if (slot === "assistant") {
    const legacy = syncLegacyFieldsFromAssistantTarget(nextTarget, fallbackProvider);
    return {
      ...current,
      assistantTarget: nextTarget,
      assistantModelByChannel: existingMap,
      activeHarnessId: legacy.activeHarnessId,
      activeProviderId: legacy.activeProviderId
    };
  }

  return {
    ...current,
    expansionTarget: nextTarget,
    expansionModelByChannel: existingMap
  };
}

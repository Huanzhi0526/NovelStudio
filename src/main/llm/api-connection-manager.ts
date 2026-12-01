import { randomUUID } from "node:crypto";
import type {
  ApiConnectionConfig,
  ApiConnectionSavePayload,
  ApiConnectionState,
  ApiConnectionTestResult,
  ApiFetchModelsResult,
  ApiProtocolKind,
  ProviderPresetId
} from "../../shared/types";
import type { SecretVault } from "../secret-vault";
import type { AppSettingsStore } from "../workspace/app-settings-store";
import { isValidApiProtocolKind, isValidProviderId } from "../workspace/settings-migration";
import { fetchRemoteApiModels, testRemoteApiConnection } from "./api-connection-http";
import { normalizePiBaseUrl, type PiModelConnectionInput } from "./pi-model-factory";
import {
  getProviderPreset,
  isValidEndpointBaseUrl,
  maskApiKey,
  PROVIDER_PRESETS,
  secretKeyForProvider
} from "./provider-presets";

const VALID_CONNECTION_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,63}$/;

function isSameBoundEndpoint(
  saved: Pick<ApiConnectionConfig, "protocol" | "baseUrl">,
  incomingProtocol: ApiProtocolKind,
  incomingBaseUrl: string
): boolean {
  if (saved.protocol !== incomingProtocol) return false;
  try {
    return (
      normalizePiBaseUrl(saved.baseUrl, saved.protocol) ===
      normalizePiBaseUrl(incomingBaseUrl, incomingProtocol)
    );
  } catch {
    return false;
  }
}

export function secretKeyForApiConnection(id: string): string {
  return `api-conn:${id}:apiKey`;
}

export interface ResolvedApiConnection extends PiModelConnectionInput {
  id: string;
  name: string;
  protocol: ApiProtocolKind;
  baseUrl: string;
  model: string;
  apiKey: string;
  hasApiKey: boolean;
  apiKeyOptional: boolean;
}

function mapLegacyPresetProtocol(id: ProviderPresetId): ApiProtocolKind {
  if (id === "anthropic") return "anthropic";
  if (id === "gemini") return "gemini";
  if (id === "ollama") return "ollama";
  return "openai";
}

export class ApiConnectionManager {
  constructor(
    private readonly vault: SecretVault,
    private readonly settingsStore: AppSettingsStore
  ) {}

  getStoredApiKey(id: string): string {
    const cleanId = id.trim();
    if (!cleanId) return "";
    const direct = this.vault.get(secretKeyForApiConnection(cleanId))?.trim();
    if (direct) return direct;
    if (isValidProviderId(cleanId)) {
      return this.vault.get(secretKeyForProvider(cleanId))?.trim() ?? "";
    }
    return "";
  }

  /**
   * Migrates configured v0.2.0 presets (those with a saved API key or custom baseUrl/model)
   * into `settings.apiConnections` once, without creating unconfigured placeholder cards.
   */
  ensureMigrated(): ApiConnectionConfig[] {
    const settings = this.settingsStore.load();
    if (Array.isArray(settings.apiConnections)) {
      return settings.apiConnections;
    }

    const migrated: ApiConnectionConfig[] = [];
    for (const preset of PROVIDER_PRESETS) {
      const legacyKey = this.vault.get(secretKeyForProvider(preset.id))?.trim() ?? "";
      const custom = settings.providerConfigs[preset.id];
      const hasCustomBase = Boolean(custom?.baseUrl?.trim());
      const hasCustomModel = Boolean(custom?.model?.trim());
      if (!legacyKey && !hasCustomBase && !hasCustomModel) {
        continue;
      }

      const protocol = mapLegacyPresetProtocol(preset.id);
      const baseUrl = custom?.baseUrl?.trim() || preset.defaultBaseUrl;
      const defaultModel = custom?.model?.trim() || preset.defaultModel;
      const apiKeyOptional = Boolean(preset.apiKeyOptional) || protocol === "ollama";

      migrated.push({
        id: preset.id,
        name: preset.name,
        protocol,
        baseUrl,
        enabledModels: defaultModel ? [defaultModel] : [],
        defaultModel,
        ...(apiKeyOptional ? { apiKeyOptional: true } : {})
      });

      if (legacyKey && !this.vault.get(secretKeyForApiConnection(preset.id))?.trim()) {
        this.vault.set(secretKeyForApiConnection(preset.id), legacyKey);
      }
    }

    const patch: Partial<typeof settings> = { apiConnections: migrated };
    if (
      settings.assistantTarget?.kind === "builtin-pi" &&
      !settings.assistantTarget.connectionId &&
      settings.assistantTarget.providerId &&
      migrated.some((c) => c.id === settings.assistantTarget!.providerId)
    ) {
      patch.assistantTarget = {
        ...settings.assistantTarget,
        connectionId: settings.assistantTarget.providerId
      };
    }
    if (
      settings.expansionTarget?.kind === "builtin-pi" &&
      !settings.expansionTarget.connectionId &&
      settings.expansionTarget.providerId &&
      migrated.some((c) => c.id === settings.expansionTarget!.providerId)
    ) {
      patch.expansionTarget = {
        ...settings.expansionTarget,
        connectionId: settings.expansionTarget.providerId
      };
    }

    this.settingsStore.update(patch);
    return migrated;
  }

  listConnections(): ApiConnectionState[] {
    const configs = this.ensureMigrated();
    return configs.map((cfg) => {
      const apiKey = this.getStoredApiKey(cfg.id);
      const hasApiKey = Boolean(apiKey);
      return {
        ...cfg,
        apiKeyOptional: Boolean(cfg.apiKeyOptional || cfg.protocol === "ollama"),
        hasApiKey,
        maskedApiKey: maskApiKey(apiKey)
      };
    });
  }

  resolveConnection(connectionId?: string, overrideModel?: string): ResolvedApiConnection {
    const configs = this.ensureMigrated();
    const settings = this.settingsStore.load();
    const requestedId =
      connectionId?.trim() ||
      (settings.assistantTarget?.kind === "builtin-pi"
        ? settings.assistantTarget.connectionId || settings.assistantTarget.providerId
        : undefined) ||
      settings.activeProviderId;

    const matched =
      (requestedId ? configs.find((c) => c.id === requestedId) : undefined) ??
      (!connectionId?.trim() ? configs[0] : undefined);

    if (matched) {
      const apiKey = this.getStoredApiKey(matched.id);
      const model = overrideModel?.trim() || matched.defaultModel || matched.enabledModels[0] || "";
      const apiKeyOptional = Boolean(matched.apiKeyOptional || matched.protocol === "ollama");
      return {
        id: matched.id,
        name: matched.name,
        protocol: matched.protocol,
        baseUrl: matched.baseUrl,
        model,
        apiKey,
        hasApiKey: Boolean(apiKey),
        apiKeyOptional,
        preset: {
          id: isValidProviderId(matched.id) ? matched.id : "openai",
          name: matched.name,
          apiKeyOptional
        }
      };
    }

    if (requestedId && isValidProviderId(requestedId) && !Array.isArray(settings.apiConnections)) {
      const preset = getProviderPreset(requestedId);
      const legacyKey = this.vault.get(secretKeyForProvider(requestedId))?.trim() ?? "";
      const custom = settings.providerConfigs[requestedId];
      const protocol = mapLegacyPresetProtocol(requestedId);
      const apiKeyOptional = Boolean(preset.apiKeyOptional) || protocol === "ollama";
      return {
        id: preset.id,
        name: preset.name,
        protocol,
        baseUrl: custom?.baseUrl?.trim() || preset.defaultBaseUrl,
        model: overrideModel?.trim() || custom?.model?.trim() || preset.defaultModel,
        apiKey: legacyKey,
        hasApiKey: Boolean(legacyKey),
        apiKeyOptional,
        preset: {
          id: preset.id,
          name: preset.name,
          apiKeyOptional
        }
      };
    }

    return {
      id: requestedId || "unconfigured",
      name: "API 接口",
      protocol: "openai",
      baseUrl: "https://api.openai.com/v1",
      model: overrideModel?.trim() || "",
      apiKey: "",
      hasApiKey: false,
      apiKeyOptional: false
    };
  }

  saveConnection(payload: ApiConnectionSavePayload): ApiConnectionState[] {
    const configs = [...this.ensureMigrated()];
    const name = payload.name.trim().slice(0, 64);
    if (!name) {
      throw new Error("请填写 API 接口名称。");
    }
    const baseUrl = payload.baseUrl.trim();
    if (!isValidEndpointBaseUrl(baseUrl)) {
      throw new Error(
        "接口地址无效（远程服务须使用 HTTPS，本地服务可使用 http://127.0.0.1 或 localhost，且不可包含查询参数）。"
      );
    }
    const protocol: ApiProtocolKind = isValidApiProtocolKind(payload.protocol)
      ? payload.protocol
      : "openai";
    const providedId = payload.id?.trim();
    if (providedId && !VALID_CONNECTION_ID_RE.test(providedId)) {
      throw new Error("API 接口标识格式无效。");
    }
    const id = providedId || randomUUID();
    const secretKey = secretKeyForApiConnection(id);
    const existingIdx = configs.findIndex((c) => c.id === id);
    const existingConn = existingIdx >= 0 ? configs[existingIdx] : undefined;
    const explicitKey = typeof payload.apiKey === "string" ? payload.apiKey.trim() : "";

    if (
      existingConn &&
      !payload.clearApiKey &&
      !explicitKey &&
      Boolean(this.getStoredApiKey(id)) &&
      !isSameBoundEndpoint(existingConn, protocol, baseUrl)
    ) {
      throw new Error("修改接口地址或协议后，请重新填写 API 密钥（或先清除旧密钥）。");
    }

    const enabledModels = Array.from(
      new Set(
        (payload.enabledModels ?? [])
          .filter((m): m is string => typeof m === "string" && Boolean(m.trim()))
          .map((m) => m.trim())
      )
    );
    let defaultModel = payload.defaultModel?.trim() || enabledModels[0] || "";
    if (defaultModel && !enabledModels.includes(defaultModel)) {
      enabledModels.unshift(defaultModel);
    }
    if (!defaultModel && enabledModels.length > 0) {
      defaultModel = enabledModels[0];
    }

    const apiKeyOptional = Boolean(payload.apiKeyOptional) || protocol === "ollama";
    const nextConfig: ApiConnectionConfig = {
      id,
      name,
      protocol,
      baseUrl,
      enabledModels,
      defaultModel,
      ...(apiKeyOptional ? { apiKeyOptional: true } : {})
    };

    if (existingIdx >= 0) configs[existingIdx] = nextConfig;
    else configs.push(nextConfig);

    // Persist validated configuration before mutating encrypted vault entries
    this.settingsStore.update({ apiConnections: configs });

    if (payload.clearApiKey) {
      this.vault.delete(secretKey);
      if (isValidProviderId(id)) {
        this.vault.delete(secretKeyForProvider(id));
      }
    } else if (explicitKey) {
      this.vault.set(secretKey, explicitKey);
    }

    const applyTo = payload.applyTo ?? "none";
    const targetPayload = {
      kind: "builtin-pi" as const,
      connectionId: id,
      ...(isValidProviderId(id) ? { providerId: id } : {}),
      modelId: defaultModel
    };
    if (applyTo === "assistant" || applyTo === "both") {
      this.settingsStore.setChannelTarget("assistant", targetPayload);
    }
    if (applyTo === "expansion" || applyTo === "both") {
      this.settingsStore.setChannelTarget("expansion", targetPayload);
    }

    return this.listConnections();
  }

  deleteConnection(id: string): ApiConnectionState[] {
    const cleanId = id.trim();
    const configs = this.ensureMigrated().filter((c) => c.id !== cleanId);
    const current = this.settingsStore.load();
    const fallbackConn = configs[0];
    const isTargetingDeleted = (target?: {
      kind: string;
      connectionId?: string;
      providerId?: string;
    }) =>
      target?.kind === "builtin-pi" &&
      (target.connectionId === cleanId || (!target.connectionId && target.providerId === cleanId));

    const buildFallbackTarget = () =>
      fallbackConn
        ? {
            kind: "builtin-pi" as const,
            connectionId: fallbackConn.id,
            ...(isValidProviderId(fallbackConn.id) ? { providerId: fallbackConn.id } : {}),
            modelId: fallbackConn.defaultModel || fallbackConn.enabledModels[0] || ""
          }
        : {
            kind: "builtin-pi" as const,
            modelId: ""
          };

    const nextProviderConfigs = { ...current.providerConfigs };
    if (isValidProviderId(cleanId)) {
      delete nextProviderConfigs[cleanId];
    }

    this.settingsStore.update({
      apiConnections: configs,
      providerConfigs: nextProviderConfigs,
      ...(isTargetingDeleted(current.assistantTarget)
        ? { assistantTarget: buildFallbackTarget() }
        : {}),
      ...(isTargetingDeleted(current.expansionTarget)
        ? { expansionTarget: buildFallbackTarget() }
        : {})
    });

    this.vault.delete(secretKeyForApiConnection(cleanId));
    if (isValidProviderId(cleanId)) {
      this.vault.delete(secretKeyForProvider(cleanId));
    }

    return this.listConnections();
  }

  private resolveKeyForEndpointRequest(payload: {
    id?: string;
    protocol: ApiProtocolKind;
    baseUrl: string;
    apiKey?: string;
  }): { apiKey: string; mismatchError?: string } {
    const explicitKey = payload.apiKey?.trim() ?? "";
    if (explicitKey) {
      return { apiKey: explicitKey };
    }
    const cleanId = payload.id?.trim();
    if (!cleanId) {
      return { apiKey: "" };
    }
    const saved = this.ensureMigrated().find((c) => c.id === cleanId);
    const storedKey = this.getStoredApiKey(cleanId);
    if (!saved || !storedKey) {
      return { apiKey: "" };
    }
    const protocol: ApiProtocolKind = isValidApiProtocolKind(payload.protocol)
      ? payload.protocol
      : "openai";
    if (!isSameBoundEndpoint(saved, protocol, payload.baseUrl.trim())) {
      return {
        apiKey: "",
        mismatchError: "修改接口地址或协议后，请重新填写 API 密钥后再获取模型或测试连接。"
      };
    }
    return { apiKey: storedKey };
  }

  async fetchModels(payload: {
    id?: string;
    protocol: ApiProtocolKind;
    baseUrl: string;
    apiKey?: string;
    apiKeyOptional?: boolean;
  }): Promise<ApiFetchModelsResult> {
    const resolvedKey = this.resolveKeyForEndpointRequest(payload);
    if (resolvedKey.mismatchError) {
      throw new Error(resolvedKey.mismatchError);
    }
    return fetchRemoteApiModels({
      protocol: payload.protocol,
      baseUrl: payload.baseUrl,
      apiKey: resolvedKey.apiKey,
      apiKeyOptional: payload.apiKeyOptional
    });
  }

  async testConnection(
    payload: {
      id?: string;
      name?: string;
      protocol: ApiProtocolKind;
      baseUrl: string;
      apiKey?: string;
      model?: string;
      apiKeyOptional?: boolean;
    },
    timeoutMs = 15_000
  ): Promise<ApiConnectionTestResult> {
    const resolvedKey = this.resolveKeyForEndpointRequest(payload);
    if (resolvedKey.mismatchError) {
      return {
        ok: false,
        connectionId: payload.id,
        model: payload.model?.trim() ?? "",
        latencyMs: 0,
        errorCode: "KEY_REENTRY_REQUIRED",
        message: resolvedKey.mismatchError
      };
    }
    return testRemoteApiConnection(
      {
        connectionId: payload.id,
        protocol: payload.protocol,
        baseUrl: payload.baseUrl,
        apiKey: resolvedKey.apiKey,
        model: payload.model ?? "",
        apiKeyOptional: payload.apiKeyOptional
      },
      timeoutMs
    );
  }
}

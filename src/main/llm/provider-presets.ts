import type {
  ProviderPreset,
  ProviderPresetId,
  ProviderProfileState,
  ProviderProtocol,
  ProviderSavePayload,
  ProviderTestResult
} from "../../shared/types";
import type { SecretVault } from "../secret-vault";
import type { AppSettingsStore } from "../workspace/app-settings-store";
import {
  PROVIDER_PRESETS,
  buildEndpointUrl,
  getProviderPreset,
  isValidEndpointBaseUrl,
  maskApiKey,
  secretKeyForProvider
} from "./provider-preset-catalog";

export {
  PROVIDER_PRESETS,
  buildEndpointUrl,
  getProviderPreset,
  isValidEndpointBaseUrl,
  maskApiKey,
  secretKeyForProvider
};

export interface ResolvedProviderConnection {
  preset: ProviderPreset;
  protocol: ProviderProtocol;
  baseUrl: string;
  model: string;
  apiKey: string;
  hasApiKey: boolean;
}

export class ProviderManager {
  constructor(
    private readonly vault: SecretVault,
    private readonly settingsStore: AppSettingsStore
  ) {}

  getSecretVault(): SecretVault {
    return this.vault;
  }

  listProfiles(): ProviderProfileState[] {
    const settings = this.settingsStore.load();
    return PROVIDER_PRESETS.map((preset) => {
      const custom = settings.providerConfigs[preset.id];
      const apiKey = this.vault.get(secretKeyForProvider(preset.id));
      const hasApiKey = Boolean(apiKey && apiKey.trim());
      return {
        ...preset,
        apiKeyOptional: Boolean(preset.apiKeyOptional),
        baseUrl: custom?.baseUrl?.trim() || preset.defaultBaseUrl,
        model: custom?.model?.trim() || preset.defaultModel,
        hasApiKey,
        maskedApiKey: maskApiKey(apiKey)
      };
    });
  }

  resolveConnection(
    overrideProviderId?: ProviderPresetId,
    overrideModel?: string
  ): ResolvedProviderConnection {
    const settings = this.settingsStore.load();
    const id = overrideProviderId ?? settings.activeProviderId ?? "deepseek";
    const preset = getProviderPreset(id);
    const custom = settings.providerConfigs[preset.id];
    const rawKey = this.vault.get(secretKeyForProvider(preset.id)) ?? "";
    const apiKey = rawKey.trim();
    return {
      preset,
      protocol: preset.protocol,
      baseUrl: custom?.baseUrl?.trim() || preset.defaultBaseUrl,
      model: overrideModel?.trim() || custom?.model?.trim() || preset.defaultModel,
      apiKey,
      hasApiKey: Boolean(apiKey)
    };
  }

  saveProfile(payload: ProviderSavePayload): ProviderProfileState[] {
    const preset = getProviderPreset(payload.providerId);
    const secretKey = secretKeyForProvider(preset.id);

    if (payload.clearApiKey) {
      this.vault.delete(secretKey);
    } else if (typeof payload.apiKey === "string" && payload.apiKey.trim()) {
      this.vault.set(secretKey, payload.apiKey.trim());
    }

    const current = this.settingsStore.load();
    const prevCustom = current.providerConfigs[preset.id] ?? {};
    const nextBaseUrl =
      payload.baseUrl !== undefined
        ? payload.baseUrl.trim() || preset.defaultBaseUrl
        : prevCustom.baseUrl;
    const nextModel =
      payload.model !== undefined ? payload.model.trim() || preset.defaultModel : prevCustom.model;
    const effectiveModel = nextModel?.trim() || preset.defaultModel;

    const applyTo =
      payload.applyTo ?? (payload.setActive === true ? "both" : payload.setActive === false ? "none" : "none");

    this.settingsStore.update({
      ...(payload.setActive === true ? { activeProviderId: preset.id } : {}),
      providerConfigs: {
        ...current.providerConfigs,
        [preset.id]: {
          ...(nextBaseUrl && nextBaseUrl !== preset.defaultBaseUrl ? { baseUrl: nextBaseUrl } : {}),
          ...(nextModel && nextModel !== preset.defaultModel ? { model: nextModel } : {})
        }
      }
    });

    if (applyTo === "assistant" || applyTo === "both") {
      this.settingsStore.setChannelTarget("assistant", {
        kind: "builtin-pi",
        providerId: preset.id,
        modelId: effectiveModel
      });
    }
    if (applyTo === "expansion" || applyTo === "both") {
      this.settingsStore.setChannelTarget("expansion", {
        kind: "builtin-pi",
        providerId: preset.id,
        modelId: effectiveModel
      });
    }

    if (Array.isArray(current.apiConnections)) {
      const apiConnSecretKey = `api-conn:${preset.id}:apiKey`;
      if (payload.clearApiKey) {
        this.vault.delete(apiConnSecretKey);
      } else if (typeof payload.apiKey === "string" && payload.apiKey.trim()) {
        this.vault.set(apiConnSecretKey, payload.apiKey.trim());
      }
      const nextConns = [...current.apiConnections];
      const existingIdx = nextConns.findIndex((c) => c.id === preset.id);
      const protocol =
        preset.id === "anthropic"
          ? "anthropic"
          : preset.id === "gemini"
            ? "gemini"
            : preset.id === "ollama"
              ? "ollama"
              : "openai";
      const prevModels = existingIdx >= 0 ? nextConns[existingIdx].enabledModels : [];
      const enabledModels = Array.from(new Set([effectiveModel, ...prevModels].filter(Boolean)));
      const syncedConn = {
        id: preset.id,
        name: preset.name,
        protocol,
        baseUrl: nextBaseUrl || preset.defaultBaseUrl,
        enabledModels,
        defaultModel: effectiveModel,
        ...(preset.apiKeyOptional || protocol === "ollama" ? { apiKeyOptional: true } : {})
      } as const;
      if (existingIdx >= 0) nextConns[existingIdx] = { ...syncedConn };
      else nextConns.push({ ...syncedConn });
      this.settingsStore.update({ apiConnections: nextConns });
    }

    return this.listProfiles();
  }

  async testConnection(
    payload: {
      providerId: ProviderPresetId;
      apiKey?: string;
      baseUrl?: string;
      model?: string;
    },
    timeoutMs = 15_000
  ): Promise<ProviderTestResult> {
    const started = Date.now();
    const preset = getProviderPreset(payload.providerId);
    const current = this.resolveConnection(preset.id);

    const baseUrl = payload.baseUrl?.trim() || current.baseUrl;
    const model = payload.model?.trim() || current.model;
    const explicitKey = payload.apiKey?.trim() ?? "";
    const endpointChanged =
      Boolean(payload.baseUrl?.trim()) &&
      baseUrl.replace(/\/+$/, "") !== current.baseUrl.replace(/\/+$/, "");
    if (!explicitKey && endpointChanged && current.hasApiKey) {
      return {
        ok: false,
        providerId: preset.id,
        model,
        latencyMs: Date.now() - started,
        errorCode: "KEY_REENTRY_REQUIRED",
        message: "修改接口地址后，请重新填写 API 密钥再测试连接。"
      };
    }
    const apiKey = explicitKey || current.apiKey;

    if (!isValidEndpointBaseUrl(baseUrl)) {
      return {
        ok: false,
        providerId: preset.id,
        model,
        latencyMs: Date.now() - started,
        errorCode: "INVALID_BASE_URL",
        message: "Base URL 无效（远程服务须使用 HTTPS，本地服务可使用 http://127.0.0.1 或 localhost）。"
      };
    }

    if (!preset.apiKeyOptional && !apiKey) {
      return {
        ok: false,
        providerId: preset.id,
        model,
        latencyMs: Date.now() - started,
        errorCode: "KEY_REQUIRED",
        message: `请先填写 ${preset.name} 的 API Key。`
      };
    }

    if (!model) {
      return {
        ok: false,
        providerId: preset.id,
        model,
        latencyMs: Date.now() - started,
        errorCode: "MODEL_REQUIRED",
        message: "请填写有效的模型名称。"
      };
    }

    const endpoint = buildEndpointUrl(baseUrl, preset.protocol);
    const signal = AbortSignal.timeout(timeoutMs);

    try {
      let response: Response;
      if (preset.protocol === "anthropic") {
        response = await fetch(endpoint, {
          method: "POST",
          redirect: "error",
          headers: {
            "content-type": "application/json",
            "x-api-key": apiKey,
            "anthropic-version": "2023-06-01"
          },
          body: JSON.stringify({
            model,
            max_tokens: 16,
            messages: [{ role: "user", content: "Reply OK" }]
          }),
          signal
        });
      } else {
        const isDeepSeek = new URL(baseUrl).hostname === "api.deepseek.com";
        const headers: Record<string, string> = {
          "content-type": "application/json"
        };
        if (apiKey) {
          headers.authorization = `Bearer ${apiKey}`;
        }
        response = await fetch(endpoint, {
          method: "POST",
          redirect: "error",
          headers,
          body: JSON.stringify({
            model,
            max_tokens: 16,
            stream: false,
            ...(isDeepSeek ? { thinking: { type: "disabled" } } : {}),
            messages: [{ role: "user", content: "Reply OK" }]
          }),
          signal
        });
      }

      const latencyMs = Date.now() - started;
      if (!response.ok) {
        let errDetail = "";
        try {
          const text = await response.text();
          errDetail = text.slice(0, 180);
        } catch {
          errDetail = "";
        }
        return {
          ok: false,
          providerId: preset.id,
          model,
          latencyMs,
          errorCode: `HTTP_${response.status}`,
          message:
            response.status === 401 || response.status === 403
              ? "鉴权失败（401/403），请检查 API Key 是否有效。"
              : response.status === 402
                ? "账户余额不足（HTTP 402）。"
                : `请求失败（HTTP ${response.status}）${errDetail ? `: ${errDetail}` : ""}`
        };
      }

      const data = (await response.json()) as Record<string, unknown>;
      if (preset.protocol === "anthropic") {
        const hasContent = Array.isArray(data.content);
        if (!hasContent) {
          return {
            ok: false,
            providerId: preset.id,
            model,
            latencyMs,
            errorCode: "INVALID_RESPONSE",
            message: "Anthropic 响应结构异常，请检查地址与模型名。"
          };
        }
      } else {
        const choices = data.choices;
        if (!Array.isArray(choices) || choices.length === 0) {
          return {
            ok: false,
            providerId: preset.id,
            model,
            latencyMs,
            errorCode: "INVALID_RESPONSE",
            message: "接口未返回 choices，请检查 Base URL 与模型名称。"
          };
        }
      }

      return {
        ok: true,
        providerId: preset.id,
        model,
        latencyMs,
        message: `连接成功（${model} · ${latencyMs}ms）`
      };
    } catch (err) {
      const latencyMs = Date.now() - started;
      const isTimeout = err instanceof Error && err.name === "TimeoutError";
      return {
        ok: false,
        providerId: preset.id,
        model,
        latencyMs,
        errorCode: isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
        message: isTimeout
          ? `连接超时（>${Math.round(timeoutMs / 1000)}s），请检查网络或接口地址。`
          : `连接失败：${err instanceof Error ? err.message : String(err)}`
      };
    }
  }
}

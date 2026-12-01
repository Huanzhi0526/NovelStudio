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

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: "deepseek",
    name: "DeepSeek",
    subtitle: "官方高性价比长文本与推理模型",
    protocol: "openai",
    defaultBaseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
    suggestedModels: ["deepseek-chat", "deepseek-reasoner"],
    docHint: "在 platform.deepseek.com 创建 API Key"
  },
  {
    id: "kimi",
    name: "Kimi / 月之暗面",
    subtitle: "Moonshot 长上下文中文创作友好",
    protocol: "openai",
    defaultBaseUrl: "https://api.moonshot.cn/v1",
    defaultModel: "moonshot-v1-32k",
    suggestedModels: ["moonshot-v1-8k", "moonshot-v1-32k", "moonshot-v1-128k", "kimi-k2-0711-preview"],
    docHint: "在 platform.moonshot.cn 获取 API Key"
  },
  {
    id: "siliconflow",
    name: "硅基流动 SiliconFlow",
    subtitle: "聚合 Qwen / DeepSeek 等开源高速节点",
    protocol: "openai",
    defaultBaseUrl: "https://api.siliconflow.cn/v1",
    defaultModel: "Qwen/Qwen2.5-72B-Instruct",
    suggestedModels: ["Qwen/Qwen2.5-72B-Instruct", "deepseek-ai/DeepSeek-V3", "deepseek-ai/DeepSeek-R1"],
    docHint: "在 cloud.siliconflow.cn 获取 API Key"
  },
  {
    id: "dashscope",
    name: "通义千问 DashScope",
    subtitle: "阿里云百炼 OpenAI 兼容模式",
    protocol: "openai",
    defaultBaseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultModel: "qwen-plus",
    suggestedModels: ["qwen-plus", "qwen-max", "qwen-turbo", "qwen2.5-72b-instruct"],
    docHint: "在阿里云百炼控制台创建 API Key"
  },
  {
    id: "zhipu",
    name: "智谱清言 GLM",
    subtitle: "智谱开放平台 GLM 系列大模型",
    protocol: "openai",
    defaultBaseUrl: "https://open.bigmodel.cn/api/paas/v4",
    defaultModel: "glm-4-plus",
    suggestedModels: ["glm-4-plus", "glm-4-air", "glm-4-flash"],
    docHint: "在 open.bigmodel.cn 获取 API Key"
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    subtitle: "一站式聚合 Claude / GPT / Gemini / DeepSeek",
    protocol: "openai",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "anthropic/claude-sonnet-4",
    suggestedModels: [
      "anthropic/claude-sonnet-4",
      "openai/gpt-4o",
      "deepseek/deepseek-chat",
      "google/gemini-2.5-flash"
    ],
    docHint: "在 openrouter.ai/keys 创建 API Key"
  },
  {
    id: "openai",
    name: "OpenAI",
    subtitle: "GPT-4o / o3 系列官方接口或兼容中转",
    protocol: "openai",
    defaultBaseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o",
    suggestedModels: ["gpt-4o", "gpt-4o-mini", "o3-mini"],
    docHint: "支持填写第三方 OpenAI 兼容 Base URL"
  },
  {
    id: "anthropic",
    name: "Anthropic (Claude)",
    subtitle: "Claude 原生 Messages API 协议",
    protocol: "anthropic",
    defaultBaseUrl: "https://api.anthropic.com",
    defaultModel: "claude-sonnet-4-20250514",
    suggestedModels: [
      "claude-sonnet-4-20250514",
      "claude-3-7-sonnet-20250219",
      "claude-3-5-haiku-20241022"
    ],
    docHint: "支持官方及 Anthropic 协议代理地址"
  },
  {
    id: "gemini",
    name: "Google Gemini",
    subtitle: "Gemini OpenAI 兼容端点",
    protocol: "openai",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-2.5-flash",
    suggestedModels: ["gemini-2.5-flash", "gemini-2.5-pro"],
    docHint: "在 Google AI Studio 获取 API Key"
  },
  {
    id: "ollama",
    name: "Ollama / 本地接口",
    subtitle: "本机离线模型或局域网 OpenAI 兼容服务",
    protocol: "openai",
    defaultBaseUrl: "http://127.0.0.1:11434/v1",
    defaultModel: "qwen2.5:14b",
    suggestedModels: ["qwen2.5:14b", "llama3.1:8b", "deepseek-r1:14b"],
    apiKeyOptional: true,
    docHint: "本地服务无需 API Key，确保 Ollama 已启动即可"
  }
];

const PRESET_MAP = new Map<ProviderPresetId, ProviderPreset>(
  PROVIDER_PRESETS.map((p) => [p.id, p])
);

export function getProviderPreset(id: ProviderPresetId): ProviderPreset {
  return PRESET_MAP.get(id) ?? PROVIDER_PRESETS[0];
}

export function secretKeyForProvider(id: ProviderPresetId): string {
  return `provider:${id}:apiKey`;
}

export function maskApiKey(rawKey: string | null | undefined): string | null {
  if (!rawKey) return null;
  const trimmed = rawKey.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 6) return "***";
  if (trimmed.length <= 10) return `${trimmed.slice(0, 2)}***${trimmed.slice(-2)}`;
  return `${trimmed.slice(0, 4)}***${trimmed.slice(-4)}`;
}

export function buildEndpointUrl(baseUrl: string, protocol: ProviderProtocol): string {
  const clean = baseUrl.trim().replace(/\/+$/, "");
  if (protocol === "anthropic") {
    if (clean.endsWith("/messages")) return clean;
    if (clean.endsWith("/v1")) return `${clean}/messages`;
    return `${clean}/v1/messages`;
  }
  if (clean.endsWith("/chat/completions")) return clean;
  return `${clean}/chat/completions`;
}

export function isValidEndpointBaseUrl(baseUrl: string): boolean {
  const trimmed = baseUrl.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) return false;
    if (parsed.search || parsed.hash) return false;
    if (parsed.protocol === "https:") return true;
    if (parsed.protocol === "http:") {
      const host = parsed.hostname.toLowerCase();
      if (
        host === "127.0.0.1" ||
        host === "localhost" ||
        host === "[::1]" ||
        host === "::1" ||
        host.endsWith(".local") ||
        /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) ||
        /^192\.168\.\d{1,3}\.\d{1,3}$/.test(host) ||
        /^172\.(?:1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(host)
      ) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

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

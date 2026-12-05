import type {
  ProviderPreset,
  ProviderPresetId,
  ProviderProtocol
} from "../../shared/types";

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

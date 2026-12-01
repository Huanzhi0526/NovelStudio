import type {
  Api,
  AssistantMessageEventStream,
  Model,
  OpenAICompletionsCompat,
  ProviderStreams,
  SimpleStreamOptions,
  TranscriptContext
} from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import type { StreamFn, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { ProviderPresetId, ProviderProtocol } from "../../shared/types";
import {
  isValidEndpointBaseUrl,
  type ResolvedProviderConnection
} from "./provider-presets";

const DEFAULT_CONTEXT_WINDOW = 128_000;
const DEFAULT_MAX_TOKENS = 8_192;
const KEY_OPTIONAL_PLACEHOLDER = "ollama-local";

const PI_PROVIDER_ID_MAP: Record<ProviderPresetId, string> = {
  deepseek: "deepseek",
  kimi: "moonshotai-cn",
  siliconflow: "siliconflow",
  dashscope: "dashscope",
  zhipu: "zai",
  openrouter: "openrouter",
  openai: "openai",
  anthropic: "anthropic",
  gemini: "google-openai",
  ollama: "ollama"
};

let openAiApiCache: ProviderStreams | null = null;
let anthropicApiCache: ProviderStreams | null = null;

function getOpenAiApi(): ProviderStreams {
  if (!openAiApiCache) {
    openAiApiCache = openAICompletionsApi();
  }
  return openAiApiCache;
}

function getAnthropicApi(): ProviderStreams {
  if (!anthropicApiCache) {
    anthropicApiCache = anthropicMessagesApi();
  }
  return anthropicApiCache;
}

/**
 * Normalizes user-entered or preset base URLs to match the root path expected by
 * Pi's OpenAI Completions SDK (`.../chat/completions`) and Anthropic Messages SDK (`.../v1/messages`).
 */
export function normalizePiBaseUrl(baseUrl: string, protocol: ProviderProtocol): string {
  const trimmed = baseUrl.trim();
  if (!isValidEndpointBaseUrl(trimmed)) {
    throw new Error(`模型平台 Base URL 无效: ${baseUrl}`);
  }

  let clean = trimmed.replace(/\/+$/, "");
  if (protocol === "anthropic") {
    if (clean.endsWith("/v1/messages")) {
      clean = clean.slice(0, -"/v1/messages".length);
    } else if (clean.endsWith("/messages")) {
      clean = clean.slice(0, -"/messages".length);
    }
    if (clean.endsWith("/v1")) {
      clean = clean.slice(0, -"/v1".length);
    }
    return clean;
  }

  if (clean.endsWith("/chat/completions")) {
    clean = clean.slice(0, -"/chat/completions".length);
  }
  const parsed = new URL(clean);
  if (parsed.pathname === "" || parsed.pathname === "/") {
    return `${clean}/v1`;
  }
  return clean;
}

export function isReasoningModelId(modelId: string): boolean {
  return /reasoner|deepseek-r1|\br1\b|\bqwq\b|\bo[134](?:-|$)|thinking/i.test(modelId);
}

function resolveOpenAiCompat(
  presetId: ProviderPresetId,
  normalizedBaseUrl: string
): OpenAICompletionsCompat | undefined {
  const hostname = new URL(normalizedBaseUrl).hostname.toLowerCase();
  if (presetId === "openai" && hostname === "api.openai.com") {
    return undefined;
  }

  const compat: OpenAICompletionsCompat = {
    supportsStore: false,
    supportsDeveloperRole: false,
    maxTokensField: "max_tokens",
    supportsStrictMode: false
  };

  if (presetId === "deepseek" || hostname.includes("deepseek.com")) {
    compat.thinkingFormat = "deepseek";
    compat.requiresReasoningContentOnAssistantMessages = true;
  } else if (presetId === "zhipu" || hostname.includes("bigmodel.cn")) {
    compat.thinkingFormat = "zai";
  } else if (presetId === "dashscope" || hostname.includes("dashscope.aliyuncs.com")) {
    compat.thinkingFormat = "qwen";
  } else if (presetId === "openrouter" || hostname.includes("openrouter.ai")) {
    compat.thinkingFormat = "openrouter";
  }

  return compat;
}

export interface PiResolvedModelConfig {
  model: Model<Api>;
  apiKey: string;
  thinkingLevel: ThinkingLevel;
}

/**
 * Converts a resolved Novel Studio provider connection into a Pi SDK `Model` + auth + thinking config.
 */
export function createPiModelFromConnection(
  connection: ResolvedProviderConnection
): PiResolvedModelConfig {
  if (!connection.hasApiKey && !connection.preset.apiKeyOptional) {
    throw new Error(
      `尚未配置 ${connection.preset.name} 的 API Key，请点击左下角设置图标打开向导配置后重试。`
    );
  }

  const modelId = connection.model.trim();
  if (!modelId) {
    throw new Error(`尚未配置 ${connection.preset.name} 的模型名称，请在设置中心填写后重试。`);
  }

  const normalizedBaseUrl = normalizePiBaseUrl(connection.baseUrl, connection.protocol);
  const piProvider = PI_PROVIDER_ID_MAP[connection.preset.id] ?? connection.preset.id;
  const reasoning = isReasoningModelId(modelId);
  const thinkingLevel: ThinkingLevel = reasoning ? "medium" : "off";
  const apiKey = connection.apiKey.trim() || (connection.preset.apiKeyOptional ? KEY_OPTIONAL_PLACEHOLDER : "");

  if (connection.protocol === "anthropic") {
    const model: Model<"anthropic-messages"> = {
      id: modelId,
      name: modelId,
      api: "anthropic-messages",
      provider: piProvider,
      baseUrl: normalizedBaseUrl,
      reasoning,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 200_000,
      maxTokens: DEFAULT_MAX_TOKENS
    };
    return { model, apiKey, thinkingLevel };
  }

  const model: Model<"openai-completions"> = {
    id: modelId,
    name: modelId,
    api: "openai-completions",
    provider: piProvider,
    baseUrl: normalizedBaseUrl,
    reasoning,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow:
      connection.preset.id === "kimi" || connection.preset.id === "gemini"
        ? 200_000
        : DEFAULT_CONTEXT_WINDOW,
    maxTokens: DEFAULT_MAX_TOKENS,
    compat: resolveOpenAiCompat(connection.preset.id, normalizedBaseUrl)
  };
  return { model, apiKey, thinkingLevel };
}

/**
 * Selective tree-shaking-friendly `StreamFn` supporting only OpenAI-compatible and Anthropic Messages APIs.
 * Avoids eagerly importing unused cloud SDKs (AWS Bedrock, Google Vertex, etc.).
 */
export function createPiStreamFn(): StreamFn {
  return (
    model: Model<Api>,
    context: TranscriptContext,
    options?: SimpleStreamOptions
  ): AssistantMessageEventStream => {
    if (model.api === "anthropic-messages") {
      return getAnthropicApi().streamSimple(model, context, options);
    }
    if (model.api === "openai-completions") {
      return getOpenAiApi().streamSimple(model, context, options);
    }
    throw new Error(`不支持的内置 Pi API 协议: ${String(model.api)}`);
  };
}

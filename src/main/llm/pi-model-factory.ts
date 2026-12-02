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
import type {
  ApiProtocolKind,
  ProviderPresetId,
  ProviderProtocol,
  ReasoningEffortLevel
} from "../../shared/types";
import { isValidEndpointBaseUrl } from "./provider-presets";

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
export function normalizePiBaseUrl(
  baseUrl: string,
  protocol: ApiProtocolKind | ProviderProtocol
): string {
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
  idOrProvider: string,
  normalizedBaseUrl: string,
  reasoningEffort?: ReasoningEffortLevel
): OpenAICompletionsCompat | undefined {
  const hostname = new URL(normalizedBaseUrl).hostname.toLowerCase();
  if (idOrProvider === "openai" && hostname === "api.openai.com") {
    return undefined;
  }

  const compat: OpenAICompletionsCompat = {
    supportsStore: false,
    supportsDeveloperRole: false,
    maxTokensField: "max_tokens",
    supportsStrictMode: false
  };

  if (idOrProvider === "deepseek" || hostname.includes("deepseek.com")) {
    compat.thinkingFormat = "deepseek";
    compat.requiresReasoningContentOnAssistantMessages = true;
  } else if (idOrProvider === "zhipu" || hostname.includes("bigmodel.cn")) {
    compat.thinkingFormat = "zai";
  } else if (idOrProvider === "dashscope" || hostname.includes("dashscope.aliyuncs.com")) {
    compat.thinkingFormat = "qwen";
  } else if (idOrProvider === "openrouter" || hostname.includes("openrouter.ai")) {
    compat.thinkingFormat = "openrouter";
  } else if (reasoningEffort && reasoningEffort !== "default") {
    compat.supportsReasoningEffort = true;
  }

  return compat;
}

function isAdaptiveAnthropicModel(modelId: string): boolean {
  return /claude-(?:opus|sonnet|haiku)-(?:4[.-][5-9]|[5-9])/i.test(modelId);
}

function resolveThinkingLevelMap(
  api: "openai-completions" | "anthropic-messages",
  idOrProvider: string,
  normalizedBaseUrl: string,
  modelId: string,
  reasoningEffort?: ReasoningEffortLevel
): Model<Api>["thinkingLevelMap"] {
  const hostname = new URL(normalizedBaseUrl).hostname.toLowerCase();
  if (api === "anthropic-messages") {
    if (isAdaptiveAnthropicModel(modelId)) {
      return {
        low: "low",
        medium: "medium",
        high: "high",
        xhigh: "xhigh",
        max: "max"
      };
    }
    return {
      xhigh: "high",
      max: "max"
    };
  }

  if (idOrProvider === "deepseek" || hostname.includes("deepseek.com")) {
    return {
      xhigh: "high",
      max: "high"
    };
  }
  if (idOrProvider === "openrouter" || hostname.includes("openrouter.ai")) {
    return {
      off: "none",
      low: "low",
      medium: "medium",
      high: "high",
      xhigh: "xhigh",
      max: "xhigh"
    };
  }
  if (
    idOrProvider === "openai" ||
    hostname === "api.openai.com" ||
    (reasoningEffort && reasoningEffort !== "default")
  ) {
    return {
      off: reasoningEffort === "off" ? "none" : undefined,
      low: "low",
      medium: "medium",
      high: "high",
      xhigh: "xhigh",
      max: "xhigh"
    };
  }
  return undefined;
}

export interface PiModelConnectionInput {
  id?: string;
  name?: string;
  preset?: {
    id: ProviderPresetId;
    name: string;
    apiKeyOptional?: boolean;
  };
  protocol: ApiProtocolKind | ProviderProtocol;
  baseUrl: string;
  model: string;
  apiKey: string;
  hasApiKey: boolean;
  apiKeyOptional?: boolean;
}

export interface PiResolvedModelConfig {
  model: Model<Api>;
  apiKey: string;
  thinkingLevel: ThinkingLevel;
}

export function resolvePiThinkingLevel(
  modelId: string,
  reasoningEffort?: ReasoningEffortLevel
): { reasoning: boolean; thinkingLevel: ThinkingLevel } {
  if (reasoningEffort && reasoningEffort !== "default") {
    if (reasoningEffort === "off") {
      // Keep model.reasoning=true so Pi SDK emits explicit thinking-disable switches
      // (e.g. DeepSeek thinking:{type:"disabled"}, Qwen enable_thinking:false, Anthropic thinking:{type:"disabled"})
      return { reasoning: true, thinkingLevel: "off" };
    }
    if (reasoningEffort === "ultra") {
      return { reasoning: true, thinkingLevel: "max" };
    }
    return { reasoning: true, thinkingLevel: reasoningEffort };
  }
  const reasoning = isReasoningModelId(modelId);
  return {
    reasoning,
    thinkingLevel: reasoning ? "medium" : "off"
  };
}

/**
 * Converts a resolved Novel Studio API / provider connection into a Pi SDK `Model` + auth + thinking config.
 */
export function createPiModelFromConnection(
  connection: PiModelConnectionInput,
  reasoningEffort?: ReasoningEffortLevel
): PiResolvedModelConfig {
  const connId = connection.id || connection.preset?.id || "custom";
  const displayName = connection.name || connection.preset?.name || "API 接口";
  const apiKeyOptional =
    Boolean(connection.apiKeyOptional ?? connection.preset?.apiKeyOptional) ||
    connection.protocol === "ollama";

  if (!connection.hasApiKey && !apiKeyOptional) {
    throw new Error(
      `尚未配置 ${displayName} 的 API 密钥，请在「设置 → API 接口」填写后重试。`
    );
  }

  const modelId = connection.model.trim();
  if (!modelId) {
    throw new Error(`尚未配置 ${displayName} 的模型名称，请在设置中心填写后重试。`);
  }

  const normalizedBaseUrl = normalizePiBaseUrl(connection.baseUrl, connection.protocol);
  const mappedPresetProvider =
    connId in PI_PROVIDER_ID_MAP ? PI_PROVIDER_ID_MAP[connId as ProviderPresetId] : undefined;
  const piProvider =
    mappedPresetProvider ??
    (connection.protocol === "gemini"
      ? "google-openai"
      : connection.protocol === "ollama"
        ? "ollama"
        : connection.protocol === "anthropic"
          ? "anthropic"
          : "openai");
  const { reasoning, thinkingLevel } = resolvePiThinkingLevel(modelId, reasoningEffort);
  const apiKey = connection.apiKey.trim() || (apiKeyOptional ? KEY_OPTIONAL_PLACEHOLDER : "");

  if (connection.protocol === "anthropic") {
    const adaptive = isAdaptiveAnthropicModel(modelId);
    const thinkingLevelMap = resolveThinkingLevelMap(
      "anthropic-messages",
      connId,
      normalizedBaseUrl,
      modelId,
      reasoningEffort
    );
    const model: Model<"anthropic-messages"> = {
      id: modelId,
      name: modelId,
      api: "anthropic-messages",
      provider: piProvider,
      baseUrl: normalizedBaseUrl,
      reasoning,
      ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
      ...(adaptive ? { compat: { forceAdaptiveThinking: true } } : {}),
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 200_000,
      maxTokens: DEFAULT_MAX_TOKENS
    };
    return { model, apiKey, thinkingLevel };
  }

  const thinkingLevelMap = resolveThinkingLevelMap(
    "openai-completions",
    connId,
    normalizedBaseUrl,
    modelId,
    reasoningEffort
  );
  const model: Model<"openai-completions"> = {
    id: modelId,
    name: modelId,
    api: "openai-completions",
    provider: piProvider,
    baseUrl: normalizedBaseUrl,
    reasoning,
    ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow:
      connId === "kimi" || connId === "gemini" || connection.protocol === "gemini"
        ? 200_000
        : DEFAULT_CONTEXT_WINDOW,
    maxTokens: DEFAULT_MAX_TOKENS,
    compat: resolveOpenAiCompat(connId, normalizedBaseUrl, reasoningEffort)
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

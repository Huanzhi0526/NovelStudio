import type {
  ApiConnectionTestResult,
  ApiFetchModelsResult,
  ApiProtocolKind
} from "../../shared/types";
import { isValidApiProtocolKind } from "../workspace/settings-migration";
import { normalizePiBaseUrl } from "./pi-model-factory";
import { isValidEndpointBaseUrl } from "./provider-presets";

const FETCH_MODELS_TIMEOUT_MS = 12_000;

export function extractModelIdsFromResponse(json: unknown, protocol: ApiProtocolKind): string[] {
  if (!json || typeof json !== "object") return [];
  const rec = json as Record<string, unknown>;
  const rawList = Array.isArray(rec.data)
    ? rec.data
    : Array.isArray(rec.models)
      ? rec.models
      : Array.isArray(json)
        ? json
        : [];

  const ids = new Set<string>();
  for (const item of rawList) {
    if (typeof item === "string" && item.trim()) {
      ids.add(item.trim());
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const candidate =
      (typeof obj.id === "string" && obj.id.trim()) ||
      (protocol === "ollama" && typeof obj.name === "string" && obj.name.trim()) ||
      (protocol === "ollama" && typeof obj.model === "string" && obj.model.trim()) ||
      (protocol === "gemini" && typeof obj.name === "string" && obj.name.trim()) ||
      "";
    if (candidate) {
      ids.add(candidate);
    }
  }
  return Array.from(ids).sort((a, b) => a.localeCompare(b));
}

export function buildModelsEndpointUrl(baseUrl: string, protocol: ApiProtocolKind): string {
  if (protocol === "anthropic") {
    const root = normalizePiBaseUrl(baseUrl, "anthropic");
    return `${root}/v1/models`;
  }
  const normalized = normalizePiBaseUrl(baseUrl, protocol);
  return normalized.endsWith("/models") ? normalized : `${normalized}/models`;
}

export function buildChatTestEndpointUrl(baseUrl: string, protocol: ApiProtocolKind): string {
  if (protocol === "anthropic") {
    const root = normalizePiBaseUrl(baseUrl, "anthropic");
    return `${root}/v1/messages`;
  }
  const normalized = normalizePiBaseUrl(baseUrl, protocol);
  return `${normalized}/chat/completions`;
}

async function requestModelsJson(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal
): Promise<unknown> {
  const response = await fetch(url, { method: "GET", headers, signal });
  if (!response.ok) {
    let detail = "";
    try {
      detail = (await response.text()).slice(0, 160);
    } catch {
      detail = "";
    }
    if (response.status === 401 || response.status === 403) {
      throw new Error("鉴权失败（401/403），请检查 API 密钥是否有效。");
    }
    if (response.status === 404) {
      throw new Error("服务端未提供模型列表接口（HTTP 404），请在下方手动添加模型名称。");
    }
    throw new Error(`获取模型列表失败（HTTP ${response.status}）${detail ? `: ${detail}` : ""}`);
  }
  return response.json();
}

export async function fetchRemoteApiModels(params: {
  protocol: ApiProtocolKind;
  baseUrl: string;
  apiKey: string;
  apiKeyOptional?: boolean;
}): Promise<ApiFetchModelsResult> {
  const baseUrl = params.baseUrl.trim();
  if (!isValidEndpointBaseUrl(baseUrl)) {
    throw new Error(
      "接口地址无效（远程服务须使用 HTTPS，本地服务可使用 http://127.0.0.1 或 localhost）。"
    );
  }

  const protocol: ApiProtocolKind = isValidApiProtocolKind(params.protocol)
    ? params.protocol
    : "openai";
  const apiKeyOptional = Boolean(params.apiKeyOptional) || protocol === "ollama";
  if (!apiKeyOptional && !params.apiKey) {
    throw new Error("请先填写 API 密钥后再获取模型列表。");
  }

  const signal = AbortSignal.timeout(FETCH_MODELS_TIMEOUT_MS);

  try {
    if (protocol === "anthropic") {
      const url = buildModelsEndpointUrl(baseUrl, "anthropic");
      const json = await requestModelsJson(
        url,
        {
          "x-api-key": params.apiKey,
          "anthropic-version": "2023-06-01"
        },
        signal
      );
      const models = extractModelIdsFromResponse(json, "anthropic");
      return {
        models,
        message:
          models.length > 0
            ? `已获取 ${models.length} 个模型`
            : "服务端返回的模型列表为空，可手动输入模型名称。"
      };
    }

    if (protocol === "ollama") {
      const headers: Record<string, string> = {};
      if (params.apiKey) headers.authorization = `Bearer ${params.apiKey}`;

      try {
        const primaryUrl = buildModelsEndpointUrl(baseUrl, "ollama");
        const json = await requestModelsJson(primaryUrl, headers, signal);
        const models = extractModelIdsFromResponse(json, "ollama");
        if (models.length > 0) {
          return { models, message: `已获取 ${models.length} 个本地模型` };
        }
      } catch {
        // Fall back to native Ollama /api/tags endpoint
      }

      const origin = new URL(baseUrl).origin;
      const tagsJson = await requestModelsJson(`${origin}/api/tags`, headers, signal);
      const models = extractModelIdsFromResponse(tagsJson, "ollama");
      return {
        models,
        message:
          models.length > 0
            ? `已获取 ${models.length} 个本地模型`
            : "未检测到已拉取的本地模型，可先运行 ollama pull 或手动填写。"
      };
    }

    const url = buildModelsEndpointUrl(baseUrl, protocol);
    const headers: Record<string, string> = {};
    if (params.apiKey) headers.authorization = `Bearer ${params.apiKey}`;
    const json = await requestModelsJson(url, headers, signal);
    const models = extractModelIdsFromResponse(json, protocol);
    return {
      models,
      message:
        models.length > 0
          ? `已获取 ${models.length} 个模型`
          : "服务端返回的模型列表为空，可手动输入模型名称。"
    };
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError") {
      throw new Error("获取模型列表超时（>12s），请检查网络或接口地址。");
    }
    if (err instanceof Error) throw err;
    throw new Error(`获取模型列表失败：${String(err)}`);
  }
}

export async function testRemoteApiConnection(
  params: {
    connectionId?: string;
    protocol: ApiProtocolKind;
    baseUrl: string;
    apiKey: string;
    model: string;
    apiKeyOptional?: boolean;
  },
  timeoutMs = 15_000
): Promise<ApiConnectionTestResult> {
  const started = Date.now();
  const protocol: ApiProtocolKind = isValidApiProtocolKind(params.protocol)
    ? params.protocol
    : "openai";
  const baseUrl = params.baseUrl.trim();
  const model = params.model.trim();
  const apiKey = params.apiKey.trim();
  const apiKeyOptional = Boolean(params.apiKeyOptional) || protocol === "ollama";

  if (!isValidEndpointBaseUrl(baseUrl)) {
    return {
      ok: false,
      connectionId: params.connectionId,
      model,
      latencyMs: Date.now() - started,
      errorCode: "INVALID_BASE_URL",
      message:
        "接口地址无效（远程服务须使用 HTTPS，本地服务可使用 http://127.0.0.1 或 localhost）。"
    };
  }

  if (!apiKeyOptional && !apiKey) {
    return {
      ok: false,
      connectionId: params.connectionId,
      model,
      latencyMs: Date.now() - started,
      errorCode: "KEY_REQUIRED",
      message: "请先填写 API 密钥。"
    };
  }

  if (!model) {
    return {
      ok: false,
      connectionId: params.connectionId,
      model,
      latencyMs: Date.now() - started,
      errorCode: "MODEL_REQUIRED",
      message: "请先选择或输入至少一个默认模型。"
    };
  }

  const endpoint = buildChatTestEndpointUrl(baseUrl, protocol);
  const signal = AbortSignal.timeout(timeoutMs);

  try {
    let response: Response;
    if (protocol === "anthropic") {
      response = await fetch(endpoint, {
        method: "POST",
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
        errDetail = (await response.text()).slice(0, 180);
      } catch {
        errDetail = "";
      }
      return {
        ok: false,
        connectionId: params.connectionId,
        model,
        latencyMs,
        errorCode: `HTTP_${response.status}`,
        message:
          response.status === 401 || response.status === 403
            ? "鉴权失败（401/403），请检查 API 密钥是否有效。"
            : response.status === 402
              ? "账户余额不足（HTTP 402）。"
              : `请求失败（HTTP ${response.status}）${errDetail ? `: ${errDetail}` : ""}`
      };
    }

    const data = (await response.json()) as Record<string, unknown>;
    if (protocol === "anthropic") {
      if (!Array.isArray(data.content)) {
        return {
          ok: false,
          connectionId: params.connectionId,
          model,
          latencyMs,
          errorCode: "INVALID_RESPONSE",
          message: "Anthropic 响应结构异常，请检查地址与模型名称。"
        };
      }
    } else if (!Array.isArray(data.choices) || data.choices.length === 0) {
      return {
        ok: false,
        connectionId: params.connectionId,
        model,
        latencyMs,
        errorCode: "INVALID_RESPONSE",
        message: "接口未返回有效回复，请检查接口地址与模型名称。"
      };
    }

    return {
      ok: true,
      connectionId: params.connectionId,
      model,
      latencyMs,
      message: `连接成功（${model} · ${latencyMs}ms）`
    };
  } catch (err) {
    const latencyMs = Date.now() - started;
    const isTimeout = err instanceof Error && err.name === "TimeoutError";
    return {
      ok: false,
      connectionId: params.connectionId,
      model,
      latencyMs,
      errorCode: isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
      message: isTimeout
        ? `连接超时（>${Math.round(timeoutMs / 1000)}s），请检查网络或接口地址。`
        : `连接失败：${err instanceof Error ? err.message : String(err)}`
    };
  }
}

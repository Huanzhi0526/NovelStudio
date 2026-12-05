import type {
  ApiConnectionConfig,
  ApiConnectionTestResult,
  ApiFetchModelsResult,
  ApiProtocolKind,
  ProviderPresetId
} from "../../shared/types";
import { isValidApiProtocolKind } from "../workspace/settings-migration";
import { fetchRemoteApiModels, testRemoteApiConnection } from "./api-connection-http";
import { normalizePiBaseUrl } from "./pi-model-factory";

export function secretKeyForApiConnection(id: string): string {
  return `api-conn:${id}:apiKey`;
}

export function mapLegacyPresetProtocol(id: ProviderPresetId): ApiProtocolKind {
  if (id === "anthropic") return "anthropic";
  if (id === "gemini") return "gemini";
  if (id === "ollama") return "ollama";
  return "openai";
}

export function isSameBoundEndpoint(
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

export interface ConnectionKeyLookup {
  ensureMigrated(): ApiConnectionConfig[];
  getStoredApiKey(id: string): string;
}

export function resolveKeyForEndpointRequest(
  lookup: ConnectionKeyLookup,
  payload: {
    id?: string;
    protocol: ApiProtocolKind;
    baseUrl: string;
    apiKey?: string;
  }
): { apiKey: string; mismatchError?: string } {
  const explicitKey = payload.apiKey?.trim() ?? "";
  if (explicitKey) {
    return { apiKey: explicitKey };
  }
  const cleanId = payload.id?.trim();
  if (!cleanId) {
    return { apiKey: "" };
  }
  const saved = lookup.ensureMigrated().find((c) => c.id === cleanId);
  const storedKey = lookup.getStoredApiKey(cleanId);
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

export async function probeFetchConnectionModels(
  lookup: ConnectionKeyLookup,
  payload: {
    id?: string;
    protocol: ApiProtocolKind;
    baseUrl: string;
    apiKey?: string;
    apiKeyOptional?: boolean;
  }
): Promise<ApiFetchModelsResult> {
  const resolvedKey = resolveKeyForEndpointRequest(lookup, payload);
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

export async function probeTestConnection(
  lookup: ConnectionKeyLookup,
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
  const resolvedKey = resolveKeyForEndpointRequest(lookup, payload);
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

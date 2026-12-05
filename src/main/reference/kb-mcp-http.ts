import type { KbConnectorConfig, KbDiscoveredTool } from "../../shared/types";
import {
  assertResolvedEndpointSafe,
  buildAuthHeader,
  combineAbortSignal,
  readBoundedResponseText,
  validateExternalKbUrl
} from "./kb-http-api-client";
import {
  EXTERNAL_KB_MAX_RESPONSE_BYTES,
  type ExternalToolCandidate,
  formatMcpCallResult,
  isAllowedExternalKbTool,
  redactKnownSecret,
  wrapKbExternalData
} from "./kb-mcp-stdio";

function isMatchingRpcResponse(
  parsed: Record<string, unknown>,
  expectedId: number | string | undefined
): boolean {
  if (expectedId === undefined) return true;
  return parsed.id === expectedId && ("result" in parsed || "error" in parsed);
}

function parseJsonOrSsePayload(
  rawText: string,
  contentType: string | null,
  expectedId?: number | string
): Record<string, unknown> {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error("外部 MCP 服务返回空响应");
  }
  if (contentType?.toLowerCase().includes("text/event-stream") || trimmed.startsWith("data:")) {
    const lines = trimmed.split(/\r?\n/);
    let lastJson: Record<string, unknown> | null = null;
    for (const line of lines) {
      const match = /^data:\s*(.+)$/.exec(line.trim());
      if (!match || match[1] === "[DONE]") continue;
      try {
        const parsed = JSON.parse(match[1]) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const rec = parsed as Record<string, unknown>;
          if (isMatchingRpcResponse(rec, expectedId)) {
            return rec;
          }
          lastJson = rec;
        }
      } catch {
        // ignore non-json SSE keepalive
      }
    }
    if (lastJson) return lastJson;
  }
  const parsed = JSON.parse(trimmed) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("外部 MCP 响应格式不是有效的 JSON 对象");
  }
  return parsed as Record<string, unknown>;
}

async function readJsonOrSseRpcResponse(
  res: Response,
  expectedId: number | string | undefined,
  maxBytes = EXTERNAL_KB_MAX_RESPONSE_BYTES
): Promise<Record<string, unknown> | null> {
  const contentType = res.headers.get("content-type")?.toLowerCase() ?? "";
  if (contentType.includes("text/event-stream") && res.body) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let total = 0;
    let buf = "";
    let lastJson: Record<string, unknown> | null = null;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          break;
        }
        buf += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          const match = /^data:\s*(.+)$/.exec(line);
          if (!match || match[1] === "[DONE]") continue;
          try {
            const parsed = JSON.parse(match[1]) as unknown;
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              const rec = parsed as Record<string, unknown>;
              lastJson = rec;
              if (isMatchingRpcResponse(rec, expectedId)) {
                await reader.cancel().catch(() => {});
                return rec;
              }
            }
          } catch {
            // ignore non-json SSE keepalive
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
    return lastJson;
  }

  const bodyText = await readBoundedResponseText(res, maxBytes);
  if (!bodyText.trim()) return null;
  return parseJsonOrSsePayload(bodyText, res.headers.get("content-type"), expectedId);
}

async function runHttpJsonRpc(
  endpointUrl: string,
  headers: Record<string, string>,
  payload: Record<string, unknown>,
  signal: AbortSignal,
  authToken?: string | null
): Promise<{ json: Record<string, unknown> | null; sessionId: string | null }> {
  let res: Response;
  try {
    res = await fetch(endpointUrl, {
      method: "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...headers
      },
      body: JSON.stringify(payload),
      signal
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    throw new Error(`外部 MCP HTTP 请求异常：${redactKnownSecret(rawMsg, authToken).slice(0, 180)}`);
  }
  const nextSessionId = res.headers.get("mcp-session-id") ?? res.headers.get("Mcp-Session-Id");
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`外部 MCP HTTP 请求失败（HTTP ${res.status}）`);
  }
  if (res.status === 202 || res.status === 204) {
    return { json: null, sessionId: nextSessionId };
  }
  const expectedId =
    typeof payload.id === "number" || typeof payload.id === "string" ? payload.id : undefined;
  return {
    json: await readJsonOrSseRpcResponse(res, expectedId),
    sessionId: nextSessionId
  };
}

function assertNoRpcError(
  json: Record<string, unknown> | null,
  fallbackMessage: string,
  authToken?: string | null
): void {
  const err = json?.error as { message?: unknown } | undefined;
  if (!err) return;
  const safeErr =
    typeof err.message === "string"
      ? redactKnownSecret(err.message, authToken).slice(0, 160)
      : fallbackMessage;
  throw new Error(safeErr);
}

async function initializeMcpHttpSession(
  connector: KbConnectorConfig,
  options: { authToken?: string | null; signal?: AbortSignal }
): Promise<{
  endpointUrl: string;
  sessionHeaders: Record<string, string>;
  reqSignal: AbortSignal;
}> {
  const parsedUrl = validateExternalKbUrl(connector.endpointUrl ?? "");
  await assertResolvedEndpointSafe(parsedUrl);
  const authHeaders = buildAuthHeader(connector, options.authToken);
  const reqSignal = combineAbortSignal(options.signal);
  const endpointUrl = parsedUrl.toString();

  const initRes = await runHttpJsonRpc(
    endpointUrl,
    authHeaders,
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "centaurea-kb-client", version: "0.4.0" }
      }
    },
    reqSignal,
    options.authToken
  );
  assertNoRpcError(initRes.json, "MCP initialize 失败", options.authToken);

  const sessionHeaders: Record<string, string> = {
    ...authHeaders,
    ...(initRes.sessionId ? { "Mcp-Session-Id": initRes.sessionId } : {})
  };
  await runHttpJsonRpc(
    endpointUrl,
    sessionHeaders,
    { jsonrpc: "2.0", method: "notifications/initialized" },
    reqSignal,
    options.authToken
  ).catch(() => {});

  return { endpointUrl, sessionHeaders, reqSignal };
}

async function fetchMcpHttpToolList(
  endpointUrl: string,
  sessionHeaders: Record<string, string>,
  reqSignal: AbortSignal,
  authToken?: string | null
): Promise<ExternalToolCandidate[]> {
  const listRes = await runHttpJsonRpc(
    endpointUrl,
    sessionHeaders,
    { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    reqSignal,
    authToken
  );
  assertNoRpcError(listRes.json, "MCP tools/list 失败", authToken);
  const resultObj = listRes.json?.result as { tools?: ExternalToolCandidate[] } | undefined;
  return Array.isArray(resultObj?.tools) ? resultObj.tools : [];
}

export async function listMcpHttpTools(
  connector: KbConnectorConfig,
  options: { authToken?: string | null; signal?: AbortSignal }
): Promise<KbDiscoveredTool[]> {
  const { endpointUrl, sessionHeaders, reqSignal } = await initializeMcpHttpSession(connector, options);
  const list = await fetchMcpHttpToolList(endpointUrl, sessionHeaders, reqSignal, options.authToken);
  return list
    .filter((t) => isAllowedExternalKbTool(t))
    .map((t) => ({
      name: redactKnownSecret(String(t.name), options.authToken),
      ...(typeof t.description === "string" && t.description.trim()
        ? { description: redactKnownSecret(t.description.trim(), options.authToken).slice(0, 240) }
        : {})
    }));
}

export async function queryMcpHttpTool(
  connector: KbConnectorConfig,
  requestedTool: string,
  toolArgs: Record<string, unknown>,
  options: { authToken?: string | null; signal?: AbortSignal }
): Promise<string> {
  const { endpointUrl, sessionHeaders, reqSignal } = await initializeMcpHttpSession(connector, options);
  const toolsList = await fetchMcpHttpToolList(endpointUrl, sessionHeaders, reqSignal, options.authToken);
  const matched = toolsList.find((t) => t.name === requestedTool);
  if (!matched) {
    throw new Error(`外部 MCP HTTP 服务中不存在工具: ${requestedTool}`);
  }
  if (!isAllowedExternalKbTool(matched)) {
    throw new Error(`安全策略已拦截非只读工具调用: ${requestedTool}`);
  }

  const callRes = await runHttpJsonRpc(
    endpointUrl,
    sessionHeaders,
    {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: requestedTool, arguments: toolArgs }
    },
    reqSignal,
    options.authToken
  );
  assertNoRpcError(callRes.json, "外部 MCP 工具调用失败", options.authToken);

  const safeResultText = redactKnownSecret(formatMcpCallResult(callRes.json?.result), options.authToken);
  return wrapKbExternalData(`mcp-http:${connector.name}:${requestedTool}`, safeResultText);
}

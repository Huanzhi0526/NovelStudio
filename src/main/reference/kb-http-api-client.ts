import { lookup as dnsLookup } from "node:dns/promises";
import type { KbConnectorConfig } from "../../shared/types";
import {
  EXTERNAL_KB_MAX_RESPONSE_BYTES,
  EXTERNAL_KB_TIMEOUT_MS,
  redactKnownSecret,
  wrapKbExternalData
} from "./kb-mcp-stdio";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const BLOCKED_METADATA_HOSTS = new Set([
  "169.254.169.254",
  "metadata.google.internal",
  "metadata.goog",
  "100.100.100.200",
  "fd00:ec2::254",
  "[fd00:ec2::254]"
]);

function extractMappedIpv4FromIpv6(lowerHost: string): string | null {
  const dottedMatch = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i.exec(lowerHost);
  if (dottedMatch) return dottedMatch[1];
  const hexMatch = /^(?:0*:){0,5}ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(lowerHost);
  if (!hexMatch) return null;
  const hi = parseInt(hexMatch[1], 16);
  const lo = parseInt(hexMatch[2], 16);
  if (!Number.isFinite(hi) || !Number.isFinite(lo)) return null;
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function isLinkLocalOrMetadataHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!lower) return true;
  if (BLOCKED_METADATA_HOSTS.has(lower) || BLOCKED_METADATA_HOSTS.has(`[${lower}]`)) {
    return true;
  }
  if (lower === "0.0.0.0" || lower === "::" || lower === "0:0:0:0:0:0:0:0") return true;
  if (/^169\.254\.\d+\.\d+$/.test(lower)) return true;
  if (/^0\.\d+\.\d+\.\d+$/.test(lower)) return true;
  if (/^fe[89ab][0-9a-f]:/i.test(lower)) return true;
  const mappedV4 = extractMappedIpv4FromIpv6(lower);
  if (mappedV4) {
    if (
      BLOCKED_METADATA_HOSTS.has(mappedV4) ||
      /^169\.254\.\d+\.\d+$/.test(mappedV4) ||
      /^0\.\d+\.\d+\.\d+$/.test(mappedV4)
    ) {
      return true;
    }
  }
  return false;
}

export async function assertResolvedEndpointSafe(parsedUrl: URL): Promise<void> {
  const host = parsedUrl.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (LOOPBACK_HOSTS.has(host) || LOOPBACK_HOSTS.has(`[${host}]`)) {
    return;
  }
  let records: Array<{ address: string }>;
  try {
    records = await dnsLookup(host, { all: true });
  } catch {
    // Allow fetch to surface concrete DNS/network error
    return;
  }
  for (const rec of records) {
    if (isLinkLocalOrMetadataHost(rec.address)) {
      throw new Error(`出于安全原因禁止连接到元数据或链路本地地址 (${rec.address})`);
    }
  }
}

/**
 * Validates external KB endpoints:
 * - Allows `https://` (excluding link-local/cloud metadata hosts)
 * - Allows loopback `http://127.0.0.1`, `http://localhost`, `http://[::1]`
 * - Rejects `file://`, `ftp://`, metadata IPs, embedded credentials, and non-loopback `http://`
 */
export function validateExternalKbUrl(urlStr: string): URL {
  if (typeof urlStr !== "string" || !urlStr.trim() || urlStr.includes("\0")) {
    throw new Error("外部知识库服务地址无效");
  }
  const trimmed = urlStr.trim();
  if (trimmed.length > 2048) {
    throw new Error("外部知识库服务地址过长");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("外部知识库服务地址格式不合法");
  }

  if (parsed.username || parsed.password) {
    throw new Error("外部服务地址不允许内嵌用户名或密码，请使用加密 Token 字段配置鉴权");
  }

  const host = parsed.hostname.toLowerCase();
  if (!host) {
    throw new Error("外部服务地址缺少主机名");
  }
  if (isLinkLocalOrMetadataHost(host)) {
    throw new Error(`出于安全原因禁止访问元数据或链路本地地址: ${host}`);
  }

  if (parsed.protocol === "https:") {
    return parsed;
  }
  if (parsed.protocol === "http:") {
    if (!LOOPBACK_HOSTS.has(host)) {
      throw new Error(
        "出于安全原因，远程服务必须使用 https://，仅本机环回（127.0.0.1 / localhost / [::1]）允许 http://"
      );
    }
    return parsed;
  }

  throw new Error(`不支持的外部知识库协议: ${parsed.protocol}（仅允许 https:// 或本机环回 http://）`);
}

export function buildAuthHeader(
  connector: Pick<KbConnectorConfig, "authHeaderName">,
  authToken?: string | null
): Record<string, string> {
  const token = typeof authToken === "string" ? authToken.trim() : "";
  if (!token) return {};
  const headerName =
    typeof connector.authHeaderName === "string" && connector.authHeaderName.trim()
      ? connector.authHeaderName.trim()
      : "Authorization";
  if (/[\r\n\0:]/.test(headerName)) {
    throw new Error("自定义鉴权请求头名称格式不合法");
  }
  if (
    headerName.toLowerCase() === "authorization" &&
    !/^(bearer|basic|token|apikey)\s+/i.test(token)
  ) {
    return { [headerName]: `Bearer ${token}` };
  }
  return { [headerName]: token };
}

export async function readBoundedResponseText(
  res: Response,
  maxBytes = EXTERNAL_KB_MAX_RESPONSE_BYTES
): Promise<string> {
  if (!res.body) {
    const text = await res.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      return Buffer.from(text, "utf8").subarray(0, maxBytes).toString("utf8");
    }
    return text;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      if (total + value.byteLength > maxBytes) {
        const allow = Math.max(0, maxBytes - total);
        if (allow > 0) chunks.push(value.subarray(0, allow));
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8");
}

export function combineAbortSignal(
  signal?: AbortSignal,
  timeoutMs = EXTERNAL_KB_TIMEOUT_MS
): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
}

const QUERY_PLACEHOLDER = "{{query}}";

function renderJsonQueryTemplate(template: string, query: string): string {
  const jsonQuoted = JSON.stringify(query);
  const escapedInner = jsonQuoted.slice(1, -1);
  const chunks: string[] = [];
  let inString = false;
  let escaped = false;
  let i = 0;

  while (i < template.length) {
    if (!escaped && template.startsWith(QUERY_PLACEHOLDER, i)) {
      chunks.push(inString ? escapedInner : jsonQuoted);
      i += QUERY_PLACEHOLDER.length;
      continue;
    }
    const ch = template[i];
    chunks.push(ch);
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
    } else if (ch === '"') {
      inString = true;
    }
    i += 1;
  }

  const rendered = chunks.join("");
  try {
    JSON.parse(rendered);
  } catch {
    throw new Error("HTTP 知识库请求体 JSON 模板渲染后不是合法 JSON");
  }
  return rendered;
}

export function buildHttpApiBody(connector: KbConnectorConfig, query: string): string {
  const template = connector.bodyTemplateJson?.trim();
  if (!template) {
    return JSON.stringify({ query });
  }
  if (template.includes(QUERY_PLACEHOLDER)) {
    return renderJsonQueryTemplate(template, query);
  }
  try {
    const parsed = JSON.parse(template) as Record<string, unknown>;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const paramKey = connector.queryParamName?.trim() || "query";
      return JSON.stringify({ ...parsed, [paramKey]: query });
    }
  } catch {
    // fallback below
  }
  return JSON.stringify({ query });
}

export async function queryHttpApiConnector(
  connector: KbConnectorConfig,
  params: {
    query?: string;
    arguments?: Record<string, unknown>;
    authToken?: string | null;
    signal?: AbortSignal;
  }
): Promise<string> {
  const parsedUrl = validateExternalKbUrl(connector.endpointUrl ?? "");
  await assertResolvedEndpointSafe(parsedUrl);
  const query = String(params.query ?? params.arguments?.query ?? "").trim();
  if (!query) {
    throw new Error("调用 HTTP 知识库检索接口时必须提供 query 检索词");
  }
  const method = connector.method === "POST" ? "POST" : "GET";
  const authHeaders = buildAuthHeader(connector, params.authToken);
  const reqSignal = combineAbortSignal(params.signal);

  let targetUrl = parsedUrl.toString();
  let body: string | undefined;
  const headers: Record<string, string> = {
    Accept: "application/json, text/plain;q=0.9",
    ...authHeaders
  };
  if (method === "GET") {
    const u = new URL(targetUrl);
    u.searchParams.set(connector.queryParamName?.trim() || "query", query);
    targetUrl = u.toString();
  } else {
    headers["Content-Type"] = "application/json";
    body = buildHttpApiBody(connector, query);
  }

  const res = await fetch(targetUrl, {
    method,
    redirect: "error",
    headers,
    body,
    signal: reqSignal
  });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`HTTP 知识库接口请求失败（HTTP ${res.status}）`);
  }
  const rawText = await readBoundedResponseText(res);
  let formatted = rawText.trim();
  try {
    const parsed = JSON.parse(formatted) as unknown;
    formatted = JSON.stringify(parsed, null, 2);
  } catch {
    // keep raw text
  }
  const safeFormatted = redactKnownSecret(formatted, params.authToken);
  return wrapKbExternalData(`http-api:${connector.name}`, safeFormatted);
}

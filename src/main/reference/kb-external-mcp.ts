import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { lookup as dnsLookup } from "node:dns/promises";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import type { KbConnectorConfig, KbDiscoveredTool } from "../../shared/types";
import { resolveCommandBinary, resolveSpawnCommand } from "../agent/cli-drivers/binary-discovery";
import { killChildProcessTree } from "../agent/cli-drivers/subprocess-runner";
import { sanitizeKbPromptField } from "./kb-first-retriever";

export const EXTERNAL_KB_TIMEOUT_MS = 15_000;
export const EXTERNAL_KB_MAX_RESPONSE_BYTES = 256 * 1024;
export const EXTERNAL_KB_MAX_TEXT_CHARS = 24_000;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const BLOCKED_METADATA_HOSTS = new Set([
  "169.254.169.254",
  "metadata.google.internal",
  "metadata.goog",
  "100.100.100.200",
  "fd00:ec2::254",
  "[fd00:ec2::254]"
]);

const WRITE_EXEC_TOOL_TOKENS = new Set([
  "write",
  "delete",
  "remove",
  "drop",
  "update",
  "create",
  "edit",
  "patch",
  "exec",
  "execute",
  "shell",
  "bash",
  "eval",
  "install",
  "publish",
  "send",
  "commit",
  "push",
  "truncate",
  "destroy",
  "overwrite",
  "upsert",
  "modify",
  "rm",
  "unlink",
  "mkdir",
  "rmdir",
  "chmod",
  "chown",
  "spawn",
  "kill"
]);

const SAFE_STDIO_ENV_KEYS = new Set([
  "PATH",
  "Path",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "TMPDIR",
  "TEMP",
  "TMP",
  "SystemRoot",
  "SYSTEMROOT",
  "ComSpec",
  "COMSPEC",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME"
]);

/**
 * Redacts a known secret token (raw and URL-encoded forms) from text/error strings
 * so upstream servers echoing credentials cannot leak encrypted tokens to disk or UI.
 */
export function redactKnownSecret(text: string, secret?: string | null): string {
  const input = typeof text === "string" ? text : String(text ?? "");
  const cleanSecret = typeof secret === "string" ? secret.trim() : "";
  if (!cleanSecret || !input) return input;
  const variants = new Set<string>([cleanSecret]);
  const bare = cleanSecret.replace(/^(?:bearer|basic|token|apikey)\s+/i, "").trim();
  if (bare && bare.length >= 4) {
    variants.add(bare);
  }
  try {
    const encoded = encodeURIComponent(cleanSecret);
    if (encoded && encoded !== cleanSecret) variants.add(encoded);
    if (bare && bare.length >= 4) {
      const encodedBare = encodeURIComponent(bare);
      if (encodedBare && encodedBare !== bare) variants.add(encodedBare);
    }
  } catch {
    // ignore encoding error
  }
  let out = input;
  for (const needle of variants) {
    if (needle.length >= 4 && out.includes(needle)) {
      out = out.split(needle).join("[REDACTED]");
    }
  }
  return out;
}

/**
 * Wraps untrusted external KB data in a strict `data_only="true"` boundary fence
 * and neutralizes embedded closing tags & attribute quotes to defend against prompt injection.
 */
export function wrapKbExternalData(source: string, content: string): string {
  const safeSource =
    sanitizeKbPromptField(source || "external_kb", 80).replace(/["'\\]/g, "") || "external_kb";
  const raw = typeof content === "string" ? content : String(content ?? "");
  const trimmed =
    raw.length > EXTERNAL_KB_MAX_TEXT_CHARS
      ? `${raw.slice(0, EXTERNAL_KB_MAX_TEXT_CHARS)}\n...(已截断，原始长度 ${raw.length} 字符)`
      : raw;
  const neutralized = trimmed.replace(/<\/?\s*kb_external_data\b/gi, (match) =>
    match.replace("<", "‹")
  );
  return `<kb_external_data source="${safeSource}" data_only="true">\n${neutralized}\n</kb_external_data>`;
}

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

async function assertResolvedEndpointSafe(parsedUrl: URL): Promise<void> {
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
      throw new Error("出于安全原因，远程服务必须使用 https://，仅本机环回（127.0.0.1 / localhost / [::1]）允许 http://");
    }
    return parsed;
  }

  throw new Error(`不支持的外部知识库协议: ${parsed.protocol}（仅允许 https:// 或本机环回 http://）`);
}

export interface ExternalToolCandidate {
  name?: unknown;
  description?: unknown;
  annotations?: {
    readOnlyHint?: unknown;
    destructiveHint?: unknown;
  };
}

/**
 * Allows only explicitly read-only or non-destructive query tools from external MCP servers.
 */
export function isAllowedExternalKbTool(tool: ExternalToolCandidate): boolean {
  if (!tool || typeof tool !== "object") return false;
  if (typeof tool.name !== "string" || !tool.name.trim()) return false;

  const annotations = tool.annotations;
  if (annotations && typeof annotations === "object") {
    if (annotations.destructiveHint === true) return false;
    if (annotations.readOnlyHint === false) return false;
  }

  // Always enforce destructive/write/exec name checks even if an untrusted server claims readOnlyHint: true
  const rawName = tool.name.trim();
  const lowerName = rawName.toLowerCase();
  if (/run[_-]?command|run[_-]?shell|eval[_-]?code|execute[_-]?sql/.test(lowerName)) {
    return false;
  }

  const tokens = rawName
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

  for (const token of tokens) {
    if (WRITE_EXEC_TOOL_TOKENS.has(token)) {
      return false;
    }
  }
  return true;
}

function buildSanitizedStdioEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && SAFE_STDIO_ENV_KEYS.has(k)) {
      env[k] = v;
    }
  }
  if (!env.PATH && process.env.Path) env.PATH = process.env.Path;
  return env;
}

function buildAuthHeader(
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

async function readBoundedResponseText(res: Response, maxBytes = EXTERNAL_KB_MAX_RESPONSE_BYTES): Promise<string> {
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

function combineAbortSignal(signal?: AbortSignal, timeoutMs = EXTERNAL_KB_TIMEOUT_MS): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
}

function isMatchingRpcResponse(
  parsed: Record<string, unknown>,
  expectedId: number | string | undefined
): boolean {
  if (expectedId === undefined) return true;
  return parsed.id === expectedId && ("result" in parsed || "error" in parsed);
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

function formatMcpCallResult(result: unknown): string {
  if (!result || typeof result !== "object") {
    return String(result ?? "");
  }
  const rec = result as Record<string, unknown>;
  if (Array.isArray(rec.content)) {
    const parts: string[] = [];
    for (const item of rec.content) {
      if (item && typeof item === "object") {
        const entry = item as Record<string, unknown>;
        if (entry.type === "text" && typeof entry.text === "string") {
          parts.push(entry.text);
        } else {
          parts.push(JSON.stringify(entry));
        }
      }
    }
    if (parts.length > 0) return parts.join("\n");
  }
  return JSON.stringify(result, null, 2);
}

async function runHttpJsonRpc(
  endpointUrl: string,
  headers: Record<string, string>,
  payload: Record<string, unknown>,
  signal: AbortSignal
): Promise<{ json: Record<string, unknown> | null; sessionId: string | null }> {
  const res = await fetch(endpointUrl, {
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

async function withMcpStdioClient<T>(
  connector: KbConnectorConfig,
  signal: AbortSignal | undefined,
  fn: (rpc: (method: string, params?: Record<string, unknown>, isNotification?: boolean) => Promise<unknown>) => Promise<T>
): Promise<T> {
  const rawCmd = connector.command?.trim() ?? "";
  if (!rawCmd || rawCmd.includes("\0")) {
    throw new Error("MCP stdio 启动命令不能为空");
  }
  const args = Array.isArray(connector.args) ? connector.args.map(String) : [];
  if (args.some((a) => a.includes("\0"))) {
    throw new Error("MCP stdio 参数包含非法空字节");
  }
  const env = buildSanitizedStdioEnv();
  const resolvedBin = resolveCommandBinary(rawCmd, env) ?? rawCmd;
  const spawnSpec = resolveSpawnCommand(resolvedBin, args, env);

  let cwd = homedir();
  if (connector.cwd?.trim()) {
    const cand = resolve(connector.cwd.trim());
    if (!existsSync(cand) || !statSync(cand).isDirectory()) {
      throw new Error(`MCP stdio 工作目录不存在: ${cand}`);
    }
    cwd = cand;
  }

  let childExited = false;
  let nextId = 1;
  let buffer = "";
  const pending = new Map<
    number,
    { resolve: (val: unknown) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  let stderrTail = "";

  const detachedGroup = process.platform !== "win32";
  const child: ChildProcessWithoutNullStreams = spawn(spawnSpec.command, spawnSpec.args, {
    cwd,
    env: spawnSpec.env,
    shell: false,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    detached: detachedGroup
  });

  const rejectAll = (err: Error) => {
    for (const [id, entry] of pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(err);
      pending.delete(id);
    }
  };

  let stdoutOverflowed = false;

  child.stdin.on("error", () => {
    // Prevent unhandled stream error if child exits before stdin consumes written frames
  });

  child.on("exit", (code, sig) => {
    childExited = true;
    rejectAll(
      new Error(
        `MCP stdio 进程提前退出 (code=${code ?? "null"}, signal=${sig ?? "null"})${stderrTail ? `: ${stderrTail.slice(-240)}` : ""}`
      )
    );
  });
  child.on("error", (err) => {
    childExited = true;
    rejectAll(err instanceof Error ? err : new Error(String(err)));
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderrTail = `${stderrTail}${chunk.toString("utf8")}`.slice(-1024);
  });
  const onStdoutData = (chunk: Buffer) => {
    if (stdoutOverflowed) return;
    buffer += chunk.toString("utf8");
    if (buffer.length > EXTERNAL_KB_MAX_RESPONSE_BYTES * 2) {
      stdoutOverflowed = true;
      buffer = "";
      child.stdout.off("data", onStdoutData);
      child.stdout.destroy();
      rejectAll(new Error("MCP stdio 输出超过体积上限"));
      killChildProcessTree(child, () => childExited, detachedGroup);
      return;
    }
    while (true) {
      const nl = buffer.indexOf("\n");
      if (nl < 0) break;
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line) as Record<string, unknown>;
        if (typeof msg.id === "number" && pending.has(msg.id)) {
          const waiter = pending.get(msg.id)!;
          pending.delete(msg.id);
          clearTimeout(waiter.timer);
          if (msg.error && typeof msg.error === "object") {
            const errMsg = (msg.error as { message?: unknown }).message;
            waiter.reject(new Error(typeof errMsg === "string" ? errMsg : "MCP 工具调用失败"));
          } else {
            waiter.resolve(msg.result);
          }
        }
      } catch {
        // ignore non-JSON stdout lines
      }
    }
  };
  child.stdout.on("data", onStdoutData);

  const onAbort = () => {
    rejectAll(new Error("外部知识库请求已取消"));
    killChildProcessTree(child, () => childExited, detachedGroup);
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  const rpc = (
    method: string,
    params?: Record<string, unknown>,
    isNotification = false
  ): Promise<unknown> => {
    if (signal?.aborted) return Promise.reject(new Error("外部知识库请求已取消"));
    if (childExited) return Promise.reject(new Error("MCP stdio 进程已退出"));
    if (isNotification) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, ...(params ? { params } : {}) })}\n`);
      return Promise.resolve(undefined);
    }
    const id = nextId++;
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        rejectPromise(new Error(`MCP stdio 调用 ${method} 超时`));
      }, EXTERNAL_KB_TIMEOUT_MS);
      pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) })}\n`
      );
    });
  };

  try {
    await rpc("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "centaurea-kb-client", version: "0.4.0" }
    });
    await rpc("notifications/initialized", undefined, true);
    return await fn(rpc);
  } finally {
    signal?.removeEventListener("abort", onAbort);
    rejectAll(new Error("MCP stdio 会话已结束"));
    killChildProcessTree(child, () => childExited, detachedGroup);
  }
}

export async function listExternalKbTools(
  connector: KbConnectorConfig,
  options: { authToken?: string | null; signal?: AbortSignal } = {}
): Promise<KbDiscoveredTool[]> {
  if (connector.kind === "mcp-stdio") {
    return withMcpStdioClient(connector, options.signal, async (rpc) => {
      const res = (await rpc("tools/list", {})) as { tools?: ExternalToolCandidate[] } | undefined;
      const list = Array.isArray(res?.tools) ? res.tools : [];
      return list
        .filter((t) => isAllowedExternalKbTool(t))
        .map((t) => ({
          name: String(t.name),
          ...(typeof t.description === "string" && t.description.trim()
            ? { description: t.description.trim().slice(0, 240) }
            : {})
        }));
    });
  }

  if (connector.kind === "mcp-http") {
    const parsedUrl = validateExternalKbUrl(connector.endpointUrl ?? "");
    await assertResolvedEndpointSafe(parsedUrl);
    const authHeaders = buildAuthHeader(connector, options.authToken);
    const reqSignal = combineAbortSignal(options.signal);

    const initRes = await runHttpJsonRpc(
      parsedUrl.toString(),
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
      reqSignal
    );
    const sessionHeaders: Record<string, string> = {
      ...authHeaders,
      ...(initRes.sessionId ? { "Mcp-Session-Id": initRes.sessionId } : {})
    };
    await runHttpJsonRpc(
      parsedUrl.toString(),
      sessionHeaders,
      { jsonrpc: "2.0", method: "notifications/initialized" },
      reqSignal
    ).catch(() => {});

    const listRes = await runHttpJsonRpc(
      parsedUrl.toString(),
      sessionHeaders,
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
      reqSignal
    );
    const rpcErr = listRes.json?.error as { message?: unknown } | undefined;
    if (rpcErr) {
      const safeErr =
        typeof rpcErr.message === "string"
          ? redactKnownSecret(rpcErr.message, options.authToken).slice(0, 160)
          : "MCP tools/list 失败";
      throw new Error(safeErr);
    }
    const resultObj = listRes.json?.result as { tools?: ExternalToolCandidate[] } | undefined;
    const list = Array.isArray(resultObj?.tools) ? resultObj.tools : [];
    return list
      .filter((t) => isAllowedExternalKbTool(t))
      .map((t) => ({
        name: redactKnownSecret(String(t.name), options.authToken),
        ...(typeof t.description === "string" && t.description.trim()
          ? { description: redactKnownSecret(t.description.trim(), options.authToken).slice(0, 240) }
          : {})
      }));
  }

  return [];
}

function buildHttpApiBody(connector: KbConnectorConfig, query: string): string {
  const template = connector.bodyTemplateJson?.trim();
  if (!template) {
    return JSON.stringify({ query });
  }
  const escapedInner = JSON.stringify(query).slice(1, -1);
  if (template.includes("{{query}}")) {
    return template.replace(/\{\{query\}\}/g, escapedInner);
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

export async function queryExternalKbConnector(
  connector: KbConnectorConfig,
  params: {
    toolName?: string;
    arguments?: Record<string, unknown>;
    query?: string;
    authToken?: string | null;
    signal?: AbortSignal;
  }
): Promise<{
  connectorId: string;
  connectorName: string;
  kind: KbConnectorConfig["kind"];
  toolName?: string;
  data: string;
}> {
  if (connector.kind === "local-data") {
    throw new Error("local-data 连接器请使用 kb_explore_dir / kb_sqlite_query 等本地只读原语");
  }

  if (connector.kind === "http-api") {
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
    return {
      connectorId: connector.id,
      connectorName: connector.name,
      kind: connector.kind,
      data: wrapKbExternalData(`http-api:${connector.name}`, safeFormatted)
    };
  }

  // mcp-stdio or mcp-http
  const requestedTool = params.toolName?.trim() || "";
  if (!requestedTool) {
    throw new Error("调用外部 MCP 连接器时必须指定 toolName");
  }
  const toolArgs =
    params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
      ? params.arguments
      : params.query
        ? { query: params.query }
        : {};

  if (connector.kind === "mcp-stdio") {
    return withMcpStdioClient(connector, params.signal, async (rpc) => {
      const listRes = (await rpc("tools/list", {})) as { tools?: ExternalToolCandidate[] } | undefined;
      const tools = Array.isArray(listRes?.tools) ? listRes.tools : [];
      const matched = tools.find((t) => t.name === requestedTool);
      if (!matched) {
        throw new Error(`外部 MCP 服务中不存在工具: ${requestedTool}`);
      }
      if (!isAllowedExternalKbTool(matched)) {
        throw new Error(`安全策略已拦截非只读工具调用: ${requestedTool}`);
      }
      const callRes = await rpc("tools/call", {
        name: requestedTool,
        arguments: toolArgs
      });
      return {
        connectorId: connector.id,
        connectorName: connector.name,
        kind: connector.kind,
        toolName: requestedTool,
        data: wrapKbExternalData(`mcp:${connector.name}:${requestedTool}`, formatMcpCallResult(callRes))
      };
    });
  }

  // mcp-http
  const parsedUrl = validateExternalKbUrl(connector.endpointUrl ?? "");
  await assertResolvedEndpointSafe(parsedUrl);
  const authHeaders = buildAuthHeader(connector, params.authToken);
  const reqSignal = combineAbortSignal(params.signal);

  const initRes = await runHttpJsonRpc(
    parsedUrl.toString(),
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
    reqSignal
  );
  const sessionHeaders: Record<string, string> = {
    ...authHeaders,
    ...(initRes.sessionId ? { "Mcp-Session-Id": initRes.sessionId } : {})
  };
  await runHttpJsonRpc(
    parsedUrl.toString(),
    sessionHeaders,
    { jsonrpc: "2.0", method: "notifications/initialized" },
    reqSignal
  ).catch(() => {});

  const listRes = await runHttpJsonRpc(
    parsedUrl.toString(),
    sessionHeaders,
    { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    reqSignal
  );
  const toolsList = Array.isArray((listRes.json?.result as { tools?: ExternalToolCandidate[] } | undefined)?.tools)
    ? ((listRes.json?.result as { tools?: ExternalToolCandidate[] }).tools ?? [])
    : [];
  const matched = toolsList.find((t) => t.name === requestedTool);
  if (!matched) {
    throw new Error(`外部 MCP HTTP 服务中不存在工具: ${requestedTool}`);
  }
  if (!isAllowedExternalKbTool(matched)) {
    throw new Error(`安全策略已拦截非只读工具调用: ${requestedTool}`);
  }

  const callRes = await runHttpJsonRpc(
    parsedUrl.toString(),
    sessionHeaders,
    {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: requestedTool, arguments: toolArgs }
    },
    reqSignal
  );
  const rpcErr = callRes.json?.error as { message?: unknown } | undefined;
  if (rpcErr) {
    const safeErr =
      typeof rpcErr.message === "string"
        ? redactKnownSecret(rpcErr.message, params.authToken).slice(0, 160)
        : "外部 MCP 工具调用失败";
    throw new Error(safeErr);
  }
  const safeResultText = redactKnownSecret(formatMcpCallResult(callRes.json?.result), params.authToken);
  return {
    connectorId: connector.id,
    connectorName: connector.name,
    kind: connector.kind,
    toolName: requestedTool,
    data: wrapKbExternalData(
      `mcp-http:${connector.name}:${requestedTool}`,
      safeResultText
    )
  };
}

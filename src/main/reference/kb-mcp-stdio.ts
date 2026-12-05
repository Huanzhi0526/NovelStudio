import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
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

export interface ExternalToolCandidate {
  name?: unknown;
  description?: unknown;
  annotations?: {
    readOnlyHint?: unknown;
    destructiveHint?: unknown;
  };
}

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

export function formatMcpCallResult(result: unknown): string {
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

export async function withMcpStdioClient<T>(
  connector: KbConnectorConfig,
  signal: AbortSignal | undefined,
  fn: (
    rpc: (method: string, params?: Record<string, unknown>, isNotification?: boolean) => Promise<unknown>
  ) => Promise<T>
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
    const safeTail = stderrTail ? redactKnownSecret(stderrTail.slice(-240), null) : "";
    rejectAll(
      new Error(
        `MCP stdio 进程提前退出 (code=${code ?? "null"}, signal=${sig ?? "null"})${safeTail ? `: ${safeTail}` : ""}`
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
      try {
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, ...(params ? { params } : {}) })}\n`);
      } catch {
        // ignore closed stdin on notification
      }
      return Promise.resolve(undefined);
    }
    const id = nextId++;
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        rejectPromise(new Error(`MCP stdio 调用 ${method} 超时`));
      }, EXTERNAL_KB_TIMEOUT_MS);
      timer.unref?.();
      pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
      try {
        child.stdin.write(
          `${JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) })}\n`
        );
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        rejectPromise(err instanceof Error ? err : new Error(String(err)));
      }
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

export async function listMcpStdioTools(
  connector: KbConnectorConfig,
  signal?: AbortSignal
): Promise<KbDiscoveredTool[]> {
  return withMcpStdioClient(connector, signal, async (rpc) => {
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

export async function queryMcpStdioTool(
  connector: KbConnectorConfig,
  requestedTool: string,
  toolArgs: Record<string, unknown>,
  options: { authToken?: string | null; signal?: AbortSignal }
): Promise<string> {
  return withMcpStdioClient(connector, options.signal, async (rpc) => {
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
    return wrapKbExternalData(
      `mcp:${connector.name}:${requestedTool}`,
      redactKnownSecret(formatMcpCallResult(callRes), options.authToken)
    );
  });
}

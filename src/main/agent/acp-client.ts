import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdirSync } from "node:fs";
import { resolveSpawnCommand } from "./cli-drivers/binary-discovery";
import { killChildProcessTree } from "./cli-drivers/subprocess-runner";
import {
  AcpClientError,
  buildAcpChildEnv,
  type AcpClientOptions,
  type AcpMcpServerConfig,
  type AcpPermissionOutcome,
  type AcpPermissionParams,
  type AcpSessionUpdate
} from "./acp-types";

export {
  AcpClientError,
  buildAcpChildEnv,
  type AcpClientOptions,
  type AcpMcpServerConfig,
  type AcpPermissionOutcome,
  type AcpPermissionParams,
  type AcpSessionUpdate
};

const MAX_LINE_BUFFER_BYTES = 4 * 1024 * 1024;
const MAX_SESSION_TEXT_CHARS = 512_000;

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  signal?: AbortSignal;
  onAbort?: () => void;
}

/**
 * Cross-platform JSON-RPC 2.0 over stdio client implementing the Agent Client Protocol (ACP).
 */
export class AcpClient {
  private readonly options: AcpClientOptions;
  private readonly spawnImpl: typeof spawn;
  private readonly initializeTimeoutMs: number;
  private readonly requestTimeoutMs: number;

  private child: ChildProcessWithoutNullStreams | null = null;
  private childExited = false;
  private childDetachedGroup = false;
  private seq = 0;
  private pending = new Map<number, PendingRpc>();
  private closed = false;
  private stdoutBuffer = "";
  private stderrTail = "";
  private sessionBuffers = new Map<string, { text: string; thought: string }>();
  private agentCapabilities: Record<string, unknown> = {};
  private availableModels: Array<{ id?: string; modelId?: string; name?: string }> = [];

  constructor(options: AcpClientOptions) {
    this.options = options;
    this.spawnImpl = options.spawnImpl ?? spawn;
    this.initializeTimeoutMs = options.initializeTimeoutMs ?? 30_000;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 120_000;
  }

  get isRunning(): boolean {
    return Boolean(this.child && !this.childExited && !this.closed);
  }

  get capabilities(): Record<string, unknown> {
    return this.agentCapabilities;
  }

  get models(): Array<{ id?: string; modelId?: string; name?: string }> {
    return this.availableModels;
  }

  get lastStderr(): string {
    return this.stderrTail;
  }

  setHandlers(handlers: {
    onUpdate?: AcpClientOptions["onUpdate"];
    onPermissionRequest?: AcpClientOptions["onPermissionRequest"];
  }): void {
    if (handlers.onUpdate !== undefined) this.options.onUpdate = handlers.onUpdate;
    if (handlers.onPermissionRequest !== undefined) {
      this.options.onPermissionRequest = handlers.onPermissionRequest;
    }
  }

  async initialize(signal?: AbortSignal): Promise<Record<string, unknown>> {
    if (this.closed) {
      throw new AcpClientError("ACP_CLOSED", "ACP 客户端已关闭");
    }
    this.ensureSpawned();
    const res = (await this.rpc(
      "initialize",
      {
        protocolVersion: 1,
        clientInfo: { name: "novel-studio", version: "0.1.0" },
        clientCapabilities: {}
      },
      { timeoutMs: this.initializeTimeoutMs, signal }
    )) as Record<string, unknown> | undefined;

    this.agentCapabilities =
      res && typeof res.agentCapabilities === "object" && res.agentCapabilities
        ? (res.agentCapabilities as Record<string, unknown>)
        : {};
    return res ?? {};
  }

  async newSession(params: {
    cwd?: string;
    mcpServers?: AcpMcpServerConfig[];
    signal?: AbortSignal;
  }): Promise<{ sessionId: string; raw: Record<string, unknown> }> {
    const res = (await this.rpc(
      "session/new",
      {
        cwd: params.cwd ?? this.options.cwd,
        mcpServers: params.mcpServers ?? []
      },
      { timeoutMs: this.requestTimeoutMs, signal: params.signal }
    )) as Record<string, unknown>;

    const sessionId = typeof res?.sessionId === "string" ? res.sessionId : "";
    if (!sessionId) {
      throw new AcpClientError("ACP_INVALID_SESSION", "ACP session/new 未返回有效的 sessionId");
    }
    this.extractAvailableModels(res);
    return { sessionId, raw: res };
  }

  async loadSession(params: {
    sessionId: string;
    cwd?: string;
    mcpServers?: AcpMcpServerConfig[];
    signal?: AbortSignal;
  }): Promise<{ sessionId: string; raw: Record<string, unknown> }> {
    const res = (await this.rpc(
      "session/load",
      {
        sessionId: params.sessionId,
        cwd: params.cwd ?? this.options.cwd,
        mcpServers: params.mcpServers ?? []
      },
      { timeoutMs: this.requestTimeoutMs, signal: params.signal }
    )) as Record<string, unknown>;
    this.extractAvailableModels(res);
    return { sessionId: params.sessionId, raw: res ?? {} };
  }

  async setModel(sessionId: string, modelId: string, signal?: AbortSignal): Promise<void> {
    await this.rpc("session/set_model", { sessionId, modelId }, { timeoutMs: 20_000, signal });
  }

  async setConfigOption(
    sessionId: string,
    configId: string,
    value: string,
    signal?: AbortSignal
  ): Promise<Record<string, unknown>> {
    const res = (await this.rpc(
      "session/set_config_option",
      { sessionId, configId, value },
      { timeoutMs: 20_000, signal }
    )) as Record<string, unknown> | undefined;
    return res ?? {};
  }

  async prompt(
    sessionId: string,
    text: string,
    opts: { signal?: AbortSignal; timeoutMs?: number } = {}
  ): Promise<{
    text: string;
    thought: string;
    stopReason: string;
    usage?: Record<string, number>;
  }> {
    this.sessionBuffers.set(sessionId, { text: "", thought: "" });
    try {
      const res = (await this.rpc(
        "session/prompt",
        {
          sessionId,
          prompt: [{ type: "text", text }]
        },
        {
          timeoutMs: opts.timeoutMs ?? this.requestTimeoutMs,
          signal: opts.signal,
          cancelSessionId: sessionId
        }
      )) as Record<string, unknown> | undefined;

      const buf = this.sessionBuffers.get(sessionId) ?? { text: "", thought: "" };
      return {
        text: buf.text,
        thought: buf.thought,
        stopReason: typeof res?.stopReason === "string" ? res.stopReason : "end_turn",
        usage:
          res?.usage && typeof res.usage === "object"
            ? (res.usage as Record<string, number>)
            : undefined
      };
    } finally {
      this.sessionBuffers.delete(sessionId);
    }
  }

  cancel(sessionId: string): void {
    if (!this.child || this.child.killed || this.closed) return;
    this.writeJsonLine({
      jsonrpc: "2.0",
      method: "session/cancel",
      params: { sessionId }
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const child = this.child;
    this.child = null;

    this.rejectAllPending(new AcpClientError("ACP_CLOSED", "ACP 会话已关闭"));

    if (!child || this.childExited) return;
    await new Promise<void>((resolve) => {
      let settled = false;
      let exited = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const forceTimer = setTimeout(() => {
        try {
          if (!exited) child.kill("SIGKILL");
        } catch {
          // ignore
        }
        done();
      }, 1500);
      forceTimer.unref?.();

      child.once("exit", () => {
        exited = true;
        this.childExited = true;
        clearTimeout(forceTimer);
        done();
      });

      try {
        child.stdin.end();
      } catch {
        // ignore
      }
      killChildProcessTree(child, () => exited, this.childDetachedGroup);
    });
  }

  private extractAvailableModels(res: Record<string, unknown> | undefined): void {
    const modelsObj = res?.models as Record<string, unknown> | undefined;
    if (modelsObj && Array.isArray(modelsObj.availableModels)) {
      this.availableModels = modelsObj.availableModels as Array<{
        id?: string;
        modelId?: string;
        name?: string;
      }>;
    }
  }

  private ensureSpawned(): void {
    if (this.child && !this.childExited) return;
    mkdirSync(this.options.cwd, { recursive: true });
    const env = this.options.useExactEnv && this.options.env
      ? { ...this.options.env }
      : buildAcpChildEnv(
          process.env,
          this.options.env,
          this.options.stripEnvPrefixes
        );
    const resolved = this.options.spawnImpl
      ? { command: this.options.command, args: this.options.args, env }
      : resolveSpawnCommand(this.options.command, this.options.args, env);
    const detachedGroup = process.platform !== "win32" && !this.options.spawnImpl;
    const child = this.spawnImpl(resolved.command, resolved.args, {
      cwd: this.options.cwd,
      env: resolved.env,
      shell: false,
      windowsHide: true,
      ...(detachedGroup ? { detached: true } : {}),
      stdio: ["pipe", "pipe", "pipe"]
    });
    this.childDetachedGroup = detachedGroup;
    child.stdin.on("error", () => {
      // avoid unhandled EPIPE if child exits before consuming stdin
    });
    this.child = child;
    this.childExited = false;
    this.stdoutBuffer = "";
    this.stderrTail = "";

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");

    child.stderr.on("data", (chunk: string) => {
      if (this.child !== child) return;
      this.stderrTail = (this.stderrTail + chunk).slice(-4000);
      this.options.onStderr?.(chunk);
    });

    child.stdout.on("data", (chunk: string) => {
      if (this.child !== child) return;
      this.handleStdoutChunk(chunk, child);
    });

    const handleTerminated = (reason: string) => {
      this.childExited = true;
      if (this.child !== child) return;
      // Flush any trailing unterminated JSON-RPC line before rejecting pending RPCs
      const trailing = this.stdoutBuffer.trim();
      this.stdoutBuffer = "";
      if (trailing) {
        try {
          const msg = JSON.parse(trailing) as Record<string, unknown>;
          this.dispatchMessage(msg, child);
        } catch {
          // ignore partial trailing frame
        }
      }
      this.child = null;
      this.rejectAllPending(
        new AcpClientError(
          "ACP_PROCESS_EXIT",
          `ACP 子进程退出（${reason}）${this.stderrTail ? `: ${this.stderrTail.trim().slice(-240)}` : ""}`
        )
      );
    };

    child.on("error", (err) => handleTerminated(err.message));
    child.on("close", (code, sig) =>
      handleTerminated(sig ? `signal=${sig}` : `code=${code ?? "unknown"}`)
    );
  }

  private handleStdoutChunk(chunk: string, child: ChildProcessWithoutNullStreams): void {
    this.stdoutBuffer += chunk;
    if (Buffer.byteLength(this.stdoutBuffer, "utf8") > MAX_LINE_BUFFER_BYTES) {
      this.stdoutBuffer = "";
      this.rejectAllPending(new AcpClientError("ACP_FRAME_LIMIT", "ACP stdout 帧超过 4MB 限制"));
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
      return;
    }

    let nlIdx: number;
    while ((nlIdx = this.stdoutBuffer.indexOf("\n")) >= 0) {
      const rawLine = this.stdoutBuffer.slice(0, nlIdx).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(nlIdx + 1);
      if (!rawLine) continue;

      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(rawLine) as Record<string, unknown>;
      } catch {
        continue;
      }
      this.dispatchMessage(msg, child);
    }
  }

  private dispatchMessage(
    msg: Record<string, unknown>,
    child: ChildProcessWithoutNullStreams
  ): void {
    const method = typeof msg.method === "string" ? msg.method : null;
    const id = msg.id;

    if (method === "session/update") {
      const params = (msg.params ?? {}) as Record<string, unknown>;
      const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
      const update = (params.update ?? {}) as AcpSessionUpdate;
      const buf = sessionId ? this.sessionBuffers.get(sessionId) : undefined;
      if (!buf) {
        // Ignore updates when no active prompt is awaiting this session
        return;
      }
      if (update.sessionUpdate === "agent_message_chunk" && typeof update.content?.text === "string") {
        if (buf.text.length < MAX_SESSION_TEXT_CHARS) {
          buf.text += update.content.text.slice(0, MAX_SESSION_TEXT_CHARS - buf.text.length);
        }
      } else if (
        update.sessionUpdate === "agent_thought_chunk" &&
        typeof update.content?.text === "string"
      ) {
        if (buf.thought.length < MAX_SESSION_TEXT_CHARS) {
          buf.thought += update.content.text.slice(0, MAX_SESSION_TEXT_CHARS - buf.thought.length);
        }
      }
      this.options.onUpdate?.(sessionId, update);
      return;
    }

    if (method === "session/request_permission" && id !== undefined && id !== null) {
      const params = (msg.params ?? {}) as AcpPermissionParams;
      if (!this.options.onPermissionRequest) {
        if (this.child === child) {
          this.writeJsonLine({ jsonrpc: "2.0", id, result: { outcome: { outcome: "cancelled" } } });
        }
        return;
      }
      Promise.resolve(this.options.onPermissionRequest(params))
        .then((outcome) => {
          if (this.child === child && !this.closed) {
            this.writeJsonLine({ jsonrpc: "2.0", id, result: { outcome } });
          }
        })
        .catch(() => {
          if (this.child === child && !this.closed) {
            this.writeJsonLine({ jsonrpc: "2.0", id, result: { outcome: { outcome: "cancelled" } } });
          }
        });
      return;
    }

    if (method && id !== undefined && id !== null) {
      if (this.child === child && !this.closed) {
        this.writeJsonLine({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Unsupported client method: ${method}` }
        });
      }
      return;
    }

    if (!method && typeof id === "number" && this.pending.has(id)) {
      const entry = this.pending.get(id)!;
      this.clearPending(id, entry);
      if (msg.error && typeof msg.error === "object") {
        const errObj = msg.error as Record<string, unknown>;
        const message =
          typeof errObj.message === "string" ? errObj.message : JSON.stringify(msg.error);
        entry.reject(new AcpClientError("ACP_RPC_ERROR", message));
      } else {
        entry.resolve(msg.result);
      }
    }
  }

  private writeJsonLine(payload: unknown): void {
    if (!this.child || this.child.killed) return;
    try {
      this.child.stdin.write(`${JSON.stringify(payload)}\n`);
    } catch {
      // process pipe closed
    }
  }

  private clearPending(id: number, entry: PendingRpc): void {
    clearTimeout(entry.timer);
    if (entry.signal && entry.onAbort) {
      entry.signal.removeEventListener("abort", entry.onAbort);
    }
    this.pending.delete(id);
  }

  private rejectAllPending(err: Error): void {
    for (const [id, entry] of this.pending.entries()) {
      this.clearPending(id, entry);
      entry.reject(err);
    }
  }

  private rpc(
    method: string,
    params: unknown,
    opts: { timeoutMs: number; signal?: AbortSignal; cancelSessionId?: string }
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (opts.signal?.aborted) {
        reject(new AcpClientError("CANCELLED", "操作已取消"));
        return;
      }
      if (!this.child || this.child.killed || this.closed) {
        reject(new AcpClientError("ACP_NOT_RUNNING", "ACP 进程未运行"));
        return;
      }

      const id = ++this.seq;
      const timer = setTimeout(() => {
        this.clearPending(id, entry);
        if (opts.cancelSessionId) {
          this.cancel(opts.cancelSessionId);
        }
        reject(
          new AcpClientError("ACP_TIMEOUT", `ACP 请求 ${method} 超时（>${opts.timeoutMs}ms）`)
        );
      }, opts.timeoutMs);

      const entry: PendingRpc = { resolve, reject, timer, signal: opts.signal };

      if (opts.signal) {
        entry.onAbort = () => {
          this.clearPending(id, entry);
          if (opts.cancelSessionId) {
            this.cancel(opts.cancelSessionId);
          }
          reject(new AcpClientError("CANCELLED", "操作已取消"));
        };
        opts.signal.addEventListener("abort", entry.onAbort, { once: true });
      }

      this.pending.set(id, entry);
      try {
        this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      } catch (err) {
        this.clearPending(id, entry);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }
}

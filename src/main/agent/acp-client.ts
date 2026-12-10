import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdirSync } from "node:fs";
import { resolveSpawnCommand } from "./cli-drivers/binary-discovery";
import { killChildProcessTree } from "./cli-drivers/subprocess-runner";
import { AcpJsonRpcTransport, MAX_ACP_SESSION_TEXT_CHARS } from "./acp-jsonrpc-transport";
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

/**
 * Cross-platform JSON-RPC 2.0 over stdio client implementing the Agent Client Protocol (ACP).
 */
export class AcpClient {
  private readonly options: AcpClientOptions;
  private readonly spawnImpl: typeof spawn;
  private readonly initializeTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly transport = new AcpJsonRpcTransport();

  private child: ChildProcessWithoutNullStreams | null = null;
  private childExited = false;
  private childDetachedGroup = false;
  private closed = false;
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
    return this.transport.lastStderr;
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
    if (!this.child || this.childExited || this.closed) return;
    this.transport.writeJsonLine(this.child, this.childExited, {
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

    this.transport.rejectAllPending(new AcpClientError("ACP_CLOSED", "ACP 会话已关闭"));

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
    this.child = child;
    this.childExited = false;

    this.transport.attachProcess(child, {
      isCurrentChild: (target) => this.child === target,
      onMessage: (msg, target) => this.dispatchMessage(msg, target),
      onStderr: (chunk) => this.options.onStderr?.(chunk),
      onTerminated: (reason, target) => {
        this.childExited = true;
        if (this.child !== target) return;
        // Flush any trailing unterminated JSON-RPC line before rejecting pending RPCs
        this.transport.flushTrailingLine(target, (msg, c) => this.dispatchMessage(msg, c));
        this.child = null;
        const tail = this.transport.lastStderr.trim().slice(-240);
        this.transport.rejectAllPending(
          new AcpClientError(
            "ACP_PROCESS_EXIT",
            `ACP 子进程退出（${reason}）${tail ? `: ${tail}` : ""}`
          )
        );
      }
    });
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
        if (buf.text.length < MAX_ACP_SESSION_TEXT_CHARS) {
          buf.text += update.content.text.slice(0, MAX_ACP_SESSION_TEXT_CHARS - buf.text.length);
        }
      } else if (
        update.sessionUpdate === "agent_thought_chunk" &&
        typeof update.content?.text === "string"
      ) {
        if (buf.thought.length < MAX_ACP_SESSION_TEXT_CHARS) {
          buf.thought += update.content.text.slice(0, MAX_ACP_SESSION_TEXT_CHARS - buf.thought.length);
        }
      }
      this.options.onUpdate?.(sessionId, update);
      return;
    }

    if (method === "session/request_permission" && id !== undefined && id !== null) {
      const params = (msg.params ?? {}) as AcpPermissionParams;
      const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
      const hasActiveSession = Boolean(sessionId && this.sessionBuffers.has(sessionId));
      if (!this.options.onPermissionRequest || !hasActiveSession) {
        if (this.child === child) {
          this.transport.writeJsonLine(child, this.childExited, {
            jsonrpc: "2.0",
            id,
            result: { outcome: { outcome: "cancelled" } }
          });
        }
        return;
      }
      Promise.resolve(this.options.onPermissionRequest(params))
        .then((outcome) => {
          if (this.child === child && !this.closed) {
            this.transport.writeJsonLine(child, this.childExited, {
              jsonrpc: "2.0",
              id,
              result: { outcome }
            });
          }
        })
        .catch(() => {
          if (this.child === child && !this.closed) {
            this.transport.writeJsonLine(child, this.childExited, {
              jsonrpc: "2.0",
              id,
              result: { outcome: { outcome: "cancelled" } }
            });
          }
        });
      return;
    }

    if (method && id !== undefined && id !== null) {
      if (this.child === child && !this.closed) {
        this.transport.writeJsonLine(child, this.childExited, {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Unsupported client method: ${method}` }
        });
      }
      return;
    }

    if (!method) {
      this.transport.resolvePendingResponse(msg);
    }
  }

  private rpc(
    method: string,
    params: unknown,
    opts: { timeoutMs: number; signal?: AbortSignal; cancelSessionId?: string }
  ): Promise<unknown> {
    return this.transport.rpc(this.child, !this.childExited && !this.closed, method, params, {
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
      onCancel: opts.cancelSessionId ? () => this.cancel(opts.cancelSessionId!) : undefined
    });
  }
}

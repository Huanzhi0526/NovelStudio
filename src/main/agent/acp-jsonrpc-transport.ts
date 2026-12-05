import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { AcpClientError } from "./acp-types";

export const MAX_ACP_LINE_BUFFER_BYTES = 4 * 1024 * 1024;
export const MAX_ACP_SESSION_TEXT_CHARS = 512_000;

export interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  signal?: AbortSignal;
  onAbort?: () => void;
}

export interface AcpTransportProcessCallbacks {
  isCurrentChild: (child: ChildProcessWithoutNullStreams) => boolean;
  onMessage: (msg: Record<string, unknown>, child: ChildProcessWithoutNullStreams) => void;
  onStderr?: (chunk: string) => void;
  onTerminated: (reason: string, child: ChildProcessWithoutNullStreams) => void;
}

/**
 * Handles JSON-RPC 2.0 line buffering, framing, pending RPC tracking, and timeout/abort cleanup
 * over a child process's stdio pipes.
 */
export class AcpJsonRpcTransport {
  private seq = 0;
  private pending = new Map<number, PendingRpc>();
  private stdoutBuffer = "";
  private stderrTail = "";

  get lastStderr(): string {
    return this.stderrTail;
  }

  resetBuffers(): void {
    this.stdoutBuffer = "";
    this.stderrTail = "";
  }

  attachProcess(
    child: ChildProcessWithoutNullStreams,
    callbacks: AcpTransportProcessCallbacks
  ): void {
    this.resetBuffers();
    child.stdin.on("error", () => {
      // avoid unhandled EPIPE if child exits before consuming stdin
    });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");

    child.stderr.on("data", (chunk: string) => {
      if (!callbacks.isCurrentChild(child)) return;
      this.stderrTail = (this.stderrTail + chunk).slice(-4000);
      callbacks.onStderr?.(chunk);
    });

    child.stdout.on("data", (chunk: string) => {
      if (!callbacks.isCurrentChild(child)) return;
      this.handleStdoutChunk(chunk, child, callbacks.onMessage);
    });

    child.on("error", (err) => callbacks.onTerminated(err.message, child));
    child.on("close", (code, sig) =>
      callbacks.onTerminated(sig ? `signal=${sig}` : `code=${code ?? "unknown"}`, child)
    );
  }

  flushTrailingLine(
    child: ChildProcessWithoutNullStreams,
    onMessage: (msg: Record<string, unknown>, child: ChildProcessWithoutNullStreams) => void
  ): void {
    const trailing = this.stdoutBuffer.trim();
    this.stdoutBuffer = "";
    if (!trailing) return;
    try {
      const msg = JSON.parse(trailing) as Record<string, unknown>;
      onMessage(msg, child);
    } catch {
      // ignore partial trailing frame
    }
  }

  private handleStdoutChunk(
    chunk: string,
    child: ChildProcessWithoutNullStreams,
    onMessage: (msg: Record<string, unknown>, child: ChildProcessWithoutNullStreams) => void
  ): void {
    this.stdoutBuffer += chunk;
    // Fast UTF-16 upper-bound check avoids O(N) Buffer.byteLength on small streaming chunks
    if (
      this.stdoutBuffer.length * 3 > MAX_ACP_LINE_BUFFER_BYTES &&
      Buffer.byteLength(this.stdoutBuffer, "utf8") > MAX_ACP_LINE_BUFFER_BYTES
    ) {
      this.stdoutBuffer = "";
      this.rejectAllPending(new AcpClientError("ACP_FRAME_LIMIT", "ACP stdout 帧超过 4MB 限制"));
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
      return;
    }

    let pos = 0;
    let nlIdx: number;
    while ((nlIdx = this.stdoutBuffer.indexOf("\n", pos)) >= 0) {
      const rawLine = this.stdoutBuffer.slice(pos, nlIdx).trim();
      pos = nlIdx + 1;
      if (!rawLine) continue;

      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(rawLine) as Record<string, unknown>;
      } catch {
        continue;
      }
      onMessage(msg, child);
    }
    if (pos > 0) {
      this.stdoutBuffer = this.stdoutBuffer.slice(pos);
    }
  }

  writeJsonLine(
    child: ChildProcessWithoutNullStreams | null,
    childExited: boolean,
    payload: unknown
  ): void {
    if (!child || childExited) return;
    try {
      child.stdin.write(`${JSON.stringify(payload)}\n`);
    } catch {
      // process pipe closed
    }
  }

  resolvePendingResponse(msg: Record<string, unknown>): boolean {
    const id = msg.id;
    if (typeof id !== "number" || !this.pending.has(id)) {
      return false;
    }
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
    return true;
  }

  clearPending(id: number, entry: PendingRpc): void {
    clearTimeout(entry.timer);
    if (entry.signal && entry.onAbort) {
      entry.signal.removeEventListener("abort", entry.onAbort);
    }
    this.pending.delete(id);
  }

  rejectAllPending(err: Error): void {
    for (const [id, entry] of this.pending.entries()) {
      this.clearPending(id, entry);
      entry.reject(err);
    }
  }

  rpc(
    child: ChildProcessWithoutNullStreams | null,
    isActive: boolean,
    method: string,
    params: unknown,
    opts: {
      timeoutMs: number;
      signal?: AbortSignal;
      onCancel?: () => void;
    }
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (opts.signal?.aborted) {
        reject(new AcpClientError("CANCELLED", "操作已取消"));
        return;
      }
      if (!child || !isActive) {
        reject(new AcpClientError("ACP_NOT_RUNNING", "ACP 进程未运行"));
        return;
      }

      const id = ++this.seq;
      const timer = setTimeout(() => {
        this.clearPending(id, entry);
        opts.onCancel?.();
        reject(
          new AcpClientError("ACP_TIMEOUT", `ACP 请求 ${method} 超时（>${opts.timeoutMs}ms）`)
        );
      }, opts.timeoutMs);

      const entry: PendingRpc = { resolve, reject, timer, signal: opts.signal };

      if (opts.signal) {
        entry.onAbort = () => {
          this.clearPending(id, entry);
          opts.onCancel?.();
          reject(new AcpClientError("CANCELLED", "操作已取消"));
        };
        opts.signal.addEventListener("abort", entry.onAbort, { once: true });
      }

      this.pending.set(id, entry);
      try {
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      } catch (err) {
        this.clearPending(id, entry);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }
}

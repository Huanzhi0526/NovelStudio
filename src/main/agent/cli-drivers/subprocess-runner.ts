import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdirSync } from "node:fs";
import { resolveSpawnCommand } from "./binary-discovery";

export interface StreamCliProcessOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdinText?: string;
  signal?: AbortSignal;
  /** Idle timeout (resets on any stdout/stderr output). Defaults to 120s. */
  timeoutMs?: number;
  /** Hard wall-clock ceiling (defaults to max(15 min, timeoutMs * 3)). */
  maxTimeoutMs?: number;
  onStdoutChunk?: (chunk: string) => void;
  onStdoutLine?: (line: string) => void;
  onStderrChunk?: (chunk: string) => void;
}

export interface CliProcessResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

export function killChildProcessTree(
  child: ChildProcessWithoutNullStreams,
  isExited: () => boolean,
  detachedGroup: boolean
): void {
  if (isExited()) return;
  const pid = child.pid;

  if (process.platform === "win32" && pid) {
    try {
      const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore"
      });
      killer.on("error", () => {
        try {
          if (!isExited()) child.kill();
        } catch {
          // ignore
        }
      });
      killer.unref?.();
    } catch {
      try {
        if (!isExited()) child.kill();
      } catch {
        // ignore
      }
    }
    return;
  }

  const sendSignal = (sig: NodeJS.Signals) => {
    try {
      if (detachedGroup && pid) {
        process.kill(-pid, sig);
        return;
      }
      if (!isExited()) {
        child.kill(sig);
      }
    } catch {
      try {
        if (!isExited()) child.kill(sig);
      } catch {
        // ignore
      }
    }
  };

  sendSignal("SIGTERM");
  const forceTimer = setTimeout(() => {
    sendSignal("SIGKILL");
  }, 1200);
  forceTimer.unref?.();
  if (!detachedGroup) {
    child.once("exit", () => clearTimeout(forceTimer));
  }
  child.once("close", () => clearTimeout(forceTimer));
}

export function streamCliProcess(
  command: string,
  args: readonly string[],
  opts: StreamCliProcessOptions
): Promise<CliProcessResult> {
  return new Promise((resolvePromise, reject) => {
    if (opts.signal?.aborted) {
      reject(new Error("操作已取消"));
      return;
    }

    mkdirSync(opts.cwd, { recursive: true });
    let resolvedSpec;
    try {
      resolvedSpec = resolveSpawnCommand(command, args, opts.env);
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
      return;
    }

    const detachedGroup = process.platform !== "win32";
    const child = spawn(resolvedSpec.command, resolvedSpec.args, {
      cwd: opts.cwd,
      env: resolvedSpec.env,
      shell: false,
      detached: detachedGroup,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"]
    });

    // Guard against asynchronous EPIPE if child exits before consuming stdin
    child.stdin.on("error", () => {
      // handled via close/exit status
    });

    const stdoutChunks: string[] = [];
    let stdoutLen = 0;
    const stderrChunks: string[] = [];
    let stderrLen = 0;
    const pushBoundedChunk = (chunks: string[], curLen: number, chunk: string, maxLen: number): number => {
      chunks.push(chunk);
      let total = curLen + chunk.length;
      while (total > maxLen && chunks.length > 1) {
        total -= chunks.shift()!.length;
      }
      if (total > maxLen && chunks.length === 1) {
        chunks[0] = chunks[0].slice(-maxLen);
        total = chunks[0].length;
      }
      return total;
    };
    let lineBuf = "";
    let settled = false;
    let exited = false;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let hardTimer: ReturnType<typeof setTimeout> | null = null;

    const isExited = () => exited || child.exitCode !== null || child.signalCode !== null;

    const cleanup = () => {
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      if (hardTimer) {
        clearTimeout(hardTimer);
        hardTimer = null;
      }
      if (opts.signal && onAbort) {
        opts.signal.removeEventListener("abort", onAbort);
      }
    };

    const idleTimeoutMs = Math.max(1_000, opts.timeoutMs ?? 120_000);
    const maxTimeoutMs = Math.max(idleTimeoutMs, opts.maxTimeoutMs ?? Math.max(900_000, idleTimeoutMs * 3));

    const resetIdleTimer = () => {
      if (settled) return;
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        killChildProcessTree(child, isExited, detachedGroup);
        reject(new Error(`命令响应空闲超时（>${Math.round(idleTimeoutMs / 1000)}s 无输出）`));
      }, idleTimeoutMs);
      idleTimer.unref?.();
    };

    resetIdleTimer();
    hardTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      killChildProcessTree(child, isExited, detachedGroup);
      reject(new Error(`命令总执行时间超过上限（>${Math.round(maxTimeoutMs / 1000)}s）`));
    }, maxTimeoutMs);
    hardTimer.unref?.();

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      killChildProcessTree(child, isExited, detachedGroup);
      reject(new Error("操作已取消"));
    };
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");

    child.stdout.on("data", (chunk: string) => {
      if (settled) return;
      resetIdleTimer();
      stdoutLen = pushBoundedChunk(stdoutChunks, stdoutLen, chunk, 512_000);
      opts.onStdoutChunk?.(chunk);
      if (opts.onStdoutLine) {
        lineBuf += chunk;
        let pos = 0;
        let nl: number;
        while ((nl = lineBuf.indexOf("\n", pos)) >= 0) {
          const line = lineBuf.slice(pos, nl).trim();
          pos = nl + 1;
          if (line && !settled) opts.onStdoutLine(line);
        }
        if (pos > 0) {
          lineBuf = lineBuf.slice(pos);
        }
      }
    });

    child.stderr.on("data", (chunk: string) => {
      if (settled) return;
      resetIdleTimer();
      stderrLen = pushBoundedChunk(stderrChunks, stderrLen, chunk, 32_000);
      opts.onStderrChunk?.(chunk);
    });

    child.on("exit", () => {
      exited = true;
    });

    child.on("error", (err) => {
      exited = true;
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });

    child.on("close", (code) => {
      exited = true;
      if (settled) return;
      settled = true;
      cleanup();
      if (opts.onStdoutLine && lineBuf.trim()) {
        opts.onStdoutLine(lineBuf.trim());
      }
      const stdoutAll = stdoutChunks.join("").slice(-512_000);
      const stderrAll = stderrChunks.join("").slice(-32_000);
      resolvePromise({ exitCode: code, stdout: stdoutAll, stderr: stderrAll });
    });

    try {
      if (typeof opts.stdinText === "string") {
        child.stdin.write(opts.stdinText, "utf8");
      }
      child.stdin.end();
    } catch {
      // ignore synchronously closed stdin
    }
  });
}

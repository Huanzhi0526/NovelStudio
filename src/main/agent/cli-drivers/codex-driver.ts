import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  CLI_DEFAULT_MODEL_ID,
  type CliInstanceInfo,
  type CliModelOption,
  type CliProbeResult
} from "../../../shared/types";
import { mergeModelOptions } from "./acp-generic-driver";
import { resolveSpawnCommand } from "./binary-discovery";
import {
  appendCodexModelAndEffortArgs,
  CODEX_AUTH_HINT,
  executeCodexJsonl,
  parseCodexJsonlLine,
  parseCodexModelItem,
  type CodexParsedEvent
} from "./codex-jsonl-parser";
import { killChildProcessTree, streamCliProcess } from "./subprocess-runner";
import {
  buildExternalCliEnv,
  formatExternalCliPrompt,
  type CliDriver,
  type CliDriverExpansionInput,
  type CliDriverTurnInput
} from "./types";

export { parseCodexJsonlLine, type CodexParsedEvent };

const CODEX_APP_SERVER_PROBE_TIMEOUT_MS = 8_000;

/**
 * Probes `codex app-server` over stdio JSON-RPC (`initialize` -> `initialized` + `model/list`)
 * with an 8s timeout and guaranteed process-tree cleanup.
 */
export async function probeCodexAppServerModels(
  commandPath: string,
  env: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal
): Promise<CliModelOption[]> {
  if (!commandPath || signal?.aborted) return [];

  let resolvedSpec;
  try {
    resolvedSpec = resolveSpawnCommand(commandPath, ["app-server"], env);
  } catch {
    return [];
  }

  return new Promise((resolvePromise) => {
    const detachedGroup = process.platform !== "win32";
    let child;
    try {
      child = spawn(resolvedSpec.command, resolvedSpec.args, {
        cwd: tmpdir(),
        env: resolvedSpec.env,
        shell: false,
        detached: detachedGroup,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"]
      });
    } catch {
      resolvePromise([]);
      return;
    }

    child.stdin.on("error", () => {});

    let stdoutBuf = "";
    let settled = false;
    let exited = false;
    let initializedAcked = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const isExited = () => exited || child.exitCode !== null || child.signalCode !== null;

    const finish = (models: CliModelOption[]) => {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
      try {
        child.stdin.end();
      } catch {
        // ignore
      }
      killChildProcessTree(child, isExited, detachedGroup);
      if (isExited()) {
        resolvePromise(models);
        return;
      }
      const exitWait = setTimeout(() => resolvePromise(models), 600);
      exitWait.unref?.();
      child.once("exit", () => {
        exited = true;
        clearTimeout(exitWait);
        resolvePromise(models);
      });
    };

    const onAbort = () => finish([]);
    signal?.addEventListener("abort", onAbort, { once: true });

    timer = setTimeout(() => finish([]), CODEX_APP_SERVER_PROBE_TIMEOUT_MS);
    timer.unref?.();

    const writeLine = (payload: unknown) => {
      if (settled || isExited()) return;
      try {
        child.stdin.write(`${JSON.stringify(payload)}\n`);
      } catch {
        finish([]);
      }
    };

    const MAX_PROBE_STDOUT_BYTES = 2 * 1024 * 1024;
    let totalStdoutBytes = 0;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (settled) return;
      totalStdoutBytes += Buffer.byteLength(chunk, "utf8");
      if (totalStdoutBytes > MAX_PROBE_STDOUT_BYTES) {
        stdoutBuf = "";
        finish([]);
        return;
      }
      stdoutBuf += chunk;
      let nl: number;
      while ((nl = stdoutBuf.indexOf("\n")) >= 0) {
        const line = stdoutBuf.slice(0, nl).trim();
        stdoutBuf = stdoutBuf.slice(nl + 1);
        if (!line || !line.startsWith("{")) continue;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }

        const isResponse =
          ("result" in msg || "error" in msg) && !("method" in msg && msg.method);

        if (!initializedAcked && msg.id === 1 && isResponse) {
          if (msg.error) {
            finish([]);
            return;
          }
          initializedAcked = true;
          writeLine({ jsonrpc: "2.0", method: "initialized", params: {} });
          writeLine({ jsonrpc: "2.0", id: 2, method: "model/list", params: {} });
          continue;
        }

        if (msg.id === 2 && isResponse) {
          if (msg.error) {
            finish([]);
            return;
          }
          const resultObj =
            msg.result && typeof msg.result === "object"
              ? (msg.result as Record<string, unknown>)
              : undefined;
          const dataArr = Array.isArray(resultObj?.data) ? resultObj.data.slice(0, 200) : [];
          const out: CliModelOption[] = [];
          for (const item of dataArr) {
            const parsed = parseCodexModelItem(item);
            if (parsed && !out.some((m) => m.id === parsed.id)) {
              out.push(parsed);
            }
          }
          finish(out);
          return;
        }
      }
    });

    child.on("error", () => {
      exited = true;
      finish([]);
    });
    child.on("close", () => {
      exited = true;
      finish([]);
    });

    writeLine({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        clientInfo: { name: "centaurea", title: "Centaurea", version: "0.4.0" }
      }
    });
  });
}

export function hasCodexAuth(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.OPENAI_API_KEY?.trim() || env.CODEX_API_KEY?.trim()) return true;
  const codexHome = env.CODEX_HOME?.trim() || join(env.HOME || env.USERPROFILE || homedir(), ".codex");
  return existsSync(join(codexHome, "auth.json"));
}

export class CodexCliDriver implements CliDriver {
  private readonly env: NodeJS.ProcessEnv;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    this.env = env;
  }

  async probe(instance: CliInstanceInfo, signal?: AbortSignal): Promise<CliProbeResult> {
    const customOnlyModels = mergeModelOptions([], instance.customConfig?.customModels);
    if (!instance.available || !instance.commandPath) {
      return {
        cliId: instance.id,
        status: "not_installed",
        available: false,
        models: customOnlyModels,
        defaultModelId: instance.customConfig?.defaultModel ?? customOnlyModels[0]?.id,
        commandPath: null,
        message: "未检测到 codex CLI"
      };
    }

    const effectiveEnv = buildExternalCliEnv(this.env, instance.customConfig?.envVars);
    let version: string | undefined;
    try {
      const res = await streamCliProcess(instance.commandPath, ["--version"], {
        cwd: tmpdir(),
        env: effectiveEnv,
        signal,
        timeoutMs: 6_000
      });
      if (res.exitCode !== 0 && !res.stdout.trim()) {
        return {
          cliId: instance.id,
          status: "error",
          available: true,
          models: customOnlyModels,
          commandPath: instance.commandPath,
          message: res.stderr.trim() || `codex --version 退出码 ${res.exitCode}`,
          probedAt: new Date().toISOString()
        };
      }
      version = res.stdout.trim().split(/\r?\n/)[0]?.slice(0, 64) || undefined;
    } catch (err) {
      return {
        cliId: instance.id,
        status: "error",
        available: true,
        models: customOnlyModels,
        commandPath: instance.commandPath,
        message: err instanceof Error ? err.message : String(err),
        probedAt: new Date().toISOString()
      };
    }

    if (!hasCodexAuth(effectiveEnv)) {
      return {
        cliId: instance.id,
        status: "auth_required",
        available: true,
        authHint: CODEX_AUTH_HINT,
        models: customOnlyModels,
        defaultModelId: instance.customConfig?.defaultModel ?? customOnlyModels[0]?.id,
        version,
        commandPath: instance.commandPath,
        message: "已安装 Codex CLI，但尚未检测到登录态（~/.codex/auth.json）",
        probedAt: new Date().toISOString()
      };
    }

    const probedModels = await probeCodexAppServerModels(instance.commandPath, effectiveEnv, signal);
    const models = mergeModelOptions(probedModels, instance.customConfig?.customModels);
    const probedDefault = probedModels.find((m) => m.isDefault)?.id ?? probedModels[0]?.id;

    return {
      cliId: instance.id,
      status: "ready",
      available: true,
      models,
      defaultModelId: instance.customConfig?.defaultModel ?? probedDefault ?? models[0]?.id,
      version,
      commandPath: instance.commandPath,
      message:
        models.length > 0
          ? `已就绪 · ${models.length} 个模型`
          : "已就绪（未探测到模型列表，可手动输入模型）",
      probedAt: new Date().toISOString()
    };
  }

  async runChatTurn(input: CliDriverTurnInput): Promise<{ text: string; thought: string }> {
    if (!input.instance.commandPath) {
      throw new Error("未检测到 codex 可执行文件");
    }

    const args = [
      "exec",
      "--json",
      "--sandbox",
      "read-only",
      "--skip-git-repo-check",
      "-c",
      `mcp_servers.novel_studio.url=${JSON.stringify(input.mcpUrl)}`,
      "-c",
      'mcp_servers.novel_studio.bearer_token_env_var="NOVEL_STUDIO_CODEX_MCP_TOKEN"'
    ];

    appendCodexModelAndEffortArgs(args, input.instance, input.modelId, input.reasoningEffort);

    const prompt = formatExternalCliPrompt({
      systemPrompt: input.systemPrompt,
      historyMessages: input.historyMessages,
      userPrompt: input.userPrompt
    });
    const env = buildExternalCliEnv(this.env, {
      ...(input.instance.customConfig?.envVars ?? {}),
      NOVEL_STUDIO_CODEX_MCP_TOKEN: input.mcpToken
    });

    return executeCodexJsonl({
      command: input.instance.commandPath,
      args,
      cwd: input.cwd,
      env,
      prompt,
      signal: input.signal,
      timeoutMs: 180_000,
      onDelta: input.onDelta,
      onThought: input.onThought,
      onToolStep: input.onToolStep
    });
  }

  async runExpansion(
    input: CliDriverExpansionInput
  ): Promise<{ text: string; model?: string; provider?: string }> {
    if (!input.instance.commandPath) {
      throw new Error("未检测到 codex 可执行文件");
    }
    mkdirSync(input.scratchCwd, { recursive: true });

    const args = [
      "exec",
      "--json",
      "--sandbox",
      "read-only",
      "--ephemeral",
      "--skip-git-repo-check",
      "-c",
      "mcp_servers={}"
    ];
    const explicitModel = appendCodexModelAndEffortArgs(
      args,
      input.instance,
      input.modelId,
      input.reasoningEffort
    );

    const prompt = `${input.systemPrompt}\n\n严禁调用任何工具或修改文件，只输出扩写正文。\n\n${input.userPayloadJson}`;
    const res = await executeCodexJsonl({
      command: input.instance.commandPath,
      args,
      cwd: input.scratchCwd,
      env: buildExternalCliEnv(this.env, input.instance.customConfig?.envVars),
      prompt,
      signal: input.signal,
      timeoutMs: 90_000,
      onDelta: input.onChunk
    });

    return {
      text: res.text,
      model: explicitModel && explicitModel !== CLI_DEFAULT_MODEL_ID ? explicitModel : undefined,
      provider: input.instance.id
    };
  }
}

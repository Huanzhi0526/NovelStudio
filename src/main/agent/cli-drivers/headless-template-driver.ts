import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import {
  CLI_DEFAULT_MODEL_ID,
  type CliInstanceInfo,
  type CliProbeResult
} from "../../../shared/types";
import { mergeModelOptions } from "./acp-generic-driver";
import { streamCliProcess } from "./subprocess-runner";
import {
  buildExternalCliEnv,
  formatExternalCliPrompt,
  type CliDriver,
  type CliDriverExpansionInput,
  type CliDriverTurnInput
} from "./types";

export interface TemplateSubstitutionResult {
  args: string[];
  usedPromptPlaceholder: boolean;
  usedSystemPlaceholder: boolean;
}

export function resolveHeadlessArgs(
  rawArgs: readonly string[],
  tokens: { prompt: string; model?: string; system?: string }
): TemplateSubstitutionResult {
  const hasExplicitModel = Boolean(tokens.model && tokens.model !== CLI_DEFAULT_MODEL_ID);
  const resolved: string[] = [];
  let usedPromptPlaceholder = false;
  let usedSystemPlaceholder = false;

  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i];
    if (arg === "{{model}}" && !hasExplicitModel) {
      // Drop preceding --model / -m flag when model is CLI default
      if (resolved.length > 0 && /^(-m|--model)$/i.test(resolved[resolved.length - 1])) {
        resolved.pop();
      }
      continue;
    }
    if (!hasExplicitModel && /^(?:-m|--model)=\{\{model\}\}$/i.test(arg)) {
      continue;
    }

    let next = arg;
    if (next.includes("{{prompt}}")) {
      usedPromptPlaceholder = true;
      next = next.split("{{prompt}}").join(tokens.prompt);
    }
    if (next.includes("{{system}}")) {
      usedSystemPlaceholder = true;
      next = next.split("{{system}}").join(tokens.system ?? "");
    }
    if (next.includes("{{model}}")) {
      next = next.split("{{model}}").join(hasExplicitModel ? tokens.model! : "");
    }
    resolved.push(next);
  }

  return { args: resolved, usedPromptPlaceholder, usedSystemPlaceholder };
}

export function extractJsonStreamDelta(line: string): {
  delta?: string;
  finalText?: string;
  error?: string;
} {
  if (!line.startsWith("{")) return {};
  try {
    const obj = JSON.parse(line) as Record<string, unknown>;
    if (obj.type === "error" || obj.error) {
      const errObj = obj.error as Record<string, unknown> | string | undefined;
      const msg =
        typeof errObj === "string"
          ? errObj
          : typeof errObj?.message === "string"
            ? errObj.message
            : typeof obj.message === "string"
              ? obj.message
              : "外部 CLI 返回错误";
      return { error: msg };
    }
    if (typeof obj.delta === "string") return { delta: obj.delta };
    if (
      obj.delta &&
      typeof obj.delta === "object" &&
      typeof (obj.delta as Record<string, unknown>).text === "string"
    ) {
      return { delta: String((obj.delta as Record<string, unknown>).text) };
    }
    if (typeof obj.text === "string") return { delta: obj.text };
    if (typeof obj.content === "string") return { delta: obj.content };
    if (typeof obj.result === "string") return { finalText: obj.result };
  } catch {
    // not JSONL
  }
  return {};
}

export class HeadlessTemplateDriver implements CliDriver {
  async probe(instance: CliInstanceInfo, signal?: AbortSignal): Promise<CliProbeResult> {
    const models = mergeModelOptions([], instance.customConfig?.customModels);
    if (!instance.available || !instance.commandPath) {
      return {
        cliId: instance.id,
        status: "not_installed",
        available: false,
        models,
        defaultModelId: instance.customConfig?.defaultModel ?? models[0]?.id,
        commandPath: null,
        message: `未检测到 ${instance.command}`
      };
    }

    try {
      const res = await streamCliProcess(instance.commandPath, ["--version"], {
        cwd: tmpdir(),
        env: buildExternalCliEnv(process.env, instance.customConfig?.envVars),
        signal,
        timeoutMs: 5_000
      });
      const version = res.stdout.trim().split(/\r?\n/)[0]?.slice(0, 64) || undefined;
      return {
        cliId: instance.id,
        status: "ready",
        available: true,
        models,
        defaultModelId: instance.customConfig?.defaultModel ?? models[0]?.id,
        version,
        commandPath: instance.commandPath,
        message: models.length > 0 ? `已就绪 · ${models.length} 个模型` : "已就绪（非交互 CLI）",
        probedAt: new Date().toISOString()
      };
    } catch {
      return {
        cliId: instance.id,
        status: "ready",
        available: true,
        models,
        defaultModelId: instance.customConfig?.defaultModel ?? models[0]?.id,
        commandPath: instance.commandPath,
        message: "已检测到可执行文件",
        probedAt: new Date().toISOString()
      };
    }
  }

  async runChatTurn(input: CliDriverTurnInput): Promise<{ text: string; thought: string }> {
    if (!input.instance.commandPath) {
      throw new Error(`未检测到 ${input.instance.name} 可执行文件`);
    }
    const cfg = input.instance.customConfig;
    const rawArgs = cfg?.args ?? [];
    const hasSystemPlaceholder = rawArgs.some((arg) => arg.includes("{{system}}"));
    const combinedPrompt = formatExternalCliPrompt({
      systemPrompt: hasSystemPlaceholder ? undefined : input.systemPrompt,
      historyMessages: input.historyMessages,
      userPrompt: input.userPrompt
    });
    const { args, usedPromptPlaceholder } = resolveHeadlessArgs(rawArgs, {
      prompt: combinedPrompt,
      model: input.modelId,
      system: input.systemPrompt
    });

    const out = await this.executeHeadless({
      command: input.instance.commandPath,
      args,
      cwd: input.cwd,
      envVars: cfg?.envVars,
      stdinText: usedPromptPlaceholder ? undefined : combinedPrompt,
      signal: input.signal,
      timeoutMs: 180_000,
      onDelta: input.onDelta
    });

    return { text: out, thought: "" };
  }

  async runExpansion(
    input: CliDriverExpansionInput
  ): Promise<{ text: string; model?: string; provider?: string }> {
    if (!input.instance.commandPath) {
      throw new Error(`未检测到 ${input.instance.name} 可执行文件`);
    }
    mkdirSync(input.scratchCwd, { recursive: true });
    const cfg = input.instance.customConfig;
    const rawArgs = cfg?.expansionArgs?.length ? cfg.expansionArgs : cfg?.args ?? [];
    const hasSystemPlaceholder = rawArgs.some((arg) => arg.includes("{{system}}"));
    const prompt = hasSystemPlaceholder
      ? `严禁调用任何工具或修改文件，只输出扩写正文。\n\n${input.userPayloadJson}`
      : `${input.systemPrompt}\n\n严禁调用任何工具或修改文件，只输出扩写正文。\n\n${input.userPayloadJson}`;
    const { args, usedPromptPlaceholder } = resolveHeadlessArgs(rawArgs, {
      prompt,
      model: input.modelId,
      system: input.systemPrompt
    });

    const out = await this.executeHeadless({
      command: input.instance.commandPath,
      args,
      cwd: input.scratchCwd,
      envVars: cfg?.envVars,
      stdinText: usedPromptPlaceholder ? undefined : prompt,
      signal: input.signal,
      timeoutMs: 90_000,
      onDelta: input.onChunk
    });

    const explicitModel = input.modelId?.trim();
    return {
      text: out,
      model: explicitModel && explicitModel !== CLI_DEFAULT_MODEL_ID ? explicitModel : undefined,
      provider: input.instance.id
    };
  }

  private async executeHeadless(params: {
    command: string;
    args: string[];
    cwd: string;
    envVars?: Record<string, string>;
    stdinText?: string;
    signal: AbortSignal;
    timeoutMs: number;
    onDelta: (delta: string) => void;
  }): Promise<string> {
    let streamedText = "";
    let snapshotText = "";
    let streamErr: string | null = null;
    let mode = "unknown" as "unknown" | "jsonl" | "raw";
    let pendingBuf = "";

    const processJsonLine = (rawLine: string) => {
      const line = rawLine.trim();
      if (!line) return;
      const parsed = extractJsonStreamDelta(line);
      if (parsed.error) {
        streamErr = parsed.error;
        return;
      }
      if (parsed.delta) {
        streamedText += parsed.delta;
        params.onDelta(parsed.delta);
        return;
      }
      if (parsed.finalText) {
        snapshotText = parsed.finalText;
        return;
      }
      // Fallback: non-JSON trailing text emitted alongside JSON stream
      if (!line.startsWith("{")) {
        const piece = `${line}\n`;
        streamedText += piece;
        params.onDelta(piece);
      }
    };

    const res = await streamCliProcess(params.command, params.args, {
      cwd: params.cwd,
      env: buildExternalCliEnv(process.env, params.envVars),
      stdinText: params.stdinText,
      signal: params.signal,
      timeoutMs: params.timeoutMs,
      onStdoutChunk: (chunk) => {
        if (mode === "raw") {
          streamedText += chunk;
          params.onDelta(chunk);
          return;
        }
        pendingBuf += chunk;
        if (mode === "unknown") {
          const trimmedStart = pendingBuf.trimStart();
          if (!trimmedStart) return;
          if (trimmedStart.startsWith("{")) {
            mode = "jsonl";
          } else {
            mode = "raw";
            const outChunk = pendingBuf;
            pendingBuf = "";
            streamedText += outChunk;
            params.onDelta(outChunk);
            return;
          }
        }
        // mode === "jsonl"
        let nl: number;
        while ((nl = pendingBuf.indexOf("\n")) >= 0) {
          const line = pendingBuf.slice(0, nl);
          pendingBuf = pendingBuf.slice(nl + 1);
          processJsonLine(line);
        }
      }
    });

    if (mode === "jsonl" && pendingBuf.trim()) {
      processJsonLine(pendingBuf);
      pendingBuf = "";
    } else if (mode === "unknown" && pendingBuf) {
      streamedText += pendingBuf;
      params.onDelta(pendingBuf);
      pendingBuf = "";
    }

    if (streamErr) throw new Error(streamErr);
    if (res.exitCode !== 0) {
      throw new Error(res.stderr.trim() || `外部 CLI 退出码 ${res.exitCode}`);
    }

    const fallbackRaw = mode === "jsonl" ? "" : res.stdout;
    const finalOut = (streamedText || snapshotText || fallbackRaw).trim();
    if (finalOut && !streamedText && snapshotText) {
      params.onDelta(finalOut);
    }
    return finalOut;
  }
}

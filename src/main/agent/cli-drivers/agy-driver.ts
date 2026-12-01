import { mkdirSync } from "node:fs";
import {
  CLI_DEFAULT_MODEL_ID,
  type CliInstanceInfo,
  type CliModelOption,
  type CliProbeResult
} from "../../../shared/types";
import { resolveEffectiveCliModelAndEffort } from "../../../shared/model-normalizer";
import {
  AcpGenericDriver,
  isAcpAuthError,
  mergeModelOptions
} from "./acp-generic-driver";
import { streamCliProcess } from "./subprocess-runner";
import {
  assertSafeCliModelId,
  buildExternalCliEnv,
  type CliDriverExpansionInput
} from "./types";

const AGY_AUTH_HINT = "请在终端运行 agy 完成登录后重试";
const MAX_AGY_CLI_PROMPT_CHARS = 4_000;

export function parseAgyModelsOutput(stdout: string): CliModelOption[] {
  const trimmed = stdout.trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    const arr = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object" && Array.isArray((parsed as { models?: unknown }).models)
        ? ((parsed as { models: unknown[] }).models)
        : [];
    const out: CliModelOption[] = [];
    for (const item of arr) {
      if (typeof item === "string" && item.trim()) {
        out.push({ id: item.trim(), name: item.trim(), source: "probed" });
      } else if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>;
        const id =
          (typeof rec.id === "string" && rec.id.trim()) ||
          (typeof rec.modelId === "string" && rec.modelId.trim()) ||
          "";
        if (id && !out.some((m) => m.id === id)) {
          out.push({
            id,
            name: (typeof rec.name === "string" && rec.name.trim()) || id,
            source: "probed"
          });
        }
      }
    }
    if (out.length > 0) return out;
  } catch {
    // fall through to line-oriented parsing
  }

  const models: CliModelOption[] = [];
  for (const rawLine of trimmed.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^available|models?:|---/i.test(line)) continue;
    const token = line.replace(/^[-*•]\s*/, "").split(/\s+/)[0]?.trim();
    if (token && /^[a-z0-9][a-z0-9._:/-]{1,80}$/i.test(token) && !models.some((m) => m.id === token)) {
      models.push({ id: token, name: token, source: "probed" });
    }
  }
  return models;
}

export function extractAgyStreamJsonText(line: string): {
  delta?: string;
  finalText?: string;
  error?: string;
} {
  try {
    const obj = JSON.parse(line) as Record<string, unknown>;
    if (obj.type === "error" || (obj.is_error === true && typeof obj.result === "string")) {
      return { error: String(obj.message || obj.error || obj.result || "agy 执行失败") };
    }
    if (obj.type === "content_block_delta" && obj.delta && typeof obj.delta === "object") {
      const text = (obj.delta as Record<string, unknown>).text;
      if (typeof text === "string") return { delta: text };
    }
    if (typeof obj.delta === "string") {
      return { delta: obj.delta };
    }
    if (obj.type === "assistant" && obj.message && typeof obj.message === "object") {
      const content = (obj.message as Record<string, unknown>).content;
      if (Array.isArray(content)) {
        const texts = content
          .map((b) =>
            b && typeof b === "object" && (b as Record<string, unknown>).type === "text"
              ? String((b as Record<string, unknown>).text ?? "")
              : ""
          )
          .filter(Boolean);
        if (texts.length > 0) return { finalText: texts.join("") };
      } else if (typeof content === "string") {
        return { finalText: content };
      }
    }
    if (obj.type === "result" && typeof obj.result === "string") {
      return { finalText: obj.result };
    }
    if (typeof obj.text === "string") {
      return { delta: obj.text };
    }
  } catch {
    // non-json line handled by caller
  }
  return {};
}

export class AgyCliDriver extends AcpGenericDriver {
  constructor() {
    super(AGY_AUTH_HINT);
  }

  override async probe(instance: CliInstanceInfo, signal?: AbortSignal): Promise<CliProbeResult> {
    const baseProbe = await super.probe(instance, signal);
    if (!instance.available || !instance.commandPath) {
      return baseProbe;
    }
    if (baseProbe.status === "auth_required") {
      return { ...baseProbe, authHint: AGY_AUTH_HINT };
    }

    if (baseProbe.models.length === 0) {
      try {
        const res = await streamCliProcess(instance.commandPath, ["models"], {
          cwd: process.cwd(),
          env: buildExternalCliEnv(process.env, instance.customConfig?.envVars),
          signal,
          timeoutMs: 6_000
        });
        if (isAcpAuthError(res.stderr, res.stdout)) {
          return {
            ...baseProbe,
            status: "auth_required",
            authHint: AGY_AUTH_HINT,
            message: "检测到 Antigravity CLI 尚未登录"
          };
        }
        if (res.exitCode === 0) {
          const parsed = parseAgyModelsOutput(res.stdout);
          if (parsed.length > 0) {
            const models = mergeModelOptions(parsed, instance.customConfig?.customModels);
            return {
              ...baseProbe,
              status: "ready",
              models,
              defaultModelId: baseProbe.defaultModelId ?? models[0]?.id,
              message: `已就绪 · ${models.length} 个模型`
            };
          }
        }
      } catch {
        // ignore fallback probe failure
      }
    }

    return baseProbe;
  }

  override async runExpansion(
    input: CliDriverExpansionInput
  ): Promise<{ text: string; model?: string; provider?: string }> {
    if (!input.instance.commandPath) {
      throw new Error("未检测到 agy 可执行文件");
    }
    mkdirSync(input.scratchCwd, { recursive: true });

    const prompt = `${input.systemPrompt}\n\n严禁调用任何工具或修改文件，只输出扩写正文。\n\n${input.userPayloadJson}`;
    if (prompt.length > MAX_AGY_CLI_PROMPT_CHARS) {
      return super.runExpansion(input);
    }

    const { effectiveModelId, effectiveEffort } = resolveEffectiveCliModelAndEffort(
      "agy",
      input.instance.probe.models,
      input.modelId,
      input.reasoningEffort
    );
    const explicitModel =
      effectiveModelId && effectiveModelId !== CLI_DEFAULT_MODEL_ID
        ? assertSafeCliModelId(effectiveModelId)
        : "";
    const modelArgs = explicitModel ? ["--model", explicitModel] : [];
    const effortArgs =
      effectiveEffort && effectiveEffort !== "off" ? ["--effort", effectiveEffort] : [];

    const args = [
      "--output-format",
      "stream-json",
      "--sandbox",
      "--disable-slash-commands",
      ...modelArgs,
      ...effortArgs,
      "-p",
      prompt
    ];

    let deltaText = "";
    let lastSnapshotText = "";
    let plainFallback = "";
    let streamError: string | null = null;

    const res = await streamCliProcess(input.instance.commandPath, args, {
      cwd: input.scratchCwd,
      env: buildExternalCliEnv(process.env, input.instance.customConfig?.envVars),
      signal: input.signal,
      timeoutMs: 90_000,
      onStdoutLine: (line) => {
        const parsed = extractAgyStreamJsonText(line);
        if (parsed.error) {
          streamError = parsed.error;
          return;
        }
        if (parsed.delta) {
          deltaText += parsed.delta;
          input.onChunk(parsed.delta);
          return;
        }
        if (parsed.finalText) {
          lastSnapshotText = parsed.finalText;
          return;
        }
        if (!line.startsWith("{")) {
          plainFallback += (plainFallback ? "\n" : "") + line;
          input.onChunk(line);
        }
      }
    });

    if (streamError) {
      if (isAcpAuthError(streamError, res.stderr)) {
        throw new Error(`${streamError}（${AGY_AUTH_HINT}）`);
      }
      throw new Error(streamError);
    }

    if (res.exitCode !== 0) {
      if (isAcpAuthError(res.stderr, res.stdout)) {
        throw new Error(`Antigravity CLI 需要登录：${AGY_AUTH_HINT}`);
      }
      throw new Error(res.stderr.trim() || `agy 退出码 ${res.exitCode}`);
    }

    const finalOut = (deltaText || lastSnapshotText || plainFallback).trim();
    if (finalOut && !deltaText && lastSnapshotText) {
      input.onChunk(finalOut);
    }

    return {
      text: finalOut,
      model: explicitModel && explicitModel !== CLI_DEFAULT_MODEL_ID ? explicitModel : undefined,
      provider: input.instance.id
    };
  }
}

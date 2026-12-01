import { existsSync, mkdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  CLI_DEFAULT_MODEL_ID,
  type AssistantToolStep,
  type CliInstanceInfo,
  type CliModelOption,
  type CliProbeResult
} from "../../../shared/types";
import { resolveEffectiveCliModelAndEffort } from "../../../shared/model-normalizer";
import { mergeModelOptions } from "./acp-generic-driver";
import { streamCliProcess } from "./subprocess-runner";
import {
  assertSafeCliModelId,
  buildExternalCliEnv,
  formatExternalCliPrompt,
  type CliDriver,
  type CliDriverExpansionInput,
  type CliDriverTurnInput
} from "./types";

const CODEX_AUTH_HINT = "请在终端运行 codex login 完成登录后重试";

export const CODEX_CURATED_MODELS: readonly CliModelOption[] = [
  { id: "gpt-5.4", name: "GPT-5.4", description: "Codex 最新旗舰模型", source: "curated" },
  { id: "gpt-5.3-codex", name: "GPT-5.3 Codex", description: "均衡代码与分析模型", source: "curated" },
  { id: "gpt-5.2-codex", name: "GPT-5.2 Codex", description: "稳定长文本版本", source: "curated" },
  { id: "o3", name: "o3", description: "深度推理模型", source: "curated" },
  { id: "o4-mini", name: "o4-mini", description: "快速推理模型", source: "curated" }
];

export interface CodexParsedEvent {
  itemId?: string;
  textDelta?: string;
  snapshotText?: string;
  thoughtDelta?: string;
  toolStep?: AssistantToolStep;
  error?: string;
  transientError?: string;
}

export function parseCodexJsonlLine(line: string): CodexParsedEvent {
  if (!line.startsWith("{")) return {};
  try {
    const obj = JSON.parse(line) as Record<string, unknown>;
    const type = typeof obj.type === "string" ? obj.type : "";

    if (type === "error") {
      const msg =
        typeof obj.message === "string"
          ? obj.message
          : typeof obj.error === "string"
            ? obj.error
            : JSON.stringify(obj);
      // Codex emits top-level `error` for transient reconnect notices; treat as non-fatal unless turn fails
      if (/reconnect|retrying/i.test(msg)) {
        return { transientError: msg };
      }
      return { error: msg };
    }

    if (type === "turn.failed") {
      const errObj = obj.error as Record<string, unknown> | undefined;
      const msg =
        typeof errObj?.message === "string"
          ? errObj.message
          : typeof obj.message === "string"
            ? obj.message
            : "Codex 本轮执行失败";
      return { error: msg };
    }

    if (type === "agent_message" || type === "agent_message_delta") {
      const txt =
        typeof obj.delta === "string"
          ? obj.delta
          : typeof obj.text === "string"
            ? obj.text
            : typeof obj.content === "string"
              ? obj.content
              : undefined;
      if (txt) return { textDelta: txt };
    }

    if (type === "reasoning" || type === "reasoning_delta") {
      const txt =
        typeof obj.delta === "string"
          ? obj.delta
          : typeof obj.text === "string"
            ? obj.text
            : typeof obj.summary === "string"
              ? obj.summary
              : undefined;
      if (txt) return { thoughtDelta: txt };
    }

    if (
      (type === "item.started" || type === "item.updated" || type === "item.completed") &&
      obj.item &&
      typeof obj.item === "object"
    ) {
      const item = obj.item as Record<string, unknown>;
      const itemType = typeof item.type === "string" ? item.type : "";
      const itemId = typeof item.id === "string" ? item.id : `codex-${Date.now()}`;

      if (itemType === "agent_message") {
        if (typeof item.delta === "string" && item.delta) {
          return { itemId, textDelta: item.delta };
        }
        const txt = typeof item.text === "string" ? item.text : "";
        if (txt && (type === "item.completed" || type === "item.updated")) {
          return { itemId, snapshotText: txt };
        }
      } else if (itemType === "reasoning") {
        const txt = typeof item.text === "string" ? item.text : "";
        if (txt && type === "item.completed") return { itemId, thoughtDelta: txt };
      } else if (itemType === "mcp_tool_call" || itemType === "command_execution") {
        const status =
          type === "item.completed"
            ? item.status === "failed" || (item.exit_code !== 0 && item.exit_code !== undefined)
              ? "error"
              : "done"
            : "running";
        const toolName =
          typeof item.tool === "string"
            ? item.tool
            : typeof item.name === "string"
              ? item.name
              : itemType;
        return {
          toolStep: {
            id: itemId,
            tool: toolName,
            label:
              itemType === "command_execution"
                ? `终端命令: ${String(item.command ?? "").slice(0, 48)}`
                : `调用 MCP: ${toolName}`,
            status
          }
        };
      }
    }
  } catch {
    // ignore malformed jsonl line
  }
  return {};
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
    const models = mergeModelOptions(CODEX_CURATED_MODELS, instance.customConfig?.customModels);
    if (!instance.available || !instance.commandPath) {
      return {
        cliId: instance.id,
        status: "not_installed",
        available: false,
        models,
        defaultModelId: instance.customConfig?.defaultModel ?? models[0]?.id,
        commandPath: null,
        message: "未检测到 codex CLI"
      };
    }

    let version: string | undefined;
    try {
      const res = await streamCliProcess(instance.commandPath, ["--version"], {
        cwd: tmpdir(),
        env: buildExternalCliEnv(this.env, instance.customConfig?.envVars),
        signal,
        timeoutMs: 6_000
      });
      if (res.exitCode !== 0 && !res.stdout.trim()) {
        return {
          cliId: instance.id,
          status: "error",
          available: true,
          models,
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
        models,
        commandPath: instance.commandPath,
        message: err instanceof Error ? err.message : String(err),
        probedAt: new Date().toISOString()
      };
    }

    if (!hasCodexAuth(this.env)) {
      return {
        cliId: instance.id,
        status: "auth_required",
        available: true,
        authHint: CODEX_AUTH_HINT,
        models,
        defaultModelId: instance.customConfig?.defaultModel ?? models[0]?.id,
        version,
        commandPath: instance.commandPath,
        message: "已安装 Codex CLI，但尚未检测到登录态（~/.codex/auth.json）",
        probedAt: new Date().toISOString()
      };
    }

    return {
      cliId: instance.id,
      status: "ready",
      available: true,
      models,
      defaultModelId: instance.customConfig?.defaultModel ?? models[0]?.id,
      version,
      commandPath: instance.commandPath,
      message: `已就绪 · ${models.length} 个模型`,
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

    const { effectiveModelId, effectiveEffort } = resolveEffectiveCliModelAndEffort(
      "codex",
      input.instance.probe.models,
      input.modelId,
      input.reasoningEffort
    );
    const explicitModel =
      effectiveModelId && effectiveModelId !== CLI_DEFAULT_MODEL_ID
        ? assertSafeCliModelId(effectiveModelId)
        : "";
    if (explicitModel) {
      args.push("-m", explicitModel);
    }
    if (effectiveEffort && effectiveEffort !== "off") {
      args.push("-c", `model_reasoning_effort=${effectiveEffort}`);
    }

    const prompt = formatExternalCliPrompt({
      systemPrompt: input.systemPrompt,
      historyMessages: input.historyMessages,
      userPrompt: input.userPrompt
    });
    const env = buildExternalCliEnv(this.env, {
      ...(input.instance.customConfig?.envVars ?? {}),
      NOVEL_STUDIO_CODEX_MCP_TOKEN: input.mcpToken
    });

    return this.executeCodexJsonl({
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
    const { effectiveModelId, effectiveEffort } = resolveEffectiveCliModelAndEffort(
      "codex",
      input.instance.probe.models,
      input.modelId,
      input.reasoningEffort
    );
    const explicitModel =
      effectiveModelId && effectiveModelId !== CLI_DEFAULT_MODEL_ID
        ? assertSafeCliModelId(effectiveModelId)
        : "";
    if (explicitModel) {
      args.push("-m", explicitModel);
    }
    if (effectiveEffort && effectiveEffort !== "off") {
      args.push("-c", `model_reasoning_effort=${effectiveEffort}`);
    }

    const prompt = `${input.systemPrompt}\n\n严禁调用任何工具或修改文件，只输出扩写正文。\n\n${input.userPayloadJson}`;
    const res = await this.executeCodexJsonl({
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

  private async executeCodexJsonl(params: {
    command: string;
    args: string[];
    cwd: string;
    env: NodeJS.ProcessEnv;
    prompt: string;
    signal: AbortSignal;
    timeoutMs: number;
    onDelta: (delta: string) => void;
    onThought?: (delta: string) => void;
    onToolStep?: (step: AssistantToolStep) => void;
  }): Promise<{ text: string; thought: string }> {
    let text = "";
    let thought = "";
    let fatalError: string | null = null;
    let transientError: string | null = null;
    const emittedByItemId = new Map<string, string>();

    const res = await streamCliProcess(params.command, params.args, {
      cwd: params.cwd,
      env: params.env,
      stdinText: params.prompt,
      signal: params.signal,
      timeoutMs: params.timeoutMs,
      onStdoutLine: (line) => {
        const parsed = parseCodexJsonlLine(line);
        if (parsed.error) {
          fatalError = parsed.error;
          return;
        }
        if (parsed.transientError) {
          transientError = parsed.transientError;
          return;
        }
        if (parsed.thoughtDelta) {
          thought += parsed.thoughtDelta;
          params.onThought?.(parsed.thoughtDelta);
        }
        if (parsed.textDelta) {
          text += parsed.textDelta;
          if (parsed.itemId) {
            emittedByItemId.set(parsed.itemId, (emittedByItemId.get(parsed.itemId) ?? "") + parsed.textDelta);
          }
          params.onDelta(parsed.textDelta);
        } else if (parsed.snapshotText) {
          const key = parsed.itemId ?? "__default__";
          const prev = emittedByItemId.get(key) ?? "";
          let diff = "";
          if (parsed.snapshotText.startsWith(prev)) {
            diff = parsed.snapshotText.slice(prev.length);
          } else if (parsed.snapshotText !== prev) {
            diff = parsed.snapshotText;
          }
          if (diff) {
            emittedByItemId.set(key, parsed.snapshotText);
            text += diff;
            params.onDelta(diff);
          }
        }
        if (parsed.toolStep) {
          params.onToolStep?.(parsed.toolStep);
        }
      }
    });

    if (fatalError) {
      if (/unauthorized|authentication|401|login/i.test(fatalError)) {
        throw new Error(`${fatalError}（${CODEX_AUTH_HINT}）`);
      }
      throw new Error(fatalError);
    }

    if (res.exitCode !== 0) {
      const detail = res.stderr.trim() || transientError || `codex 退出码 ${res.exitCode}`;
      if (/unauthorized|authentication|401|login/i.test(detail)) {
        throw new Error(`${detail}（${CODEX_AUTH_HINT}）`);
      }
      throw new Error(detail);
    }

    if (!text.trim() && transientError) {
      throw new Error(transientError);
    }

    return { text: text.trim(), thought: thought.trim() };
  }
}

import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

const CLAUDE_AUTH_HINT = "请在终端运行 claude 完成登录后重试";

export const CLAUDE_CURATED_MODELS: readonly CliModelOption[] = [
  { id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", description: "主力高速创作与工具调用", source: "curated" },
  { id: "claude-opus-4-1", name: "Claude Opus 4.1", description: "复杂结构与深度推演", source: "curated" },
  { id: "claude-haiku-4-5", name: "Claude Haiku 4.5", description: "轻量极速扩写", source: "curated" }
];

export interface ClaudeParsedEvent {
  textDelta?: string;
  thoughtDelta?: string;
  snapshotText?: string;
  isResultSnapshot?: boolean;
  toolStep?: AssistantToolStep;
  toolResult?: { id: string; isError: boolean };
  error?: string;
}

export function parseClaudeStreamJsonLine(line: string): ClaudeParsedEvent {
  if (!line.startsWith("{")) return {};
  try {
    const obj = JSON.parse(line) as Record<string, unknown>;
    const type = typeof obj.type === "string" ? obj.type : "";

    if (type === "error" || (type === "result" && obj.is_error === true)) {
      const msg =
        typeof obj.result === "string"
          ? obj.result
          : typeof obj.message === "string"
            ? obj.message
            : typeof obj.error === "string"
              ? obj.error
              : "Claude Code CLI 执行失败";
      return { error: msg };
    }

    if (type === "content_block_delta" && obj.delta && typeof obj.delta === "object") {
      const delta = obj.delta as Record<string, unknown>;
      if (delta.type === "text_delta" && typeof delta.text === "string") {
        return { textDelta: delta.text };
      }
      if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
        return { thoughtDelta: delta.thinking };
      }
    }

    if (type === "stream_event" && obj.event && typeof obj.event === "object") {
      const ev = obj.event as Record<string, unknown>;
      if (ev.type === "content_block_delta" && ev.delta && typeof ev.delta === "object") {
        const delta = ev.delta as Record<string, unknown>;
        if (delta.type === "text_delta" && typeof delta.text === "string") {
          return { textDelta: delta.text };
        }
        if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
          return { thoughtDelta: delta.thinking };
        }
      }
    }

    if (type === "assistant" && obj.message && typeof obj.message === "object") {
      const content = (obj.message as Record<string, unknown>).content;
      if (Array.isArray(content)) {
        let textBuf = "";
        let thoughtBuf = "";
        let toolStep: AssistantToolStep | undefined;
        for (const block of content) {
          if (!block || typeof block !== "object") continue;
          const b = block as Record<string, unknown>;
          if (b.type === "text" && typeof b.text === "string") {
            textBuf += b.text;
          } else if (b.type === "thinking" && typeof b.thinking === "string") {
            thoughtBuf += b.thinking;
          } else if (b.type === "tool_use" && typeof b.name === "string") {
            toolStep = {
              id: typeof b.id === "string" ? b.id : `claude-tool-${Date.now()}`,
              tool: b.name,
              label: `调用工具: ${b.name}`,
              status: "running"
            };
          }
        }
        return {
          ...(textBuf ? { snapshotText: textBuf } : {}),
          ...(thoughtBuf ? { thoughtDelta: thoughtBuf } : {}),
          ...(toolStep ? { toolStep } : {})
        };
      }
    }

    if (type === "user" && obj.message && typeof obj.message === "object") {
      const content = (obj.message as Record<string, unknown>).content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (!block || typeof block !== "object") continue;
          const b = block as Record<string, unknown>;
          if (b.type === "tool_result" && typeof b.tool_use_id === "string") {
            return {
              toolResult: {
                id: b.tool_use_id,
                isError: b.is_error === true
              }
            };
          }
        }
      }
    }

    if (type === "result" && typeof obj.result === "string") {
      return { snapshotText: obj.result, isResultSnapshot: true };
    }
  } catch {
    // ignore malformed line
  }
  return {};
}

export function hasClaudeAuth(
  env: NodeJS.ProcessEnv = process.env,
  plat: NodeJS.Platform = process.platform
): boolean {
  if (env.ANTHROPIC_API_KEY?.trim() || env.CLAUDE_CODE_OAUTH_TOKEN?.trim()) return true;
  const home = env.HOME || env.USERPROFILE || homedir();
  if (existsSync(join(home, ".claude", ".credentials.json"))) return true;
  const claudeJson = join(home, ".claude.json");
  if (existsSync(claudeJson)) {
    try {
      const parsed = JSON.parse(readFileSync(claudeJson, "utf8")) as Record<string, unknown>;
      if (parsed.oauthAccount || parsed.primaryApiKey || parsed.hasCompletedOnboarding === true) {
        return true;
      }
    } catch {
      // ignore invalid file
    }
  }
  // On macOS, Claude Code stores OAuth tokens in Keychain rather than ~/.claude/.credentials.json
  if (plat === "darwin") return true;
  return false;
}

export class ClaudeCliDriver implements CliDriver {
  private readonly env: NodeJS.ProcessEnv;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    this.env = env;
  }

  async probe(instance: CliInstanceInfo, signal?: AbortSignal): Promise<CliProbeResult> {
    const models = mergeModelOptions(CLAUDE_CURATED_MODELS, instance.customConfig?.customModels);
    if (!instance.available || !instance.commandPath) {
      return {
        cliId: instance.id,
        status: "not_installed",
        available: false,
        models,
        defaultModelId: instance.customConfig?.defaultModel ?? models[0]?.id,
        commandPath: null,
        message: "未检测到 claude CLI"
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
          message: res.stderr.trim() || `claude --version 退出码 ${res.exitCode}`,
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

    if (!hasClaudeAuth(this.env)) {
      return {
        cliId: instance.id,
        status: "auth_required",
        available: true,
        authHint: CLAUDE_AUTH_HINT,
        models,
        defaultModelId: instance.customConfig?.defaultModel ?? models[0]?.id,
        version,
        commandPath: instance.commandPath,
        message: "已安装 Claude Code CLI，但尚未检测到登录态",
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
      throw new Error("未检测到 claude 可执行文件");
    }
    mkdirSync(input.cwd, { recursive: true });

    // Store bearer-token MCP config in a private OS temp dir with 0600 permissions (never inside the book/session dir)
    const tempDir = mkdtempSync(join(tmpdir(), "ns-claude-mcp-"));
    try {
      chmodSync(tempDir, 0o700);
    } catch {
      // Windows ignores POSIX mode bits
    }
    const mcpConfigPath = join(tempDir, "mcp-config.json");
    writeFileSync(
      mcpConfigPath,
      JSON.stringify(
        {
          mcpServers: {
            novel_studio: {
              type: "http",
              url: input.mcpUrl,
              headers: { Authorization: `Bearer ${input.mcpToken}` }
            }
          }
        },
        null,
        2
      ),
      { encoding: "utf8", mode: 0o600 }
    );

    const args = [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--mcp-config",
      mcpConfigPath,
      "--strict-mcp-config",
      "--allowedTools",
      "mcp__novel_studio",
      "--permission-mode",
      "default",
      "--disallowedTools",
      "Write,Edit,MultiEdit,NotebookEdit,Bash"
    ];
    const { effectiveModelId, effectiveEffort } = resolveEffectiveCliModelAndEffort(
      "claude",
      input.instance.probe.models,
      input.modelId,
      input.reasoningEffort
    );
    const explicitModel =
      effectiveModelId && effectiveModelId !== CLI_DEFAULT_MODEL_ID
        ? assertSafeCliModelId(effectiveModelId)
        : "";
    if (explicitModel) {
      args.push("--model", explicitModel);
    }
    if (effectiveEffort && effectiveEffort !== "off") {
      args.push("--effort", effectiveEffort === "xhigh" ? "high" : effectiveEffort);
    }

    const prompt = formatExternalCliPrompt({
      systemPrompt: input.systemPrompt,
      historyMessages: input.historyMessages,
      userPrompt: input.userPrompt
    });

    try {
      return await this.executeClaudeStream({
        command: input.instance.commandPath,
        args,
        cwd: input.cwd,
        env: buildExternalCliEnv(this.env, input.instance.customConfig?.envVars),
        prompt,
        signal: input.signal,
        timeoutMs: 180_000,
        onDelta: input.onDelta,
        onThought: input.onThought,
        onToolStep: input.onToolStep
      });
    } finally {
      try {
        rmSync(tempDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup failure
      }
    }
  }

  async runExpansion(
    input: CliDriverExpansionInput
  ): Promise<{ text: string; model?: string; provider?: string }> {
    if (!input.instance.commandPath) {
      throw new Error("未检测到 claude 可执行文件");
    }
    mkdirSync(input.scratchCwd, { recursive: true });

    const args = [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--tools",
      "",
      "--strict-mcp-config",
      "--no-session-persistence"
    ];
    const { effectiveModelId, effectiveEffort } = resolveEffectiveCliModelAndEffort(
      "claude",
      input.instance.probe.models,
      input.modelId,
      input.reasoningEffort
    );
    const explicitModel =
      effectiveModelId && effectiveModelId !== CLI_DEFAULT_MODEL_ID
        ? assertSafeCliModelId(effectiveModelId)
        : "";
    if (explicitModel) {
      args.push("--model", explicitModel);
    }
    if (effectiveEffort && effectiveEffort !== "off") {
      args.push("--effort", effectiveEffort === "xhigh" ? "high" : effectiveEffort);
    }

    const prompt = `${input.systemPrompt}\n\n严禁调用任何工具或修改文件，只输出扩写正文。\n\n${input.userPayloadJson}`;
    const res = await this.executeClaudeStream({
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

  private async executeClaudeStream(params: {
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
    let deltaText = "";
    const assistantSnapshots: string[] = [];
    let resultSnapshot = "";
    let thought = "";
    let streamError: string | null = null;
    const toolStepsById = new Map<string, AssistantToolStep>();

    const res = await streamCliProcess(params.command, params.args, {
      cwd: params.cwd,
      env: params.env,
      stdinText: params.prompt,
      signal: params.signal,
      timeoutMs: params.timeoutMs,
      onStdoutLine: (line) => {
        const parsed = parseClaudeStreamJsonLine(line);
        if (parsed.error) {
          streamError = parsed.error;
          return;
        }
        if (parsed.thoughtDelta) {
          thought += parsed.thoughtDelta;
          params.onThought?.(parsed.thoughtDelta);
        }
        if (parsed.textDelta) {
          deltaText += parsed.textDelta;
          params.onDelta(parsed.textDelta);
        }
        if (parsed.snapshotText) {
          if (parsed.isResultSnapshot) {
            resultSnapshot = parsed.snapshotText;
          } else {
            assistantSnapshots.push(parsed.snapshotText);
          }
        }
        if (parsed.toolStep) {
          toolStepsById.set(parsed.toolStep.id, parsed.toolStep);
          params.onToolStep?.(parsed.toolStep);
        }
        if (parsed.toolResult) {
          const prev = toolStepsById.get(parsed.toolResult.id);
          if (prev) {
            const doneStep: AssistantToolStep = {
              ...prev,
              status: parsed.toolResult.isError ? "error" : "done"
            };
            toolStepsById.set(doneStep.id, doneStep);
            params.onToolStep?.(doneStep);
          }
        }
      }
    });

    if (streamError) {
      if (/authentication|not logged in|401|login/i.test(streamError)) {
        throw new Error(`${streamError}（${CLAUDE_AUTH_HINT}）`);
      }
      throw new Error(streamError);
    }

    if (res.exitCode !== 0) {
      const detail = res.stderr.trim() || `claude 退出码 ${res.exitCode}`;
      if (/authentication|not logged in|401|login/i.test(detail)) {
        throw new Error(`${detail}（${CLAUDE_AUTH_HINT}）`);
      }
      throw new Error(detail);
    }

    const combinedSnapshots = assistantSnapshots.join("\n\n").trim() || resultSnapshot.trim();
    const finalText = (deltaText || combinedSnapshots).trim();
    if (finalText && !deltaText && combinedSnapshots) {
      params.onDelta(finalText);
    }

    return { text: finalText, thought: thought.trim() };
  }
}

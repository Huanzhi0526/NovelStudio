import { Agent, type AgentMessage, type AgentTool, type StreamFn } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, Usage } from "@earendil-works/pi-ai";
import type { AssistantToolStep, ReasoningEffortLevel } from "../../shared/types";
import {
  createPiModelFromConnection,
  createPiStreamFn,
  type PiModelConnectionInput
} from "../llm/pi-model-factory";
import {
  BOOK_MCP_TOOLS,
  executeBookMcpTool,
  getToolDisplayMeta,
  type ToolExecutionContext
} from "./mcp-tools";

const DEFAULT_MAX_TOOL_ROUNDS = 14;

const EMPTY_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
};

export interface PiAssistantTurnOptions {
  connection: PiModelConnectionInput;
  reasoningEffort?: ReasoningEffortLevel;
  systemPrompt: string;
  historyMessages: Array<{ role: "user" | "assistant"; content: string }>;
  userPrompt: string;
  toolContext: ToolExecutionContext;
  signal: AbortSignal;
  onDelta: (delta: string) => void;
  onThought: (delta: string) => void;
  onToolStep: (step: AssistantToolStep) => void;
  maxToolRounds?: number;
  disableTools?: boolean;
  allowedToolNames?: readonly string[];
  streamFn?: StreamFn;
}

function extractToolResultText(result: unknown): string | undefined {
  if (!result || typeof result !== "object") return undefined;
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return undefined;
  const texts = content
    .filter(
      (item): item is { type: "text"; text: string } =>
        Boolean(item) &&
        typeof item === "object" &&
        (item as { type?: unknown }).type === "text" &&
        typeof (item as { text?: unknown }).text === "string"
    )
    .map((item) => item.text.trim())
    .filter(Boolean);
  return texts.length > 0 ? texts.join("\n") : undefined;
}

function formatPiRunnerError(rawMessage: string, presetName: string): Error {
  const clean = rawMessage.trim() || "未知模型错误";
  if (/ended without finish_reason|ended without a stop reason/i.test(clean)) {
    return Object.assign(
      new Error("模型流式响应在结束标记前意外截断（STREAM_TRUNCATED），已中止输出与工具执行"),
      { code: "STREAM_TRUNCATED" }
    );
  }
  if (/\b401\b|\b403\b|unauthorized|invalid.*api.?key|authentication/i.test(clean)) {
    return new Error(`${presetName} 鉴权失败（401/403），请检查 API Key 是否有效。`);
  }
  if (/\b402\b|insufficient.?balance|payment required/i.test(clean)) {
    return new Error(`${presetName} 账户余额不足（HTTP 402）。`);
  }
  if (/\b429\b|rate.?limit/i.test(clean)) {
    return new Error(`${presetName} 请求过于频繁或触发限流（HTTP 429），请稍后重试。`);
  }
  return new Error(`模型接口请求失败（${presetName}）：${clean.slice(0, 240)}`);
}

/**
 * Wraps the 16 sandboxed book/reference/web tools directly as in-memory Pi `AgentTool` instances.
 */
export function buildSandboxedBookAgentTools(
  toolContext: ToolExecutionContext,
  allowedToolNames?: readonly string[]
): AgentTool<Record<string, unknown>, unknown>[] {
  const allowSet = allowedToolNames ? new Set(allowedToolNames) : null;
  const specs = allowSet ? BOOK_MCP_TOOLS.filter((spec) => allowSet.has(spec.name)) : BOOK_MCP_TOOLS;
  return specs.map((spec) => ({
    name: spec.name,
    label: getToolDisplayMeta(spec.name).label,
    description: spec.description,
    parameters: spec.inputSchema,
    executionMode: spec.readOnlyHint ? "parallel" : "sequential",
    execute: async (_toolCallId, params, toolSignal) => {
      const args =
        params && typeof params === "object" && !Array.isArray(params)
          ? (params as Record<string, unknown>)
          : {};
      try {
        const value = await executeBookMcpTool(toolContext, spec.name, args, toolSignal);
        return {
          content: [{ type: "text" as const, text: JSON.stringify(value) }],
          details: value
        };
      } catch (err) {
        const code =
          err && typeof err === "object" && "code" in err && typeof err.code === "string"
            ? err.code
            : null;
        const msg = err instanceof Error ? err.message : String(err);
        const fullMessage = code && !msg.includes(code) ? `${code}: ${msg}` : msg;
        throw new Error(fullMessage, { cause: err });
      }
    }
  }));
}

/**
 * Runs a single user turn in-process via `@earendil-works/pi-agent-core` (`Agent`),
 * streaming text/thought deltas, executing sandboxed tools with Checkpoint recording,
 * and honoring `AbortSignal` cancellation.
 */
export async function runPiAssistantTurn(opts: PiAssistantTurnOptions): Promise<{
  text: string;
  thought: string;
}> {
  const { connection, reasoningEffort, systemPrompt, historyMessages, userPrompt, toolContext, signal } = opts;
  signal.throwIfAborted();

  const resolved = createPiModelFromConnection(connection, reasoningEffort);
  const maxToolRounds = Math.max(1, opts.maxToolRounds ?? DEFAULT_MAX_TOOL_ROUNDS);
  const tools = opts.disableTools
    ? []
    : buildSandboxedBookAgentTools(toolContext, opts.allowedToolNames);
  const baseTime = Date.now() - (historyMessages.length + 1) * 1000;

  const initialHistory: AgentMessage[] = historyMessages.map((msg, idx) =>
    msg.role === "user"
      ? {
          role: "user",
          content: msg.content,
          timestamp: baseTime + idx * 1000
        }
      : {
          role: "assistant",
          content: [{ type: "text", text: msg.content }],
          api: resolved.model.api,
          provider: resolved.model.provider,
          model: resolved.model.id,
          usage: EMPTY_USAGE,
          stopReason: "stop",
          timestamp: baseTime + idx * 1000
        }
  );

  let totalText = "";
  let totalThought = "";
  let turnCount = 0;
  let terminalError: { stopReason: "error" | "aborted"; errorMessage?: string } | null = null;
  const stepByToolCallId = new Map<string, AssistantToolStep>();

  const agent = new Agent({
    initialState: {
      systemPrompt,
      model: resolved.model,
      thinkingLevel: resolved.thinkingLevel,
      tools,
      messages: initialHistory
    },
    streamFn: opts.streamFn ?? createPiStreamFn(),
    getApiKey: () => resolved.apiKey,
    toolExecution: "sequential",
    finishTurn: async (turn) => {
      turnCount += 1;
      if (turn.toolResults.length > 0 && turnCount >= maxToolRounds) {
        const notice = "\n\n（已达到单轮工具调用上限，请继续发送指令以推进下一步）";
        totalText += notice;
        opts.onDelta(notice);
        return { action: "end" };
      }
      return undefined;
    }
  });

  const unsubscribe = agent.subscribe((event) => {
    if (event.type === "message_update") {
      const ev = event.assistantMessageEvent;
      if (ev.type === "text_delta" && ev.delta) {
        totalText += ev.delta;
        opts.onDelta(ev.delta);
      } else if (ev.type === "thinking_delta" && ev.delta) {
        totalThought += ev.delta;
        opts.onThought(ev.delta);
      }
      return;
    }

    if (event.type === "tool_execution_start") {
      const argsRecord =
        event.args && typeof event.args === "object" && !Array.isArray(event.args)
          ? (event.args as Record<string, unknown>)
          : {};
      const meta = getToolDisplayMeta(event.toolName, argsRecord);
      const step: AssistantToolStep = {
        id: event.toolCallId,
        tool: event.toolName,
        label: meta.label,
        ...(meta.targetPath ? { targetPath: meta.targetPath } : {}),
        status: "running"
      };
      stepByToolCallId.set(event.toolCallId, step);
      opts.onToolStep({ ...step });
      return;
    }

    if (event.type === "tool_execution_end") {
      const existing = stepByToolCallId.get(event.toolCallId);
      const detail = event.isError ? extractToolResultText(event.result) : undefined;
      const nextStep: AssistantToolStep = {
        ...(existing ?? {
          id: event.toolCallId,
          tool: event.toolName,
          label: getToolDisplayMeta(event.toolName).label
        }),
        status: event.isError ? "error" : "done",
        ...(typeof event.durationMs === "number" ? { durationMs: event.durationMs } : {}),
        ...(detail ? { detail } : {})
      };
      stepByToolCallId.set(event.toolCallId, nextStep);
      opts.onToolStep({ ...nextStep });
      return;
    }

    if (event.type === "message_end" && event.message.role === "assistant") {
      const msg = event.message as AssistantMessage;
      if (msg.stopReason === "error" || msg.stopReason === "aborted") {
        terminalError = {
          stopReason: msg.stopReason,
          errorMessage: msg.errorMessage
        };
      }
    }
  });

  const onAbort = () => {
    agent.abort();
  };
  signal.addEventListener("abort", onAbort, { once: true });

  try {
    await agent.prompt(userPrompt);
    await agent.waitForIdle();
  } finally {
    signal.removeEventListener("abort", onAbort);
    unsubscribe();
  }

  signal.throwIfAborted();

  const displayName = connection.name || connection.preset?.name || "API 接口";

  if (terminalError !== null) {
    const errInfo = terminalError as { stopReason: "error" | "aborted"; errorMessage?: string };
    if (errInfo.stopReason === "aborted") {
      throw new Error(errInfo.errorMessage || "本轮对话已中止");
    }
    throw formatPiRunnerError(errInfo.errorMessage ?? "", displayName);
  }

  if (agent.state.errorMessage) {
    throw formatPiRunnerError(agent.state.errorMessage, displayName);
  }

  return { text: totalText, thought: totalThought };
}

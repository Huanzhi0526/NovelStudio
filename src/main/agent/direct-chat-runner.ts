import { randomUUID } from "node:crypto";
import type { AssistantToolStep } from "../../shared/types";
import {
  buildEndpointUrl,
  isValidEndpointBaseUrl,
  type ResolvedProviderConnection
} from "../llm/provider-presets";
import { parseAnthropicSse, parseOpenAiSse } from "../llm/sse-stream";
import {
  executeBookMcpTool,
  getToolDisplayMeta,
  toAnthropicTools,
  toOpenAiTools,
  type ToolExecutionContext
} from "./mcp-tools";

const MAX_TOOL_ROUNDS = 12;

export interface DirectChatTurnOptions {
  connection: ResolvedProviderConnection;
  systemPrompt: string;
  historyMessages: Array<{ role: "user" | "assistant"; content: string }>;
  userPrompt: string;
  toolContext: ToolExecutionContext;
  signal: AbortSignal;
  onDelta: (delta: string) => void;
  onThought: (delta: string) => void;
  onToolStep: (step: AssistantToolStep) => void;
}

interface ParsedToolCall {
  id: string;
  name: string;
  rawArgs: string;
}

interface StreamTurnResult {
  text: string;
  thought: string;
  toolCalls: ParsedToolCall[];
}

type ToolArgsParseResult =
  | { ok: true; args: Record<string, unknown> }
  | { ok: false; detail: string };

export function parseToolArgsStrict(raw: string): ToolArgsParseResult {
  if (!raw || !raw.trim()) {
    return { ok: false, detail: "工具参数为空或未完整传输" };
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, detail: "工具参数必须是 JSON 对象" };
    }
    return { ok: true, args: parsed as Record<string, unknown> };
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
}

function createStreamTruncatedError(): Error {
  return Object.assign(
    new Error("模型流式响应在结束标记前意外截断（STREAM_TRUNCATED），已中止输出与工具执行"),
    { code: "STREAM_TRUNCATED" }
  );
}

async function streamOpenAiRound(
  conn: ResolvedProviderConnection,
  messages: unknown[],
  signal: AbortSignal,
  onDelta: (d: string) => void,
  onThought: (d: string) => void
): Promise<StreamTurnResult> {
  const endpoint = buildEndpointUrl(conn.baseUrl, "openai");
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "text/event-stream"
  };
  if (conn.apiKey) headers.authorization = `Bearer ${conn.apiKey}`;

  const response = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: conn.model,
      stream: true,
      tools: toOpenAiTools(),
      messages
    }),
    signal
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`模型接口请求失败（HTTP ${response.status}）${detail ? `: ${detail.slice(0, 180)}` : ""}`);
  }

  let text = "";
  let thought = "";
  const tcMap = new Map<number, ParsedToolCall>();

  const sseRes = await parseOpenAiSse(response, signal, {
    onDelta: (d) => {
      text += d;
      onDelta(d);
    },
    onThought: (t) => {
      thought += t;
      onThought(t);
    },
    onToolCallDelta: (tc) => {
      const existing = tcMap.get(tc.index) ?? {
        id: tc.id || `call_${tc.index}_${randomUUID().slice(0, 8)}`,
        name: "",
        rawArgs: ""
      };
      if (tc.id) existing.id = tc.id;
      if (tc.name) existing.name += tc.name;
      if (tc.arguments) existing.rawArgs += tc.arguments;
      tcMap.set(tc.index, existing);
    }
  });

  if (!sseRes.completed && !signal.aborted) {
    throw createStreamTruncatedError();
  }

  return {
    text,
    thought,
    toolCalls: Array.from(tcMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, v]) => v)
      .filter((t) => Boolean(t.name))
  };
}

async function streamAnthropicRound(
  conn: ResolvedProviderConnection,
  systemPrompt: string,
  messages: unknown[],
  signal: AbortSignal,
  onDelta: (d: string) => void,
  onThought: (d: string) => void
): Promise<StreamTurnResult> {
  const endpoint = buildEndpointUrl(conn.baseUrl, "anthropic");
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "text/event-stream",
      "x-api-key": conn.apiKey,
      "anthropic-version": "2023-06-01"
    },
    body: JSON.stringify({
      model: conn.model,
      max_tokens: 4096,
      stream: true,
      system: systemPrompt,
      tools: toAnthropicTools(),
      messages
    }),
    signal
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`Anthropic 接口请求失败（HTTP ${response.status}）${detail ? `: ${detail.slice(0, 180)}` : ""}`);
  }

  let text = "";
  let thought = "";
  const tcByIndex = new Map<
    number,
    ParsedToolCall & {
      hasInputDelta: boolean;
      stopped: boolean;
      initialInput?: Record<string, unknown>;
    }
  >();

  const sseRes = await parseAnthropicSse(response, signal, {
    onDelta: (d) => {
      text += d;
      onDelta(d);
    },
    onThought: (t) => {
      thought += t;
      onThought(t);
    },
    onToolUseStart: (idx, id, name, initialInput) => {
      tcByIndex.set(idx, {
        id: id || `tool_${idx}_${randomUUID().slice(0, 8)}`,
        name,
        rawArgs: "",
        hasInputDelta: false,
        stopped: false,
        initialInput
      });
    },
    onToolInputDelta: (idx, partialJson) => {
      const tc = tcByIndex.get(idx);
      if (tc) {
        tc.hasInputDelta = true;
        tc.rawArgs += partialJson;
      }
    },
    onContentBlockStop: (idx) => {
      const tc = tcByIndex.get(idx);
      if (tc) tc.stopped = true;
    }
  });

  if (!sseRes.completed && !signal.aborted) {
    throw createStreamTruncatedError();
  }

  return {
    text,
    thought,
    toolCalls: Array.from(tcByIndex.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, v]) => ({
        id: v.id,
        name: v.name,
        rawArgs: !v.hasInputDelta && v.stopped && v.initialInput ? JSON.stringify(v.initialInput) : v.rawArgs
      }))
      .filter((t) => Boolean(t.name))
  };
}

/**
 * Built-in direct OpenAI/Anthropic tool-calling chat loop sharing the 16 MCP tool executors.
 */
export async function runDirectChatTurn(opts: DirectChatTurnOptions): Promise<{
  text: string;
  thought: string;
}> {
  const { connection, systemPrompt, historyMessages, userPrompt, toolContext, signal } = opts;

  if (!connection.hasApiKey && !connection.preset.apiKeyOptional) {
    throw new Error(
      `尚未配置 ${connection.preset.name} 的 API Key，请点击左下角设置图标打开向导配置后重试。`
    );
  }
  if (!isValidEndpointBaseUrl(connection.baseUrl)) {
    throw new Error(`模型平台 Base URL 无效: ${connection.baseUrl}`);
  }

  let totalText = "";
  let totalThought = "";

  if (connection.protocol === "anthropic") {
    const messages: unknown[] = [
      ...historyMessages.map((m) => ({ role: m.role, content: m.content })),
      { role: "user", content: userPrompt }
    ];

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      signal.throwIfAborted();
      const res = await streamAnthropicRound(
        connection,
        systemPrompt,
        messages,
        signal,
        (d) => {
          totalText += d;
          opts.onDelta(d);
        },
        (t) => {
          totalThought += t;
          opts.onThought(t);
        }
      );

      if (res.toolCalls.length === 0) {
        return { text: totalText, thought: totalThought };
      }

      const parsedEntries = res.toolCalls.map((tc) => ({
        tc,
        parsed: parseToolArgsStrict(tc.rawArgs)
      }));

      const assistantContent: unknown[] = [];
      if (res.text) assistantContent.push({ type: "text", text: res.text });
      for (const { tc, parsed } of parsedEntries) {
        assistantContent.push({
          type: "tool_use",
          id: tc.id,
          name: tc.name,
          input: parsed.ok ? parsed.args : {}
        });
      }
      messages.push({ role: "assistant", content: assistantContent });

      const toolResults: unknown[] = [];
      for (const { tc, parsed } of parsedEntries) {
        const resultStr = await runValidatedToolCall(tc.name, parsed, toolContext, signal, opts.onToolStep);
        toolResults.push({
          type: "tool_result",
          tool_use_id: tc.id,
          content: resultStr
        });
      }
      messages.push({ role: "user", content: toolResults });
    }
    return { text: totalText, thought: totalThought };
  }

  const messages: unknown[] = [
    { role: "system", content: systemPrompt },
    ...historyMessages.map((m) => ({ role: m.role, content: m.content })),
    { role: "user", content: userPrompt }
  ];

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    signal.throwIfAborted();
    const res = await streamOpenAiRound(
      connection,
      messages,
      signal,
      (d) => {
        totalText += d;
        opts.onDelta(d);
      },
      (t) => {
        totalThought += t;
        opts.onThought(t);
      }
    );

    if (res.toolCalls.length === 0) {
      return { text: totalText, thought: totalThought };
    }

    messages.push({
      role: "assistant",
      content: res.text || null,
      tool_calls: res.toolCalls.map((tc) => ({
        id: tc.id,
        type: "function",
        function: { name: tc.name, arguments: tc.rawArgs || "{}" }
      }))
    });

    for (const tc of res.toolCalls) {
      const parsed = parseToolArgsStrict(tc.rawArgs);
      const resultStr = await runValidatedToolCall(tc.name, parsed, toolContext, signal, opts.onToolStep);
      messages.push({
        role: "tool",
        tool_call_id: tc.id,
        content: resultStr
      });
    }
  }

  return { text: totalText, thought: totalThought };
}

async function runValidatedToolCall(
  name: string,
  parsed: ToolArgsParseResult,
  ctx: ToolExecutionContext,
  signal: AbortSignal,
  onToolStep: (step: AssistantToolStep) => void
): Promise<string> {
  if (!parsed.ok) {
    const errPayload = {
      error: "INVALID_TOOL_ARGUMENTS",
      detail: `工具 ${name} 参数 JSON 解析失败: ${parsed.detail}`
    };
    onToolStep({
      id: randomUUID(),
      tool: name,
      label: `参数解析失败: ${name}`,
      status: "error",
      detail: errPayload.detail
    });
    return JSON.stringify(errPayload);
  }

  const args = parsed.args;
  const meta = getToolDisplayMeta(name, args);
  const step: AssistantToolStep = {
    id: randomUUID(),
    tool: name,
    label: meta.label,
    ...(meta.targetPath ? { targetPath: meta.targetPath } : {}),
    status: "running"
  };
  const started = Date.now();
  onToolStep({ ...step });

  try {
    const value = await executeBookMcpTool(ctx, name, args, signal);
    step.status = "done";
    step.durationMs = Date.now() - started;
    onToolStep({ ...step });
    return JSON.stringify(value);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    step.status = "error";
    step.durationMs = Date.now() - started;
    step.detail = message;
    onToolStep({ ...step });
    return JSON.stringify({ error: message });
  }
}

import { randomUUID } from "node:crypto";
import type { AssistantToolStep } from "../../shared/types";
import {
  buildEndpointUrl,
  isValidEndpointBaseUrl,
  type ResolvedProviderConnection
} from "../llm/provider-presets";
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

function parseToolArgs(raw: string): Record<string, unknown> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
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
  if (!response.body) {
    throw new Error("模型接口未返回流式响应体");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let text = "";
  let thought = "";
  const tcMap = new Map<number, ParsedToolCall>();

  const processBlock = (block: string) => {
    for (const line of block.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      const raw = line.slice(5).trim();
      if (!raw || raw === "[DONE]") continue;
      let json: Record<string, unknown>;
      try {
        json = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (json.error && typeof json.error === "object") {
        const msg = (json.error as Record<string, unknown>).message;
        throw new Error(typeof msg === "string" ? msg : "OpenAI 兼容接口返回错误");
      }
      const choices = Array.isArray(json.choices) ? json.choices : [];
      const first = choices[0] as Record<string, unknown> | undefined;
      const delta = first?.delta as Record<string, unknown> | undefined;
      if (!delta) continue;

      if (typeof delta.reasoning_content === "string" && delta.reasoning_content) {
        thought += delta.reasoning_content;
        onThought(delta.reasoning_content);
      }
      if (typeof delta.content === "string" && delta.content) {
        text += delta.content;
        onDelta(delta.content);
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls as Array<Record<string, unknown>>) {
          const idx = typeof tc.index === "number" ? tc.index : 0;
          const existing = tcMap.get(idx) ?? {
            id: typeof tc.id === "string" && tc.id ? tc.id : `call_${idx}_${randomUUID().slice(0, 8)}`,
            name: "",
            rawArgs: ""
          };
          if (typeof tc.id === "string" && tc.id) existing.id = tc.id;
          const fn = tc.function as Record<string, unknown> | undefined;
          if (typeof fn?.name === "string") existing.name += fn.name;
          if (typeof fn?.arguments === "string") existing.rawArgs += fn.arguments;
          tcMap.set(idx, existing);
        }
      }
    }
  };

  try {
    while (true) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.search(/\r?\n\r?\n/)) >= 0) {
        const block = buffer.slice(0, idx);
        const sepLen = buffer.slice(idx).match(/^\r?\n\r?\n/)?.[0].length ?? 2;
        buffer = buffer.slice(idx + sepLen);
        processBlock(block);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) processBlock(buffer);
  } finally {
    void reader.cancel().catch(() => {});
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
  if (!response.body) {
    throw new Error("Anthropic 接口未返回流式响应体");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let text = "";
  let thought = "";
  const tcByIndex = new Map<number, ParsedToolCall>();

  const processBlock = (block: string) => {
    for (const line of block.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      const raw = line.slice(5).trim();
      if (!raw || raw === "[DONE]") continue;
      let json: Record<string, unknown>;
      try {
        json = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (json.type === "error" && json.error && typeof json.error === "object") {
        const msg = (json.error as Record<string, unknown>).message;
        throw new Error(typeof msg === "string" ? msg : "Anthropic 流式接口错误");
      }
      if (json.type === "content_block_start") {
        const idx = typeof json.index === "number" ? json.index : 0;
        const cb = json.content_block as Record<string, unknown> | undefined;
        if (cb?.type === "tool_use") {
          tcByIndex.set(idx, {
            id: typeof cb.id === "string" ? cb.id : `tool_${idx}_${randomUUID().slice(0, 8)}`,
            name: typeof cb.name === "string" ? cb.name : "",
            rawArgs: ""
          });
        }
      } else if (json.type === "content_block_delta") {
        const idx = typeof json.index === "number" ? json.index : 0;
        const d = json.delta as Record<string, unknown> | undefined;
        if (!d) continue;
        if (d.type === "text_delta" && typeof d.text === "string") {
          text += d.text;
          onDelta(d.text);
        } else if (d.type === "thinking_delta" && typeof d.thinking === "string") {
          thought += d.thinking;
          onThought(d.thinking);
        } else if (d.type === "input_json_delta" && typeof d.partial_json === "string") {
          const tc = tcByIndex.get(idx);
          if (tc) tc.rawArgs += d.partial_json;
        }
      }
    }
  };

  try {
    while (true) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.search(/\r?\n\r?\n/)) >= 0) {
        const block = buffer.slice(0, idx);
        const sepLen = buffer.slice(idx).match(/^\r?\n\r?\n/)?.[0].length ?? 2;
        buffer = buffer.slice(idx + sepLen);
        processBlock(block);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) processBlock(buffer);
  } finally {
    void reader.cancel().catch(() => {});
  }

  return {
    text,
    thought,
    toolCalls: Array.from(tcByIndex.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, v]) => v)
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

      const assistantContent: unknown[] = [];
      if (res.text) assistantContent.push({ type: "text", text: res.text });
      for (const tc of res.toolCalls) {
        assistantContent.push({
          type: "tool_use",
          id: tc.id,
          name: tc.name,
          input: parseToolArgs(tc.rawArgs)
        });
      }
      messages.push({ role: "assistant", content: assistantContent });

      const toolResults: unknown[] = [];
      for (const tc of res.toolCalls) {
        const args = parseToolArgs(tc.rawArgs);
        const resultStr = await runSingleTool(tc.name, args, toolContext, signal, opts.onToolStep);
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
      const args = parseToolArgs(tc.rawArgs);
      const resultStr = await runSingleTool(tc.name, args, toolContext, signal, opts.onToolStep);
      messages.push({
        role: "tool",
        tool_call_id: tc.id,
        content: resultStr
      });
    }
  }

  return { text: totalText, thought: totalThought };
}

async function runSingleTool(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolExecutionContext,
  signal: AbortSignal,
  onToolStep: (step: AssistantToolStep) => void
): Promise<string> {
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

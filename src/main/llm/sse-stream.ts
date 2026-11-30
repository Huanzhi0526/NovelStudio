import type { ProviderProtocol } from "../../shared/types";
import { ExpansionContractError } from "./expansion-contract";

export interface OpenAiToolCallDelta {
  index: number;
  id?: string;
  name?: string;
  arguments?: string;
}

export interface OpenAiSseCallbacks {
  onDelta?: (delta: string) => void;
  onThought?: (delta: string) => void;
  onToolCallDelta?: (tc: OpenAiToolCallDelta) => void;
}

export interface OpenAiSseResult {
  completed: boolean;
  finishReason?: string;
}

export interface AnthropicSseCallbacks {
  onDelta?: (delta: string) => void;
  onThought?: (delta: string) => void;
  onToolUseStart?: (
    index: number,
    id: string,
    name: string,
    initialInput?: Record<string, unknown>
  ) => void;
  onToolInputDelta?: (index: number, partialJson: string) => void;
  onContentBlockStop?: (index: number) => void;
}

export interface AnthropicSseResult {
  completed: boolean;
  stopReason?: string;
}

async function pumpSseBlocks(
  response: Response,
  signal: AbortSignal,
  onBlock: (block: string) => void
): Promise<void> {
  if (!response.body) {
    throw new ExpansionContractError("EXPAND_INVALID_RESPONSE", "服务未返回流式响应体。");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  const readWithAbort = (): Promise<ReadableStreamReadResult<Uint8Array>> => {
    if (signal.aborted) {
      return Promise.reject(new ExpansionContractError("CANCELLED", "请求已取消"));
    }
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(new ExpansionContractError("CANCELLED", "请求已取消"));
      signal.addEventListener("abort", onAbort, { once: true });
      reader.read().then(
        (res) => {
          signal.removeEventListener("abort", onAbort);
          resolve(res);
        },
        (err) => {
          signal.removeEventListener("abort", onAbort);
          reject(err);
        }
      );
    });
  };

  try {
    while (true) {
      if (signal.aborted) {
        throw new ExpansionContractError("CANCELLED", "请求已取消");
      }
      const { value, done } = await readWithAbort();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let sepIdx: number;
      while ((sepIdx = buffer.search(/\r?\n\r?\n/)) >= 0) {
        const block = buffer.slice(0, sepIdx);
        const matchLen = buffer.slice(sepIdx).match(/^\r?\n\r?\n/)?.[0].length ?? 2;
        buffer = buffer.slice(sepIdx + matchLen);
        onBlock(block);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      onBlock(buffer);
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

function extractSseDataLines(block: string): string | null {
  const dataLines: string[] = [];
  for (const line of block.split(/\r?\n/)) {
    if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trimStart());
    }
  }
  if (dataLines.length === 0) return null;
  const dataStr = dataLines.join("\n").trim();
  return dataStr || null;
}

export async function parseOpenAiSse(
  response: Response,
  signal: AbortSignal,
  callbacks: OpenAiSseCallbacks = {}
): Promise<OpenAiSseResult> {
  let sawDone = false;
  let finishReason: string | undefined;

  await pumpSseBlocks(response, signal, (block) => {
    const dataStr = extractSseDataLines(block);
    if (!dataStr) return;
    if (dataStr === "[DONE]") {
      sawDone = true;
      return;
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(dataStr) as Record<string, unknown>;
    } catch {
      return;
    }

    if (parsed.error && typeof parsed.error === "object") {
      const errObj = parsed.error as Record<string, unknown>;
      const msg = typeof errObj.message === "string" ? errObj.message : "流式接口返回错误";
      throw new ExpansionContractError("EXPAND_HTTP_ERROR", msg);
    }

    const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
    const first = choices[0] as Record<string, unknown> | undefined;
    if (typeof first?.finish_reason === "string" && first.finish_reason) {
      finishReason = first.finish_reason;
    }

    const d = first?.delta as Record<string, unknown> | undefined;
    if (typeof d?.reasoning_content === "string" && d.reasoning_content) {
      callbacks.onThought?.(d.reasoning_content);
    }
    if (typeof d?.content === "string" && d.content) {
      callbacks.onDelta?.(d.content);
    } else if (typeof (first?.message as Record<string, unknown> | undefined)?.content === "string") {
      const msgContent = (first!.message as Record<string, unknown>).content as string;
      if (msgContent) callbacks.onDelta?.(msgContent);
    }

    if (Array.isArray(d?.tool_calls)) {
      for (const tc of d.tool_calls as Array<Record<string, unknown>>) {
        const fn = tc.function as Record<string, unknown> | undefined;
        callbacks.onToolCallDelta?.({
          index: typeof tc.index === "number" ? tc.index : 0,
          id: typeof tc.id === "string" ? tc.id : undefined,
          name: typeof fn?.name === "string" ? fn.name : undefined,
          arguments: typeof fn?.arguments === "string" ? fn.arguments : undefined
        });
      }
    }
  });

  return {
    completed: sawDone || Boolean(finishReason),
    ...(finishReason ? { finishReason } : {})
  };
}

export async function parseAnthropicSse(
  response: Response,
  signal: AbortSignal,
  callbacks: AnthropicSseCallbacks = {}
): Promise<AnthropicSseResult> {
  let sawMessageStop = false;
  let protocolInvalid = false;
  let stopReason: string | undefined;
  const openBlocks = new Set<number>();

  await pumpSseBlocks(response, signal, (block) => {
    const dataStr = extractSseDataLines(block);
    if (!dataStr) return;
    if (dataStr === "[DONE]") {
      return;
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(dataStr) as Record<string, unknown>;
    } catch {
      return;
    }

    if (
      (parsed.type === "error" || !parsed.type) &&
      parsed.error &&
      typeof parsed.error === "object"
    ) {
      const errObj = parsed.error as Record<string, unknown>;
      const msg = typeof errObj.message === "string" ? errObj.message : "Anthropic 流式接口错误";
      throw new ExpansionContractError("EXPAND_HTTP_ERROR", msg);
    }

    if (sawMessageStop) {
      protocolInvalid = true;
      return;
    }

    if (parsed.type === "message_stop") {
      if (openBlocks.size > 0) {
        protocolInvalid = true;
      }
      sawMessageStop = true;
    } else if (parsed.type === "message_delta") {
      const d = parsed.delta as Record<string, unknown> | undefined;
      if (typeof d?.stop_reason === "string" && d.stop_reason) {
        stopReason = d.stop_reason;
      }
    } else if (parsed.type === "content_block_start") {
      const idx = typeof parsed.index === "number" ? parsed.index : 0;
      openBlocks.add(idx);
      const cb = parsed.content_block as Record<string, unknown> | undefined;
      if (cb?.type === "tool_use") {
        const initialInput =
          cb.input && typeof cb.input === "object" && !Array.isArray(cb.input)
            ? (cb.input as Record<string, unknown>)
            : undefined;
        callbacks.onToolUseStart?.(
          idx,
          typeof cb.id === "string" ? cb.id : "",
          typeof cb.name === "string" ? cb.name : "",
          initialInput
        );
      }
    } else if (parsed.type === "content_block_stop") {
      const idx = typeof parsed.index === "number" ? parsed.index : 0;
      openBlocks.delete(idx);
      callbacks.onContentBlockStop?.(idx);
    } else if (parsed.type === "content_block_delta") {
      const idx = typeof parsed.index === "number" ? parsed.index : 0;
      const d = parsed.delta as Record<string, unknown> | undefined;
      if (!d) return;
      if (d.type === "text_delta" && typeof d.text === "string") {
        callbacks.onDelta?.(d.text);
      } else if (d.type === "thinking_delta" && typeof d.thinking === "string") {
        callbacks.onThought?.(d.thinking);
      } else if (d.type === "input_json_delta" && typeof d.partial_json === "string") {
        callbacks.onToolInputDelta?.(idx, d.partial_json);
      }
    }
  });

  return {
    completed: sawMessageStop && !protocolInvalid && openBlocks.size === 0,
    ...(stopReason ? { stopReason } : {})
  };
}

export async function readExpansionSseStream(
  response: Response,
  protocol: ProviderProtocol,
  signal: AbortSignal,
  onDelta: (delta: string) => void
): Promise<string> {
  let accumulated = "";
  const append = (delta: string) => {
    accumulated += delta;
    onDelta(delta);
  };

  const result =
    protocol === "anthropic"
      ? await parseAnthropicSse(response, signal, { onDelta: append })
      : await parseOpenAiSse(response, signal, { onDelta: append });

  if (!result.completed && !signal.aborted) {
    throw new ExpansionContractError(
      "STREAM_TRUNCATED",
      "扩写流式响应在完成标记前意外中断（STREAM_TRUNCATED），请重试。"
    );
  }

  return accumulated;
}

export function mapExpansionHttpFailure(status: number, isDeepSeek: boolean): ExpansionContractError {
  if (status === 401 || status === 403) {
    return new ExpansionContractError(
      "EXPAND_AUTH_FAILED",
      "扩写服务拒绝访问（401/403），请检查 API Key 与模型权限。"
    );
  }
  if (isDeepSeek && status === 402) {
    return new ExpansionContractError("EXPAND_BALANCE_REQUIRED", "DeepSeek API 账户余额不足（402）。");
  }
  if (status === 429) {
    return new ExpansionContractError("EXPAND_RATE_LIMITED", "请求过于频繁或触发限流（429），请稍后重试。");
  }
  return new ExpansionContractError("EXPAND_HTTP_ERROR", `扩写服务请求失败（HTTP ${status}）。`);
}

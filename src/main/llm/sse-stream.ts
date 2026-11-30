import type { ProviderProtocol } from "../../shared/types";
import { ExpansionContractError } from "./expansion-contract";

export async function readExpansionSseStream(
  response: Response,
  protocol: ProviderProtocol,
  signal: AbortSignal,
  onDelta: (delta: string) => void
): Promise<string> {
  if (!response.body) {
    throw new ExpansionContractError("EXPAND_INVALID_RESPONSE", "扩写服务未返回流式响应体。");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let accumulated = "";

  const processEventBlock = (block: string) => {
    const dataLines: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return;
    const dataStr = dataLines.join("\n").trim();
    if (!dataStr || dataStr === "[DONE]") return;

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

    let delta = "";
    if (protocol === "anthropic") {
      if (
        parsed.type === "content_block_delta" &&
        parsed.delta &&
        typeof parsed.delta === "object"
      ) {
        const d = parsed.delta as Record<string, unknown>;
        if (d.type === "text_delta" && typeof d.text === "string") {
          delta = d.text;
        }
      }
    } else {
      const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
      const first = choices[0] as Record<string, unknown> | undefined;
      const d = first?.delta as Record<string, unknown> | undefined;
      if (typeof d?.content === "string") {
        delta = d.content;
      } else if (typeof (first?.message as Record<string, unknown> | undefined)?.content === "string") {
        delta = (first!.message as Record<string, unknown>).content as string;
      }
    }

    if (delta) {
      accumulated += delta;
      onDelta(delta);
    }
  };

  const readWithAbort = (): Promise<ReadableStreamReadResult<Uint8Array>> => {
    if (signal.aborted) {
      return Promise.reject(new ExpansionContractError("CANCELLED", "扩写请求已取消"));
    }
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(new ExpansionContractError("CANCELLED", "扩写请求已取消"));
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
        throw new ExpansionContractError("CANCELLED", "扩写请求已取消");
      }
      const { value, done } = await readWithAbort();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let sepIdx: number;
      while ((sepIdx = buffer.search(/\r?\n\r?\n/)) >= 0) {
        const block = buffer.slice(0, sepIdx);
        const matchLen = buffer.slice(sepIdx).match(/^\r?\n\r?\n/)?.[0].length ?? 2;
        buffer = buffer.slice(sepIdx + matchLen);
        processEventBlock(block);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      processEventBlock(buffer);
    }
  } finally {
    void reader.cancel().catch(() => {});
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

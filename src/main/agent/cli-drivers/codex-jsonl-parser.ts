import {
  CLI_DEFAULT_MODEL_ID,
  type AssistantToolStep,
  type CliInstanceInfo,
  type CliModelOption,
  type ReasoningEffortLevel
} from "../../../shared/types";
import {
  normalizeEffortToken,
  REASONING_EFFORT_ORDER,
  resolveEffectiveCliModelAndEffort
} from "../../../shared/model-normalizer";
import { streamCliProcess } from "./subprocess-runner";
import { assertSafeCliModelId } from "./types";

export const CODEX_AUTH_HINT = "请在终端运行 codex login 完成登录后重试";

export interface CodexParsedEvent {
  itemId?: string;
  textDelta?: string;
  snapshotText?: string;
  thoughtDelta?: string;
  toolStep?: AssistantToolStep;
  error?: string;
  transientError?: string;
}

export function parseCodexModelItem(raw: unknown): CliModelOption | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  if (rec.hidden === true) return null;

  const id =
    (typeof rec.model === "string" && rec.model.trim()) ||
    (typeof rec.id === "string" && rec.id.trim()) ||
    "";
  if (!id) return null;

  const name =
    (typeof rec.displayName === "string" && rec.displayName.trim()) ||
    (typeof rec.id === "string" && rec.id.trim()) ||
    id;
  const description =
    typeof rec.description === "string" && rec.description.trim()
      ? rec.description.trim()
      : undefined;

  let supportedEfforts: ReasoningEffortLevel[] | undefined;
  if (Array.isArray(rec.supportedReasoningEfforts)) {
    const effortSet = new Set<ReasoningEffortLevel>();
    for (const entry of rec.supportedReasoningEfforts) {
      const token =
        typeof entry === "string"
          ? entry
          : entry && typeof entry === "object"
            ? String((entry as Record<string, unknown>).reasoningEffort ?? "")
            : "";
      const normalized = normalizeEffortToken(token);
      if (normalized && normalized !== "default") {
        effortSet.add(normalized);
      }
    }
    supportedEfforts = REASONING_EFFORT_ORDER.filter((lvl) => effortSet.has(lvl));
  }

  const rawDefaultEffort =
    typeof rec.defaultReasoningEffort === "string"
      ? normalizeEffortToken(rec.defaultReasoningEffort)
      : null;
  const defaultEffort =
    rawDefaultEffort && rawDefaultEffort !== "default" ? rawDefaultEffort : undefined;

  return {
    id,
    name,
    ...(description ? { description } : {}),
    ...(supportedEfforts !== undefined ? { supportedEfforts } : {}),
    ...(defaultEffort ? { defaultEffort } : {}),
    isDefault: Boolean(rec.isDefault),
    source: "probed"
  };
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
      const itemId =
        typeof item.id === "string" && item.id.trim()
          ? item.id
          : `codex-${itemType || "item"}`;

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

export function appendCodexModelAndEffortArgs(
  args: string[],
  instance: CliInstanceInfo,
  modelId: string,
  reasoningEffort?: ReasoningEffortLevel
): string {
  const { effectiveModelId, effectiveEffort } = resolveEffectiveCliModelAndEffort(
    "codex",
    instance.probe.models,
    modelId,
    reasoningEffort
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
  return explicitModel;
}

export async function executeCodexJsonl(params: {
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

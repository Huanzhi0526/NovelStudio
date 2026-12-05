import type { AssistantToolStep } from "../../../shared/types";
import { streamCliProcess } from "./subprocess-runner";

export const CLAUDE_AUTH_HINT = "请在终端运行 claude 完成登录后重试";

export interface ClaudeParsedEvent {
  messageId?: string;
  isMessageStart?: boolean;
  isMessageStop?: boolean;
  isTurnBoundary?: boolean;
  textDelta?: string;
  thoughtDelta?: string;
  snapshotThought?: string;
  snapshotText?: string;
  isResultSnapshot?: boolean;
  toolStep?: AssistantToolStep;
  toolSteps?: AssistantToolStep[];
  toolResult?: { id: string; isError: boolean };
  error?: string;
}

let claudeToolSeq = 0;

function extractOptionalMessageId(rawMsg: unknown): string | undefined {
  if (!rawMsg || typeof rawMsg !== "object") return undefined;
  const id = (rawMsg as Record<string, unknown>).id;
  return typeof id === "string" && id.trim() ? id.trim() : undefined;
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

    if (type === "message_start") {
      const messageId = extractOptionalMessageId(obj.message);
      return { isMessageStart: true, ...(messageId ? { messageId } : {}) };
    }

    if (type === "message_stop") {
      return { isMessageStop: true };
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
      if (ev.type === "message_start") {
        const messageId = extractOptionalMessageId(ev.message);
        return { isMessageStart: true, ...(messageId ? { messageId } : {}) };
      }
      if (ev.type === "message_stop") {
        return { isMessageStop: true };
      }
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
      const messageId = extractOptionalMessageId(obj.message);
      const content = (obj.message as Record<string, unknown>).content;
      if (Array.isArray(content)) {
        let textBuf = "";
        let thoughtBuf = "";
        const toolSteps: AssistantToolStep[] = [];
        for (const block of content) {
          if (!block || typeof block !== "object") continue;
          const b = block as Record<string, unknown>;
          if (b.type === "text" && typeof b.text === "string") {
            textBuf += b.text;
          } else if (b.type === "thinking" && typeof b.thinking === "string") {
            thoughtBuf += b.thinking;
          } else if (b.type === "tool_use" && typeof b.name === "string") {
            claudeToolSeq += 1;
            toolSteps.push({
              id: typeof b.id === "string" && b.id.trim() ? b.id : `claude-tool-${claudeToolSeq}`,
              tool: b.name,
              label: `调用工具: ${b.name}`,
              status: "running"
            });
          }
        }
        return {
          ...(messageId ? { messageId } : {}),
          ...(textBuf ? { snapshotText: textBuf } : {}),
          ...(thoughtBuf ? { thoughtDelta: thoughtBuf, snapshotThought: thoughtBuf } : {}),
          ...(toolSteps.length > 0 ? { toolStep: toolSteps[0], toolSteps } : {})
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
              isTurnBoundary: true,
              toolResult: {
                id: b.tool_use_id,
                isError: b.is_error === true
              }
            };
          }
        }
      }
      return { isTurnBoundary: true };
    }

    if (type === "result" && typeof obj.result === "string") {
      return { snapshotText: obj.result, isResultSnapshot: true };
    }
  } catch {
    // ignore malformed line
  }
  return {};
}

interface ThoughtSegment {
  key: string;
  hasExplicitId: boolean;
  /** Reconciled thought text seen so far for this logical message (for prefix diffing). */
  reconciled: string;
  emitted: boolean;
  closed: boolean;
  awaitingPostStopSnapshot: boolean;
}

export async function executeClaudeStream(params: {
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
  const thoughtSegmentsById = new Map<string, ThoughtSegment>();
  let activeMessageId: string | null = null;
  let activeThoughtSeg: ThoughtSegment | null = null;
  let lastClosedAnonSeg: ThoughtSegment | null = null;
  let lastEmittedSegmentKey: string | null = null;
  let liveThoughtStream = "";
  let anonThoughtSeq = 0;
  let streamError: string | null = null;
  const toolStepsById = new Map<string, AssistantToolStep>();

  const createThoughtSegment = (explicitId?: string): ThoughtSegment => {
    const key = explicitId ?? `anon-thought-${++anonThoughtSeq}`;
    const seg: ThoughtSegment = {
      key,
      hasExplicitId: Boolean(explicitId),
      reconciled: "",
      emitted: false,
      closed: false,
      awaitingPostStopSnapshot: false
    };
    if (explicitId) thoughtSegmentsById.set(explicitId, seg);
    activeThoughtSeg = seg;
    return seg;
  };

  const emitRawThought = (chunk: string, ownerKey: string): void => {
    if (!chunk) return;
    liveThoughtStream += chunk;
    lastEmittedSegmentKey = ownerKey;
    params.onThought?.(chunk);
  };

  const emitThoughtForSegment = (seg: ThoughtSegment, chunk: string): void => {
    if (!chunk) return;
    const isDetachedLateChunk =
      lastEmittedSegmentKey !== null && lastEmittedSegmentKey !== seg.key;
    if (!seg.emitted) {
      if (liveThoughtStream.length > 0) {
        emitRawThought("\n\n", seg.key);
      }
      seg.emitted = true;
      emitRawThought(chunk, seg.key);
      return;
    }
    if (isDetachedLateChunk) {
      const cleaned = chunk.trimStart();
      if (!cleaned) return;
      emitRawThought("\n\n", seg.key);
      emitRawThought(cleaned, seg.key);
      return;
    }
    emitRawThought(chunk, seg.key);
  };

  const reconcileSnapshotIntoSegment = (seg: ThoughtSegment, snapshot: string): void => {
    if (!snapshot || snapshot === seg.reconciled) return;
    if (snapshot.startsWith(seg.reconciled)) {
      const suffix = snapshot.slice(seg.reconciled.length);
      seg.reconciled = snapshot;
      if (suffix) emitThoughtForSegment(seg, suffix);
    } else if (!seg.reconciled) {
      seg.reconciled = snapshot;
      emitThoughtForSegment(seg, snapshot);
    } else if (seg.reconciled.startsWith(snapshot)) {
      // Stale shorter partial snapshot for an already-streamed segment; ignore.
      return;
    } else if (!seg.reconciled.includes(snapshot)) {
      seg.reconciled = `${seg.reconciled}\n\n${snapshot}`;
      if (liveThoughtStream.length > 0) emitRawThought("\n\n", seg.key);
      emitRawThought(snapshot, seg.key);
    }
  };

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
      if (parsed.messageId) {
        if (lastClosedAnonSeg) lastClosedAnonSeg.awaitingPostStopSnapshot = false;
        lastClosedAnonSeg = null;
      }
      if (parsed.isMessageStart) {
        if (activeThoughtSeg) activeThoughtSeg.closed = true;
        if (lastClosedAnonSeg) lastClosedAnonSeg.awaitingPostStopSnapshot = false;
        activeThoughtSeg = null;
        lastClosedAnonSeg = null;
        activeMessageId = parsed.messageId ?? null;
      }
      if (parsed.isTurnBoundary) {
        if (activeThoughtSeg) activeThoughtSeg.closed = true;
        if (lastClosedAnonSeg) lastClosedAnonSeg.awaitingPostStopSnapshot = false;
        activeThoughtSeg = null;
        lastClosedAnonSeg = null;
        activeMessageId = null;
      } else if (parsed.isMessageStop) {
        if (activeThoughtSeg) {
          activeThoughtSeg.closed = true;
          if (!activeThoughtSeg.hasExplicitId) {
            activeThoughtSeg.awaitingPostStopSnapshot = true;
            lastClosedAnonSeg = activeThoughtSeg;
          }
        }
        activeThoughtSeg = null;
        activeMessageId = null;
      }
      if (parsed.snapshotThought) {
        let seg: ThoughtSegment | undefined;
        if (parsed.messageId) {
          if (lastClosedAnonSeg) lastClosedAnonSeg.awaitingPostStopSnapshot = false;
          lastClosedAnonSeg = null;
          seg = thoughtSegmentsById.get(parsed.messageId);
          if (!seg) {
            if (activeThoughtSeg) activeThoughtSeg.closed = true;
            seg = createThoughtSegment(parsed.messageId);
          }
        } else if (
          activeThoughtSeg &&
          !activeThoughtSeg.closed &&
          !activeThoughtSeg.hasExplicitId &&
          (parsed.snapshotThought.startsWith(activeThoughtSeg.reconciled) ||
            activeThoughtSeg.reconciled.startsWith(parsed.snapshotThought))
        ) {
          seg = activeThoughtSeg;
        } else if (
          lastClosedAnonSeg &&
          lastClosedAnonSeg.awaitingPostStopSnapshot &&
          (parsed.snapshotThought.startsWith(lastClosedAnonSeg.reconciled) ||
            lastClosedAnonSeg.reconciled.startsWith(parsed.snapshotThought))
        ) {
          // Keep post-stop anonymous reconciliation window open across matching stale/exact/complete snapshots.
          seg = lastClosedAnonSeg;
        } else {
          if (activeThoughtSeg) activeThoughtSeg.closed = true;
          if (lastClosedAnonSeg) lastClosedAnonSeg.awaitingPostStopSnapshot = false;
          lastClosedAnonSeg = null;
          seg = createThoughtSegment();
        }
        reconcileSnapshotIntoSegment(seg, parsed.snapshotThought);
      } else if (parsed.thoughtDelta) {
        if (lastClosedAnonSeg) lastClosedAnonSeg.awaitingPostStopSnapshot = false;
        lastClosedAnonSeg = null;
        let seg: ThoughtSegment | undefined;
        if (activeMessageId) {
          seg = thoughtSegmentsById.get(activeMessageId) ?? createThoughtSegment(activeMessageId);
        } else if (activeThoughtSeg && !activeThoughtSeg.closed && !activeThoughtSeg.hasExplicitId) {
          seg = activeThoughtSeg;
        } else {
          seg = createThoughtSegment();
        }
        seg.reconciled += parsed.thoughtDelta;
        emitThoughtForSegment(seg, parsed.thoughtDelta);
      }
      if (parsed.textDelta) {
        deltaText += parsed.textDelta;
        params.onDelta(parsed.textDelta);
      }
      if (parsed.snapshotText) {
        if (parsed.isResultSnapshot) {
          resultSnapshot = parsed.snapshotText;
        } else if (
          assistantSnapshots.length > 0 &&
          parsed.snapshotText.startsWith(assistantSnapshots[assistantSnapshots.length - 1])
        ) {
          // Partial snapshots under --include-partial-messages grow monotonically; replace instead of duplicating.
          assistantSnapshots[assistantSnapshots.length - 1] = parsed.snapshotText;
        } else if (
          assistantSnapshots.length === 0 ||
          assistantSnapshots[assistantSnapshots.length - 1] !== parsed.snapshotText
        ) {
          assistantSnapshots.push(parsed.snapshotText);
        }
      }
      const steps = parsed.toolSteps ?? (parsed.toolStep ? [parsed.toolStep] : []);
      for (const step of steps) {
        toolStepsById.set(step.id, step);
        params.onToolStep?.(step);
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

  const finalThought = liveThoughtStream.trim();

  const combinedSnapshots = assistantSnapshots.join("\n\n").trim() || resultSnapshot.trim();
  const finalText = (deltaText || combinedSnapshots).trim();
  if (finalText && !deltaText && combinedSnapshots) {
    params.onDelta(finalText);
  }

  return { text: finalText, thought: finalThought };
}

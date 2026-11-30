import type {
  CollapsedToolStep,
  DiffSegment,
  LineDiffOp,
  LineDiffResult,
  ToolStepLike
} from "./types";

export interface ComputeLineDiffOptions {
  contextLines?: number;
  maxLines?: number;
}

function splitNormalizedLines(text: string): string[] {
  let normalized = String(text ?? "").replace(/\r\n?/g, "\n");
  if (normalized === "") return [];
  if (normalized.endsWith("\n")) normalized = normalized.slice(0, -1);
  return normalized === "" ? [] : normalized.split("\n");
}

/**
 * Computes line-level diff hunks with context and max line bounds using LCS.
 */
export function computeLineDiff(
  beforeText: string,
  afterText: string,
  opts: ComputeLineDiffOptions = {}
): LineDiffResult {
  const { contextLines = 2, maxLines = 160 } = opts;
  const before = splitNormalizedLines(beforeText);
  const after = splitNormalizedLines(afterText);

  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix++;
  }

  const midBefore = before.slice(prefix, before.length - suffix);
  const midAfter = after.slice(prefix, after.length - suffix);

  const rawOps: LineDiffOp[] = [];
  for (let i = 0; i < prefix; i++) {
    rawOps.push({ type: "context", text: before[i] });
  }

  const m = midBefore.length;
  const n = midAfter.length;
  if (m === 0 && n === 0) {
    // identical
  } else if (m === 0) {
    for (const line of midAfter) rawOps.push({ type: "add", text: line });
  } else if (n === 0) {
    for (const line of midBefore) rawOps.push({ type: "del", text: line });
  } else if (m * n <= 2_500_000) {
    const stride = n + 1;
    const dp = new Int32Array((m + 1) * stride);
    for (let i = m - 1; i >= 0; i--) {
      const row = i * stride;
      const nextRow = (i + 1) * stride;
      for (let j = n - 1; j >= 0; j--) {
        if (midBefore[i] === midAfter[j]) {
          dp[row + j] = dp[nextRow + j + 1] + 1;
        } else {
          const a = dp[nextRow + j];
          const b = dp[row + j + 1];
          dp[row + j] = a >= b ? a : b;
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midBefore[i] === midAfter[j]) {
        rawOps.push({ type: "context", text: midBefore[i] });
        i++;
        j++;
      } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
        rawOps.push({ type: "del", text: midBefore[i] });
        i++;
      } else {
        rawOps.push({ type: "add", text: midAfter[j] });
        j++;
      }
    }
    while (i < m) rawOps.push({ type: "del", text: midBefore[i++] });
    while (j < n) rawOps.push({ type: "add", text: midAfter[j++] });
  } else {
    for (const line of midBefore) rawOps.push({ type: "del", text: line });
    for (const line of midAfter) rawOps.push({ type: "add", text: line });
  }

  for (let i = before.length - suffix; i < before.length; i++) {
    rawOps.push({ type: "context", text: before[i] });
  }

  let addedLines = 0;
  let removedLines = 0;
  const changeIndices: number[] = [];
  for (let i = 0; i < rawOps.length; i++) {
    if (rawOps[i].type === "add") {
      addedLines++;
      changeIndices.push(i);
    } else if (rawOps[i].type === "del") {
      removedLines++;
      changeIndices.push(i);
    }
  }

  if (changeIndices.length === 0) {
    return { addedLines: 0, removedLines: 0, diffLines: [] };
  }

  const keep = new Uint8Array(rawOps.length);
  const ctx = Math.max(0, Math.trunc(contextLines));
  for (const idx of changeIndices) {
    const start = Math.max(0, idx - ctx);
    const end = Math.min(rawOps.length - 1, idx + ctx);
    for (let k = start; k <= end; k++) keep[k] = 1;
  }

  const diffLines: LineDiffOp[] = [];
  const cap = Math.max(1, Math.trunc(maxLines));
  for (let i = 0; i < rawOps.length && diffLines.length < cap; i++) {
    if (keep[i]) diffLines.push(rawOps[i]);
  }

  return { addedLines, removedLines, diffLines };
}

function pushSegment(list: DiffSegment[], text: string, changed: boolean): void {
  if (!text) return;
  const last = list[list.length - 1];
  if (last && last.changed === changed) {
    last.text += text;
  } else {
    list.push({ text, changed });
  }
}

/**
 * Computes character-level inline diff between two single-line strings using LCS.
 * Gracefully degrades to full-line highlighting when either line exceeds 2000 chars.
 */
export function charDiff(
  a: string,
  b: string
): { a: DiffSegment[]; b: DiffSegment[] } {
  if (a === b) {
    return {
      a: a ? [{ text: a, changed: false }] : [],
      b: b ? [{ text: b, changed: false }] : []
    };
  }

  const charsA = [...a];
  const charsB = [...b];

  if (charsA.length > 2000 || charsB.length > 2000) {
    return {
      a: a ? [{ text: a, changed: true }] : [],
      b: b ? [{ text: b, changed: true }] : []
    };
  }

  let prefixLen = 0;
  const minLen = Math.min(charsA.length, charsB.length);
  while (prefixLen < minLen && charsA[prefixLen] === charsB[prefixLen]) {
    prefixLen++;
  }

  let suffixLen = 0;
  while (
    suffixLen < minLen - prefixLen &&
    charsA[charsA.length - 1 - suffixLen] === charsB[charsB.length - 1 - suffixLen]
  ) {
    suffixLen++;
  }

  const prefix = charsA.slice(0, prefixLen).join("");
  const suffix = suffixLen > 0 ? charsA.slice(charsA.length - suffixLen).join("") : "";
  const midA = charsA.slice(prefixLen, charsA.length - suffixLen);
  const midB = charsB.slice(prefixLen, charsB.length - suffixLen);

  const outA: DiffSegment[] = [];
  const outB: DiffSegment[] = [];
  pushSegment(outA, prefix, false);
  pushSegment(outB, prefix, false);

  const m = midA.length;
  const n = midB.length;

  if (m === 0 && n === 0) {
    // Nothing in middle
  } else if (m === 0) {
    pushSegment(outB, midB.join(""), true);
  } else if (n === 0) {
    pushSegment(outA, midA.join(""), true);
  } else if (m * n > 1_000_000) {
    pushSegment(outA, midA.join(""), true);
    pushSegment(outB, midB.join(""), true);
  } else {
    const cols = n + 1;
    const dp = new Uint16Array((m + 1) * cols);
    for (let i = m - 1; i >= 0; i--) {
      const rowOffset = i * cols;
      const nextRowOffset = (i + 1) * cols;
      const chA = midA[i];
      for (let j = n - 1; j >= 0; j--) {
        if (chA === midB[j]) {
          dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
        } else {
          const down = dp[nextRowOffset + j];
          const right = dp[rowOffset + j + 1];
          dp[rowOffset + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        pushSegment(outA, midA[i], false);
        pushSegment(outB, midB[j], false);
        i++;
        j++;
      } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
        pushSegment(outA, midA[i], true);
        i++;
      } else {
        pushSegment(outB, midB[j], true);
        j++;
      }
    }
    while (i < m) pushSegment(outA, midA[i++], true);
    while (j < n) pushSegment(outB, midB[j++], true);
  }

  pushSegment(outA, suffix, false);
  pushSegment(outB, suffix, false);

  return { a: outA, b: outB };
}

/**
 * Collapses consecutive tool steps sharing identical `tool`, `label`, and `targetPath`.
 */
export function collapseToolSteps<T extends ToolStepLike>(
  steps: ReadonlyArray<T>
): Array<CollapsedToolStep<T>> {
  const result: Array<CollapsedToolStep<T>> = [];

  for (const step of steps) {
    const prev = result[result.length - 1];
    const sameKey =
      prev &&
      prev.tool === step.tool &&
      prev.label === step.label &&
      (prev.targetPath ?? "") === (step.targetPath ?? "");

    if (!sameKey) {
      result.push({ ...step, count: 1 });
      continue;
    }

    prev.count += 1;
    if (step.status === "running" || prev.status === "running") {
      prev.status = "running";
    } else if (step.status === "error" || prev.status === "error") {
      prev.status = "error";
    } else {
      prev.status = "done";
    }

    if (typeof step.durationMs === "number") {
      prev.durationMs = (prev.durationMs ?? 0) + step.durationMs;
    }
    if (step.detail) {
      prev.detail = step.detail;
    }
  }

  return result;
}

/**
 * Counts how many active (non-undone) file changes for the same `relPath`
 * appear after `changeId` in chronological message order.
 */
export function countLaterActiveChanges(
  messages: ReadonlyArray<{
    fileChanges?: ReadonlyArray<{
      changeId: string;
      relPath: string;
      undone?: boolean;
    }>;
  }>,
  changeId: string
): number {
  const flat: Array<{ changeId: string; relPath: string; undone?: boolean }> = [];
  for (const msg of messages) {
    if (!Array.isArray(msg?.fileChanges)) continue;
    for (const ch of msg.fileChanges) {
      if (ch && ch.changeId) flat.push(ch);
    }
  }

  const targetIdx = flat.findIndex((c) => c.changeId === changeId);
  if (targetIdx < 0) return 0;

  const targetPath = flat[targetIdx].relPath;
  let count = 0;
  for (let i = targetIdx + 1; i < flat.length; i++) {
    if (flat[i].relPath === targetPath && !flat[i].undone) {
      count++;
    }
  }
  return count;
}

/**
 * Deterministic short FNV-1a hash for book keys.
 */
export function hashBookKey(bookKey: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bookKey.length; i++) {
    hash ^= bookKey.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/**
 * Formats an ISO timestamp as concise Chinese relative time.
 */
export function formatRelativeTime(iso: string, nowMs = Date.now()): string {
  if (!iso || typeof iso !== "string") return "";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";

  const diffMs = nowMs - ts;
  if (diffMs < 60_000 && diffMs >= -60_000) {
    return "刚刚";
  }

  const d = new Date(ts);
  if (diffMs < 0) {
    return `${d.getMonth() + 1}月${d.getDate()}日`;
  }
  if (diffMs < 3_600_000) {
    return `${Math.max(1, Math.floor(diffMs / 60_000))} 分钟前`;
  }
  if (diffMs < 86_400_000) {
    return `${Math.max(1, Math.floor(diffMs / 3_600_000))} 小时前`;
  }

  const nowDate = new Date(nowMs);
  const startOfNow = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate()
  ).getTime();
  const startOfTarget = new Date(
    d.getFullYear(),
    d.getMonth(),
    d.getDate()
  ).getTime();
  const dayDiff = Math.round((startOfNow - startOfTarget) / 86_400_000);
  if (dayDiff === 1) {
    return "昨天";
  }
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

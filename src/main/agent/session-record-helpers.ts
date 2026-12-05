import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import {
  DEFAULT_ASSISTANT_MODE_ID,
  type AssistantCheckpoint,
  type AssistantMessage,
  type AssistantThreadDetail,
  type AssistantThreadSummary,
  type LineDiffOp
} from "../../shared/types";
import { isStrictlyInside, SandboxError } from "../book/book-sandbox-fs";
import type { VaultBookAdapter } from "../book/vault-book-adapter";
import { normalizePathKey, sameCanonicalPath } from "../utils/path-utils";
import { computeIntegrityMac, isSafeThreadId, verifyIntegrityMac } from "./integrity-seal";

export function atomicWriteJson(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
    renameSync(tmp, filePath);
  } finally {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // ignore
    }
  }
}

export function markThreadFileChangesUndone(
  thread: AssistantThreadDetail,
  undoneSet: ReadonlySet<string>
): boolean {
  let modified = false;
  for (const msg of thread.messages) {
    if (!Array.isArray(msg.fileChanges)) continue;
    for (const fc of msg.fileChanges) {
      if (undoneSet.has(fc.changeId) && !fc.undone) {
        fc.undone = true;
        modified = true;
      }
    }
  }
  return modified;
}

export function deriveThreadTitle(messages: readonly AssistantMessage[], fallback = "新对话"): string {
  for (const m of messages) {
    if (m?.role === "user" && typeof m.text === "string" && m.text.trim()) {
      return m.text.trim().replace(/\s+/g, " ").slice(0, 24);
    }
  }
  return fallback;
}

export function createThreadRecord(opts: {
  id?: string;
  title?: string;
  modelId?: string;
  modeId?: string;
  lastTargetSignature?: string;
  lastTargetLabel?: string;
  acpSessionId?: string | null;
  compactedSummary?: string;
  messages?: AssistantMessage[];
} = {}): AssistantThreadDetail {
  const now = new Date().toISOString();
  return {
    id: opts.id ?? randomUUID(),
    title: opts.title?.trim() || "新对话",
    createdAt: now,
    updatedAt: now,
    modeId: opts.modeId?.trim() || DEFAULT_ASSISTANT_MODE_ID,
    ...(opts.modelId ? { modelId: opts.modelId } : {}),
    ...(opts.lastTargetSignature ? { lastTargetSignature: opts.lastTargetSignature } : {}),
    ...(opts.lastTargetLabel ? { lastTargetLabel: opts.lastTargetLabel } : {}),
    acpSessionId: opts.acpSessionId ?? null,
    compactedSummary: opts.compactedSummary ?? "",
    messages: opts.messages ?? []
  };
}

export function buildCheckpointRecord(params: {
  changeId: string;
  threadId: string;
  bookRoot: string | null;
  relPath: string;
  existedBefore: boolean;
  beforeContent: string;
  afterContent: string;
  addedLines?: number;
  removedLines?: number;
  diffLines?: LineDiffOp[];
  summary: string;
  createdAt?: string;
  pending?: boolean;
}): AssistantCheckpoint {
  return {
    changeId: params.changeId,
    threadId: params.threadId,
    ...(params.bookRoot ? { bookRoot: params.bookRoot } : {}),
    origin: "controlled-tool",
    ...(params.pending ? { pending: true } : {}),
    relPath: params.relPath,
    existedBefore: params.existedBefore,
    beforeContent: params.beforeContent,
    afterContent: params.afterContent,
    addedLines: params.addedLines ?? 0,
    removedLines: params.removedLines ?? 0,
    diffLines: params.diffLines ?? [],
    undone: false,
    summary:
      params.summary.trim() ||
      (params.existedBefore ? `更新 ${params.relPath}` : `新建 ${params.relPath}`),
    createdAt: params.createdAt ?? new Date().toISOString()
  };
}

export function isManuscriptRelPath(relPath: string): boolean {
  const parts = String(relPath ?? "")
    .split(/[\\/]+/)
    .filter(Boolean);
  return parts.length >= 2 && parts[0] === MANUSCRIPT_DIR_NAME;
}

export function isTrustedManuscriptCheckpoint(
  cp: AssistantCheckpoint,
  expectedBookRoot: string | null | undefined,
  fromIsolatedLedger: boolean
): boolean {
  if (!fromIsolatedLedger || cp.origin !== "controlled-tool") return false;
  if (!expectedBookRoot || !cp.bookRoot) return false;
  return sameCanonicalPath(cp.bookRoot, expectedBookRoot);
}

export function loadThreadsIndexSafe(
  indexPath: string
): { threads: AssistantThreadSummary[]; activeThreadId: string } | null {
  if (!existsSync(indexPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(indexPath, "utf8")) as {
      activeThreadId?: unknown;
      threads?: unknown;
    };
    const validThreads = Array.isArray(parsed.threads)
      ? parsed.threads.filter((t): t is AssistantThreadSummary => Boolean(t && isSafeThreadId((t as { id?: unknown }).id)))
      : [];
    if (validThreads.length === 0) return null;
    const candidateId = isSafeThreadId(parsed.activeThreadId) ? parsed.activeThreadId : validThreads[0].id;
    const activeThreadId = validThreads.some((t) => t.id === candidateId) ? candidateId : validThreads[0].id;
    return { threads: validThreads, activeThreadId };
  } catch {
    return null;
  }
}

export function checkpointMacDomain(bookRoot: string | null | undefined): string {
  return `assistant-checkpoints:v1:${bookRoot ? normalizePathKey(bookRoot) : "_global"}`;
}

export function writeSignedCheckpointsFile(
  filePath: string,
  items: readonly AssistantCheckpoint[],
  bookRoot: string | null | undefined,
  integrityKey: Buffer | null | undefined
): void {
  const payload = { version: 1 as const, items };
  const hmac = integrityKey
    ? computeIntegrityMac(integrityKey, checkpointMacDomain(bookRoot), payload)
    : undefined;
  atomicWriteJson(filePath, hmac ? { ...payload, hmac } : payload);
}

export function loadVerifiedCheckpointsFile(params: {
  filePath: string;
  expectedBookRoot: string | null | undefined;
  fromIsolatedLedger: boolean;
  integrityKey: Buffer | null | undefined;
  maxItems: number;
  allowedThreadIds?: ReadonlySet<string>;
}): { items: AssistantCheckpoint[]; changed: boolean } {
  if (!existsSync(params.filePath)) return { items: [], changed: false };
  try {
    const parsed = JSON.parse(readFileSync(params.filePath, "utf8")) as {
      version?: number;
      items?: unknown;
      hmac?: unknown;
    };
    const macValid = Boolean(
      params.fromIsolatedLedger &&
        params.integrityKey &&
        parsed?.version === 1 &&
        verifyIntegrityMac(
          params.integrityKey,
          checkpointMacDomain(params.expectedBookRoot),
          { version: 1, items: parsed.items },
          parsed.hmac
        )
    );
    const sanitized = sanitizeLoadedCheckpoints(
      parsed.items,
      params.expectedBookRoot,
      params.fromIsolatedLedger && macValid,
      params.maxItems,
      params.allowedThreadIds
    );
    return reconcilePendingCheckpointsOnDisk(sanitized, params.expectedBookRoot);
  } catch {
    return { items: [], changed: false };
  }
}

export function reconcilePendingCheckpointsOnDisk(
  checkpoints: AssistantCheckpoint[],
  bookRoot: string | null | undefined
): { items: AssistantCheckpoint[]; changed: boolean } {
  if (!checkpoints.some((c) => c.pending)) return { items: checkpoints, changed: false };
  const realRoot = bookRoot && existsSync(bookRoot) ? realpathSync(bookRoot) : null;
  let changed = false;
  const out: AssistantCheckpoint[] = [];
  for (const cp of checkpoints) {
    if (!cp.pending) {
      out.push(cp);
      continue;
    }
    if (!realRoot) {
      out.push(cp);
      continue;
    }
    const parts = cp.relPath.split(/[\\/]+/).filter(Boolean);
    if (parts.length === 0 || parts.some((p) => p === "." || p === "..")) {
      out.push(cp);
      continue;
    }
    const target = resolve(realRoot, ...parts);
    const fileExists = existsSync(target);
    if (!fileExists) {
      if (!cp.existedBefore) {
        changed = true;
        continue; // create never landed on disk
      }
      // Original existed before but vanished on disk: preserve pending conflict state
      out.push(cp);
      continue;
    }
    try {
      const lst = lstatSync(target);
      if (lst.isSymbolicLink() || !lst.isFile()) {
        out.push(cp);
        continue;
      }
      const realTarget = realpathSync(target);
      if (!isStrictlyInside(realRoot, realTarget)) {
        out.push(cp);
        continue;
      }
      const onDisk = readFileSync(realTarget, "utf8");
      if (cp.existedBefore && onDisk === cp.beforeContent) {
        changed = true;
        continue; // write never landed on disk
      }
      if (onDisk === cp.afterContent) {
        changed = true;
        const { pending: _p, ...committed } = cp;
        out.push(committed); // write cleanly landed -> promote to committed undoable checkpoint
        continue;
      }
      // Diverged conflict state: keep pending: true so undoCheckpoint refuses blind overwrite
      out.push(cp);
    } catch {
      out.push(cp);
    }
  }
  return { items: out, changed };
}

export function sanitizeLoadedCheckpoints(
  rawItems: unknown,
  expectedBookRoot: string | null | undefined,
  trustedManuscriptLedger: boolean,
  maxItems: number,
  allowedThreadIds?: ReadonlySet<string>
): AssistantCheckpoint[] {
  if (!Array.isArray(rawItems)) return [];
  const out: AssistantCheckpoint[] = [];
  for (const item of rawItems) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (
      typeof rec.changeId !== "string" ||
      !rec.changeId.trim() ||
      !isSafeThreadId(rec.threadId) ||
      (allowedThreadIds && !allowedThreadIds.has(rec.threadId)) ||
      typeof rec.relPath !== "string" ||
      !rec.relPath.trim() ||
      rec.relPath.includes("\0") ||
      typeof rec.existedBefore !== "boolean" ||
      typeof rec.beforeContent !== "string" ||
      typeof rec.afterContent !== "string" ||
      typeof rec.undone !== "boolean"
    ) {
      continue;
    }
    const bookRoot = typeof rec.bookRoot === "string" && rec.bookRoot.trim() ? rec.bookRoot.trim() : undefined;
    const origin = rec.origin === "controlled-tool" ? "controlled-tool" : undefined;
    const cp: AssistantCheckpoint = {
      changeId: rec.changeId.trim(),
      threadId: rec.threadId,
      ...(bookRoot ? { bookRoot } : {}),
      ...(origin ? { origin } : {}),
      ...(rec.pending === true ? { pending: true } : {}),
      relPath: rec.relPath,
      existedBefore: rec.existedBefore,
      beforeContent: rec.beforeContent,
      afterContent: rec.afterContent,
      addedLines: typeof rec.addedLines === "number" && Number.isFinite(rec.addedLines) ? rec.addedLines : 0,
      removedLines: typeof rec.removedLines === "number" && Number.isFinite(rec.removedLines) ? rec.removedLines : 0,
      diffLines: Array.isArray(rec.diffLines) ? (rec.diffLines as LineDiffOp[]) : [],
      undone: rec.undone,
      summary: typeof rec.summary === "string" ? rec.summary : "",
      createdAt: typeof rec.createdAt === "string" ? rec.createdAt : new Date().toISOString()
    };
    if (isManuscriptRelPath(cp.relPath) && !isTrustedManuscriptCheckpoint(cp, expectedBookRoot, trustedManuscriptLedger)) {
      continue;
    }
    out.push(cp);
  }
  return out.slice(-maxItems);
}

export function planCheckpointUndoRestores(
  toUndo: readonly AssistantCheckpoint[],
  adapter: VaultBookAdapter,
  options: { allowManuscriptWrite?: boolean } = {}
): Array<{ relPath: string; existedBefore: boolean; beforeContent: string }> {
  const allowManuscriptWrite = Boolean(options.allowManuscriptWrite);
  const grouped = new Map<string, AssistantCheckpoint[]>();
  for (const cp of toUndo) {
    const normPath = cp.relPath.split(/[\\/]+/).filter(Boolean).join("/");
    const list = grouped.get(normPath) ?? [];
    list.push(cp);
    grouped.set(normPath, list);
  }

  const plannedRestores: Array<{
    relPath: string;
    existedBefore: boolean;
    beforeContent: string;
  }> = [];

  for (const [relPath, items] of grouped.entries()) {
    const newest = items[0];
    const oldest = items[items.length - 1];

    for (let i = 0; i < items.length - 1; i++) {
      const later = items[i];
      const earlier = items[i + 1];
      if (!later.existedBefore || later.beforeContent !== earlier.afterContent) {
        throw new SandboxError(
          "CHECKPOINT_CONFLICT",
          `文件 ${relPath} 的历史快照链不连续，已中止撤回以保护当前内容`
        );
      }
    }

    const disk = adapter.readCurrentFileForConflictCheck(relPath, {
      allowManuscriptWrite
    });
    if (!disk.exists || disk.content !== newest.afterContent) {
      throw new SandboxError(
        "CHECKPOINT_CONFLICT",
        `文件 ${relPath} 在 AI 修改后已被手动修改或删除，已中止撤回以保护后续手写内容`
      );
    }

    plannedRestores.push({
      relPath: oldest.relPath,
      existedBefore: oldest.existedBefore,
      beforeContent: oldest.beforeContent
    });
  }

  return plannedRestores;
}

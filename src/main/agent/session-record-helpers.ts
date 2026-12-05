import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import type { AssistantCheckpointRelatedFile } from "../../shared/agent-types";
import {
  DEFAULT_ASSISTANT_MODE_ID,
  type AssistantCheckpoint,
  type AssistantMessage,
  type AssistantThreadDetail,
  type AssistantThreadSummary,
  type LineDiffOp
} from "../../shared/types";
import { normalizePathKey, sameCanonicalPath } from "../utils/path-utils";
import {
  collectLaterActiveCheckpoints,
  executeCheckpointUndoChain,
  reconcilePendingCheckpointsOnDisk
} from "./checkpoint-undo-engine";
import { computeIntegrityMac, isSafeThreadId, verifyIntegrityMac } from "./integrity-seal";

export { collectLaterActiveCheckpoints, executeCheckpointUndoChain, reconcilePendingCheckpointsOnDisk };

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
  opKind?: "write" | "rename";
  relPath: string;
  renamedFrom?: string;
  tempRenamePath?: string;
  existedBefore: boolean;
  beforeContent: string;
  afterContent: string;
  relatedFiles?: AssistantCheckpointRelatedFile[];
  addedLines?: number;
  removedLines?: number;
  diffLines?: LineDiffOp[];
  summary: string;
  createdAt?: string;
  pending?: boolean;
}): AssistantCheckpoint {
  const defaultSummary =
    params.opKind === "rename" && params.renamedFrom
      ? `重命名 ${params.renamedFrom} → ${params.relPath}`
      : params.existedBefore
        ? `更新 ${params.relPath}`
        : `新建 ${params.relPath}`;
  return {
    changeId: params.changeId,
    threadId: params.threadId,
    ...(params.bookRoot ? { bookRoot: params.bookRoot } : {}),
    origin: "controlled-tool",
    ...(params.pending ? { pending: true } : {}),
    ...(params.opKind ? { opKind: params.opKind } : {}),
    relPath: params.relPath,
    ...(params.renamedFrom ? { renamedFrom: params.renamedFrom } : {}),
    ...(params.tempRenamePath ? { tempRenamePath: params.tempRenamePath } : {}),
    existedBefore: params.existedBefore,
    beforeContent: params.beforeContent,
    afterContent: params.afterContent,
    ...(params.relatedFiles?.length ? { relatedFiles: params.relatedFiles } : {}),
    addedLines: params.addedLines ?? 0,
    removedLines: params.removedLines ?? 0,
    diffLines: params.diffLines ?? [],
    undone: false,
    summary: params.summary.trim() || defaultSummary,
    createdAt: params.createdAt ?? new Date().toISOString()
  };
}

export function isManuscriptRelPath(relPath: string): boolean {
  const parts = String(relPath ?? "")
    .split(/[\\/]+/)
    .filter(Boolean);
  return parts.length >= 2 && parts[0] === MANUSCRIPT_DIR_NAME;
}

export function checkpointTouchesManuscript(cp: AssistantCheckpoint): boolean {
  if (isManuscriptRelPath(cp.relPath)) return true;
  if (cp.renamedFrom && isManuscriptRelPath(cp.renamedFrom)) return true;
  if (cp.tempRenamePath && isManuscriptRelPath(cp.tempRenamePath)) return true;
  return Boolean(cp.relatedFiles?.some((rf) => isManuscriptRelPath(rf.relPath)));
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
    const lst = lstatSync(params.filePath);
    if (lst.isSymbolicLink() || !lst.isFile()) return { items: [], changed: false };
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
    // Isolated ledger MUST pass HMAC verification wholesale; never sanitize or re-sign tampered records
    if (params.fromIsolatedLedger && !macValid) {
      return { items: [], changed: false };
    }
    const sanitized = sanitizeLoadedCheckpoints(
      parsed.items,
      params.expectedBookRoot,
      params.fromIsolatedLedger && macValid,
      params.maxItems,
      params.allowedThreadIds,
      !params.fromIsolatedLedger
    );
    return reconcilePendingCheckpointsOnDisk(sanitized, params.expectedBookRoot);
  } catch {
    return { items: [], changed: false };
  }
}

export function sanitizeLoadedCheckpoints(
  rawItems: unknown,
  expectedBookRoot: string | null | undefined,
  trustedManuscriptLedger: boolean,
  maxItems: number,
  allowedThreadIds?: ReadonlySet<string>,
  legacySingleFileOnly = false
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
    const opKind = rec.opKind === "rename" ? "rename" : rec.opKind === "write" ? "write" : undefined;
    const renamedFrom =
      typeof rec.renamedFrom === "string" && rec.renamedFrom.trim() && !rec.renamedFrom.includes("\0")
        ? rec.renamedFrom
        : undefined;
    const tempRenamePath =
      typeof rec.tempRenamePath === "string" && rec.tempRenamePath.trim() && !rec.tempRenamePath.includes("\0")
        ? rec.tempRenamePath
        : undefined;
    const isValidRf = (rf: unknown): rf is AssistantCheckpointRelatedFile =>
      Boolean(rf && typeof rf === "object" && !Array.isArray(rf)) &&
      typeof (rf as AssistantCheckpointRelatedFile).relPath === "string" &&
      !(rf as AssistantCheckpointRelatedFile).relPath.includes("\0") &&
      typeof (rf as AssistantCheckpointRelatedFile).existedBefore === "boolean" &&
      typeof (rf as AssistantCheckpointRelatedFile).beforeContent === "string" &&
      typeof (rf as AssistantCheckpointRelatedFile).afterContent === "string";
    const relatedFiles = Array.isArray(rec.relatedFiles) ? rec.relatedFiles.filter(isValidRf) : undefined;

    // Unsigned legacy migration only allows historical single-file non-manuscript writes
    if (
      legacySingleFileOnly &&
      (opKind === "rename" || Boolean(renamedFrom) || Boolean(tempRenamePath) || Boolean(relatedFiles?.length))
    ) {
      continue;
    }

    const cp: AssistantCheckpoint = {
      changeId: rec.changeId.trim(),
      threadId: rec.threadId,
      ...(bookRoot ? { bookRoot } : {}),
      ...(origin ? { origin } : {}),
      ...(rec.pending === true ? { pending: true } : {}),
      ...(opKind ? { opKind } : {}),
      relPath: rec.relPath,
      ...(renamedFrom ? { renamedFrom } : {}),
      ...(tempRenamePath ? { tempRenamePath } : {}),
      existedBefore: rec.existedBefore,
      beforeContent: rec.beforeContent,
      afterContent: rec.afterContent,
      ...(relatedFiles && relatedFiles.length > 0 ? { relatedFiles } : {}),
      addedLines: typeof rec.addedLines === "number" && Number.isFinite(rec.addedLines) ? rec.addedLines : 0,
      removedLines: typeof rec.removedLines === "number" && Number.isFinite(rec.removedLines) ? rec.removedLines : 0,
      diffLines: Array.isArray(rec.diffLines) ? (rec.diffLines as LineDiffOp[]) : [],
      undone: rec.undone,
      summary: typeof rec.summary === "string" ? rec.summary : "",
      createdAt: typeof rec.createdAt === "string" ? rec.createdAt : new Date().toISOString()
    };
    if (checkpointTouchesManuscript(cp) && !isTrustedManuscriptCheckpoint(cp, expectedBookRoot, trustedManuscriptLedger)) {
      continue;
    }
    out.push(cp);
  }
  return out.slice(-maxItems);
}

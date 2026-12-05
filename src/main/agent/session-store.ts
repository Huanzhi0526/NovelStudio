import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import type { AssistantCheckpointRelatedFile } from "../../shared/agent-types";
import { DEFAULT_ASSISTANT_MODE_ID, type AssistantCheckpoint, type AssistantFileChange, type AssistantThreadDetail, type AssistantThreadSummary, type FileWriteSnapshot } from "../../shared/types";
import { SandboxError } from "../book/book-sandbox-fs";
import type { VaultBookAdapter } from "../book/vault-book-adapter";
import { assertSafeThreadId, isSafeThreadId, resolveIntegrityKey, resolveStrictThreadFilePath } from "./integrity-seal";
import { clearSealedUndoJournal, recoverInterruptedUndoJournal, writeSealedUndoJournal } from "./undo-journal";
import {
  atomicWriteJson, buildCheckpointRecord, checkpointTouchesManuscript, collectLaterActiveCheckpoints,
  createThreadRecord, deriveThreadTitle, executeCheckpointUndoChain, isManuscriptRelPath,
  isTrustedManuscriptCheckpoint, loadThreadsIndexSafe, loadVerifiedCheckpointsFile,
  markThreadFileChangesUndone, writeSignedCheckpointsFile
} from "./session-record-helpers";

export { deriveThreadTitle };

export const MAX_ROLLING_CHECKPOINTS = 60;

interface ThreadsIndexFile {
  version: 1;
  activeThreadId: string;
  threads: AssistantThreadSummary[];
}

export interface AssistantSessionStoreOptions {
  checkpointsDir?: string;
  bookRoot?: string | null;
  integrityKey?: Buffer;
}

export class AssistantSessionStore {
  readonly sessionDir: string;
  readonly threadsDir: string;
  readonly threadsIndexPath: string;
  readonly checkpointsPath: string;
  readonly undoJournalPath: string;
  readonly isolatedCheckpoints: boolean;
  readonly bookRoot: string | null;
  private readonly integrityKey: Buffer;

  private threads: AssistantThreadSummary[] = [];
  private activeThreadId = "";
  private activeThread!: AssistantThreadDetail;
  private checkpoints: AssistantCheckpoint[] = [];

  constructor(sessionDir: string, options: AssistantSessionStoreOptions = {}) {
    this.sessionDir = resolve(sessionDir);
    this.threadsDir = join(this.sessionDir, "threads");
    this.threadsIndexPath = join(this.sessionDir, "threads.json");
    const isolatedDir = options.checkpointsDir ? resolve(options.checkpointsDir) : null;
    this.isolatedCheckpoints = Boolean(isolatedDir && isolatedDir !== this.sessionDir);
    const ledgerDir = isolatedDir ?? this.sessionDir;
    this.checkpointsPath = join(ledgerDir, "checkpoints.json");
    this.undoJournalPath = join(ledgerDir, "undo-journal.json");
    this.bookRoot = options.bookRoot ?? null;
    this.integrityKey = options.integrityKey ?? resolveIntegrityKey(null);
    this.loadFromDisk();
  }

  private createThreadObject(opts: Parameters<typeof createThreadRecord>[0] = {}): AssistantThreadDetail {
    return createThreadRecord(opts);
  }

  private markUndoneAcrossThreads(undoneSet: ReadonlySet<string>, threadIds: readonly string[]): void {
    const knownThreadIds = new Set(this.threads.map((t) => t.id));
    const touchedThreads = new Set([
      this.activeThreadId,
      ...threadIds.filter((tid) => isSafeThreadId(tid) && knownThreadIds.has(tid))
    ]);
    for (const tid of touchedThreads) {
      const thread = tid === this.activeThreadId ? this.activeThread : this.readThreadFile(tid);
      if (markThreadFileChangesUndone(thread, undoneSet)) this.saveThread(thread);
    }
  }

  private loadFromDisk(): void {
    mkdirSync(this.threadsDir, { recursive: true });
    const indexed = loadThreadsIndexSafe(this.threadsIndexPath);
    if (indexed) {
      this.threads = indexed.threads;
      this.activeThreadId = indexed.activeThreadId;
      this.activeThread = this.readThreadFile(this.activeThreadId);
    } else {
      const fresh = this.createThreadObject();
      this.activeThread = fresh;
      this.activeThreadId = fresh.id;
      this.threads = [{ id: fresh.id, title: fresh.title, createdAt: fresh.createdAt, updatedAt: fresh.updatedAt, messageCount: 0 }];
      atomicWriteJson(resolveStrictThreadFilePath(this.sessionDir, this.threadsDir, fresh.id), fresh);
      this.saveThreadsIndex();
    }

    const validThreadIdSet = new Set(this.threads.map((t) => t.id));
    if (existsSync(this.checkpointsPath)) {
      const loaded = loadVerifiedCheckpointsFile({
        filePath: this.checkpointsPath,
        expectedBookRoot: this.bookRoot,
        fromIsolatedLedger: this.isolatedCheckpoints,
        integrityKey: this.integrityKey,
        maxItems: MAX_ROLLING_CHECKPOINTS
      });
      this.checkpoints = loaded.items;
      if (loaded.changed) this.saveCheckpoints();
    } else if (this.isolatedCheckpoints) {
      // Never migrate manuscript checkpoints or unindexed thread IDs from untrusted CLI cwd
      const migrated = loadVerifiedCheckpointsFile({
        filePath: join(this.sessionDir, "checkpoints.json"),
        expectedBookRoot: this.bookRoot,
        fromIsolatedLedger: false,
        integrityKey: this.integrityKey,
        maxItems: MAX_ROLLING_CHECKPOINTS,
        allowedThreadIds: validThreadIdSet
      });
      this.checkpoints = migrated.items;
      if (this.checkpoints.length > 0) this.saveCheckpoints();
    }

    const undoRecovered = recoverInterruptedUndoJournal({
      journalPath: this.undoJournalPath,
      bookRoot: this.bookRoot,
      integrityKey: this.integrityKey,
      checkpoints: this.checkpoints
    });
    if (undoRecovered.changed) {
      this.saveCheckpoints();
      const recSet = new Set(undoRecovered.recoveredIds);
      this.markUndoneAcrossThreads(
        recSet,
        this.checkpoints.filter((c) => recSet.has(c.changeId)).map((c) => c.threadId)
      );
    }
    if (undoRecovered.clearJournal) clearSealedUndoJournal(this.undoJournalPath);
  }

  private readThreadFile(threadId: string): AssistantThreadDetail {
    const safeId = assertSafeThreadId(threadId);
    const file = resolveStrictThreadFilePath(this.sessionDir, this.threadsDir, safeId);
    if (existsSync(file)) {
      try {
        const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<AssistantThreadDetail>;
        return {
          id: safeId,
          title: parsed.title ?? "新对话",
          createdAt: parsed.createdAt ?? new Date().toISOString(),
          updatedAt: parsed.updatedAt ?? new Date().toISOString(),
          modeId:
            typeof parsed.modeId === "string" && parsed.modeId.trim()
              ? parsed.modeId.trim()
              : DEFAULT_ASSISTANT_MODE_ID,
          ...(parsed.modelId ? { modelId: parsed.modelId } : {}),
          ...(parsed.lastTargetSignature ? { lastTargetSignature: parsed.lastTargetSignature } : {}),
          ...(parsed.lastTargetLabel ? { lastTargetLabel: parsed.lastTargetLabel } : {}),
          acpSessionId: parsed.acpSessionId ?? null,
          compactedSummary: parsed.compactedSummary ?? "",
          messages: Array.isArray(parsed.messages) ? parsed.messages : []
        };
      } catch {
        // fallback create new
      }
    }
    const created = this.createThreadObject({ id: safeId });
    this.saveThread(created);
    return created;
  }

  private saveThreadsIndex(): void {
    const data: ThreadsIndexFile = {
      version: 1,
      activeThreadId: this.activeThreadId,
      threads: this.threads
    };
    atomicWriteJson(this.threadsIndexPath, data);
  }

  private saveCheckpoints(nextItems?: AssistantCheckpoint[]): void {
    const list = (nextItems ?? this.checkpoints).slice(-MAX_ROLLING_CHECKPOINTS);
    writeSignedCheckpointsFile(this.checkpointsPath, list, this.bookRoot, this.integrityKey);
    this.checkpoints = list;
  }

  getThreads(): AssistantThreadSummary[] {
    return this.threads;
  }

  getActiveThread(): AssistantThreadDetail {
    return this.activeThread;
  }

  getCheckpoints(): AssistantCheckpoint[] {
    return this.checkpoints;
  }

  saveThread(thread: AssistantThreadDetail = this.activeThread): void {
    const safeId = assertSafeThreadId(thread.id);
    thread.id = safeId;
    thread.updatedAt = new Date().toISOString();
    const meta = this.threads.find((t) => t.id === safeId);
    if (meta) {
      meta.title = thread.title;
      meta.updatedAt = thread.updatedAt;
      meta.messageCount = thread.messages.length;
      meta.modelId = thread.modelId;
    }
    atomicWriteJson(resolveStrictThreadFilePath(this.sessionDir, this.threadsDir, safeId), thread);
    this.saveThreadsIndex();
  }

  createThread(opts: { title?: string; modelId?: string; modeId?: string } = {}): AssistantThreadDetail {
    const created = this.createThreadObject({
      title: opts.title,
      modelId: opts.modelId ?? this.activeThread.modelId,
      modeId: opts.modeId ?? DEFAULT_ASSISTANT_MODE_ID
    });
    this.threads.unshift({
      id: created.id,
      title: created.title,
      createdAt: created.createdAt,
      updatedAt: created.updatedAt,
      messageCount: 0,
      modelId: created.modelId
    });
    this.activeThreadId = created.id;
    this.activeThread = created;
    this.saveThread(created);
    return created;
  }

  selectThread(threadId: string): AssistantThreadDetail {
    if (!this.threads.some((t) => t.id === threadId)) {
      throw new SandboxError("THREAD_NOT_FOUND", `找不到指定的对话线程: ${threadId}`);
    }
    if (this.activeThreadId === threadId && this.activeThread) {
      return this.activeThread;
    }
    this.activeThreadId = threadId;
    this.activeThread = this.readThreadFile(threadId);
    this.saveThreadsIndex();
    return this.activeThread;
  }

  renameThread(threadId: string, title: string): AssistantThreadDetail {
    const clean = title.replace(/[\r\n]+/g, " ").trim().slice(0, 40).trim();
    if (!clean) {
      throw new SandboxError("INVALID_TITLE", "会话标题不能为空");
    }
    if (!this.threads.some((t) => t.id === threadId)) {
      throw new SandboxError("THREAD_NOT_FOUND", `找不到指定的对话线程: ${threadId}`);
    }
    const thread =
      threadId === this.activeThreadId ? this.activeThread : this.readThreadFile(threadId);
    thread.title = clean;
    this.saveThread(thread);
    return thread;
  }

  deleteThread(threadId: string): AssistantThreadDetail {
    const safeId = assertSafeThreadId(threadId);
    const idx = this.threads.findIndex((t) => t.id === safeId);
    if (idx === -1) {
      throw new SandboxError("THREAD_NOT_FOUND", `找不到指定的对话线程: ${threadId}`);
    }
    this.threads.splice(idx, 1);
    rmSync(resolveStrictThreadFilePath(this.sessionDir, this.threadsDir, safeId), { force: true });

    if (this.threads.length === 0) {
      return this.createThread();
    }
    if (threadId === this.activeThreadId) {
      this.activeThreadId = this.threads[0].id;
      this.activeThread = this.readThreadFile(this.activeThreadId);
    }
    this.saveThreadsIndex();
    return this.activeThread;
  }

  stagePendingCheckpoint(
    meta: {
      opKind?: "write" | "rename";
      relPath: string;
      renamedFrom?: string;
      tempRenamePath?: string;
      existedBefore: boolean;
      beforeContent: string;
      afterContent: string;
      relatedFiles?: AssistantCheckpointRelatedFile[];
    },
    summary = ""
  ): { changeId: string } {
    const changeId = randomUUID();
    const staged = buildCheckpointRecord({
      changeId,
      threadId: this.activeThreadId,
      bookRoot: this.bookRoot,
      ...meta,
      summary,
      pending: true
    });
    // Persist to disk FIRST; only publish into in-memory ledger after disk write succeeds
    this.saveCheckpoints([...this.checkpoints, staged]);
    return { changeId };
  }

  abortPendingCheckpoint(changeId: string): void {
    const next = this.checkpoints.filter((c) => !(c.changeId === changeId && c.pending));
    if (next.length !== this.checkpoints.length) this.saveCheckpoints(next);
  }

  recordCheckpoint(
    diff: FileWriteSnapshot,
    summary = "",
    stagedChangeId?: string
  ): { checkpoint: AssistantCheckpoint; fileChange: AssistantFileChange } {
    const existingIdx = stagedChangeId
      ? this.checkpoints.findIndex((c) => c.changeId === stagedChangeId)
      : -1;
    const changeId = existingIdx >= 0 ? stagedChangeId! : randomUUID();
    const checkpoint = buildCheckpointRecord({
      changeId,
      threadId: this.activeThreadId,
      bookRoot: this.bookRoot,
      ...diff,
      summary,
      createdAt: existingIdx >= 0 ? this.checkpoints[existingIdx].createdAt : undefined
    });

    const next = [...this.checkpoints];
    if (existingIdx >= 0) next[existingIdx] = checkpoint;
    else next.push(checkpoint);
    this.saveCheckpoints(next);

    return {
      checkpoint,
      fileChange: {
        changeId,
        relPath: diff.relPath,
        ...(diff.renamedFrom ? { renamedFrom: diff.renamedFrom } : {}),
        existedBefore: diff.existedBefore,
        addedLines: diff.addedLines,
        removedLines: diff.removedLines,
        diffLines: diff.diffLines,
        undone: false,
        summary: checkpoint.summary
      }
    };
  }

  /**
   * Counts active (non-undone) checkpoints for the same file appearing after checkpointId.
   */
  countLaterActiveChanges(checkpointId: string): number {
    const targetIdx = this.checkpoints.findIndex((c) => c.changeId === checkpointId);
    if (targetIdx < 0) return 0;
    return collectLaterActiveCheckpoints(this.checkpoints, targetIdx).length;
  }

  /**
   * Restores the target checkpoint (and optionally all later active changes on the same file)
   * in strict reverse chronological order via VaultBookAdapter.
   */
  undoCheckpoint(
    checkpointId: string,
    includeLater: boolean,
    adapter: VaultBookAdapter
  ): { undoneIds: string[]; relPath: string; renamedPairs: Array<{ from: string; to: string }>; touchedRelatedPaths: string[] } {
    if (existsSync(this.undoJournalPath)) {
      throw new SandboxError("CHECKPOINT_CONFLICT", "检测到未完成恢复的撤回日志，已阻止新撤回，请先重启恢复或通过时光机核对");
    }
    const targetIdx = this.checkpoints.findIndex((c) => c.changeId === checkpointId);
    if (targetIdx < 0) throw new SandboxError("CHECKPOINT_NOT_FOUND", `找不到修改快照: ${checkpointId}`);

    const target = this.checkpoints[targetIdx];
    const later = collectLaterActiveCheckpoints(this.checkpoints, targetIdx);
    if (later.length > 0 && !includeLater) {
      throw new SandboxError("LATER_CHANGES_EXIST", `文件 ${target.relPath} 在此之后还有 ${later.length} 次修改，需确认逆序批量撤回。`);
    }

    const toUndo: AssistantCheckpoint[] = [...later].reverse();
    if (!target.undone) toUndo.push(target);
    if (toUndo.length === 0) throw new SandboxError("CHECKPOINT_ALREADY_UNDONE", "该修改快照已被撤回");
    if (toUndo.some((cp) => cp.pending)) {
      throw new SandboxError("CHECKPOINT_CONFLICT", "存在未完成确认或对账冲突的修改快照，请通过时光机人工核对后恢复");
    }

    const touchesManuscript = toUndo.some((cp) => {
      if (checkpointTouchesManuscript(cp)) return true;
      const paths = [cp.relPath, ...(cp.renamedFrom ? [cp.renamedFrom] : []), ...(cp.relatedFiles ?? []).map((r) => r.relPath)];
      for (const p of paths) {
        try {
          const resolved = adapter.resolveBookPath(p, { allowManuscript: true, allowConfigJson: true });
          if (isManuscriptRelPath(resolved.canonicalRel)) return true;
        } catch {
          // Non-manuscript or invalid paths will be caught in preflight
        }
      }
      return false;
    });
    if (
      touchesManuscript &&
      !toUndo.every((cp) =>
        isTrustedManuscriptCheckpoint(cp, adapter.bookRoot, this.isolatedCheckpoints)
      )
    ) {
      throw new SandboxError(
        "UNTRUSTED_CHECKPOINT",
        "检测到来源不可信或归属不匹配的正文修改记录，已中止自动撤回"
      );
    }

    let journalWritten = false;
    let undoResult: { renamedPairs: Array<{ from: string; to: string }>; touchedRelatedPaths: string[]; rollbackDisk: () => boolean };
    try {
      undoResult = executeCheckpointUndoChain(toUndo, adapter, {
        allowManuscriptWrite: touchesManuscript,
        onJournalReady: (journal) => {
          writeSealedUndoJournal(this.undoJournalPath, journal, this.bookRoot, this.integrityKey);
          journalWritten = true;
        },
        onBeforeRollback: (rollbackJournal) => {
          if (journalWritten) {
            writeSealedUndoJournal(this.undoJournalPath, rollbackJournal, this.bookRoot, this.integrityKey);
          }
        }
      });
    } catch (err) {
      const rollbackClean = Boolean(err && typeof err === "object" && (err as { rollbackClean?: unknown }).rollbackClean === true);
      if (journalWritten && rollbackClean) clearSealedUndoJournal(this.undoJournalPath);
      throw err;
    }

    const { renamedPairs, touchedRelatedPaths, rollbackDisk } = undoResult;
    try {
      const nextCheckpoints = this.checkpoints.map((cp) =>
        toUndo.some((u) => u.changeId === cp.changeId) ? { ...cp, undone: true } : cp
      );
      this.saveCheckpoints(nextCheckpoints);
    } catch (err) {
      if (rollbackDisk()) { try { clearSealedUndoJournal(this.undoJournalPath); } catch { /* ignore */ } }
      throw err;
    }
    // Ledger commit succeeded — end rollback window immediately; journal cleanup is independent
    try { clearSealedUndoJournal(this.undoJournalPath); } catch { /* startup recovery clears safely */ }

    const undoneSet = new Set(toUndo.map((c) => c.changeId));
    this.markUndoneAcrossThreads(undoneSet, toUndo.map((c) => c.threadId));
    return { undoneIds: Array.from(undoneSet), relPath: target.relPath, renamedPairs, touchedRelatedPaths };
  }
}

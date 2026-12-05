import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync
} from "node:fs";
import { join, resolve } from "node:path";
import {
  DEFAULT_ASSISTANT_MODE_ID,
  type AssistantCheckpoint,
  type AssistantFileChange,
  type AssistantMessage,
  type AssistantThreadDetail,
  type AssistantThreadSummary,
  type FileWriteSnapshot
} from "../../shared/types";
import { SandboxError } from "../book/book-sandbox-fs";
import type { VaultBookAdapter } from "../book/vault-book-adapter";
import {
  assertSafeThreadId,
  isSafeThreadId,
  resolveIntegrityKey,
  resolveStrictThreadFilePath
} from "./integrity-seal";
import {
  atomicWriteJson,
  buildCheckpointRecord,
  createThreadRecord,
  deriveThreadTitle,
  isManuscriptRelPath,
  isTrustedManuscriptCheckpoint,
  loadThreadsIndexSafe,
  loadVerifiedCheckpointsFile,
  markThreadFileChangesUndone,
  planCheckpointUndoRestores,
  writeSignedCheckpointsFile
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
    this.checkpointsPath = isolatedDir
      ? join(isolatedDir, "checkpoints.json")
      : join(this.sessionDir, "checkpoints.json");
    this.bookRoot = options.bookRoot ?? null;
    this.integrityKey = options.integrityKey ?? resolveIntegrityKey(null);
    this.loadFromDisk();
  }

  private createThreadObject(opts: {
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
    return createThreadRecord(opts);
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
    meta: { relPath: string; existedBefore: boolean; beforeContent: string; afterContent: string },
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
    const relPath = this.checkpoints[targetIdx].relPath;
    let count = 0;
    for (let i = targetIdx + 1; i < this.checkpoints.length; i++) {
      if (this.checkpoints[i].relPath === relPath && !this.checkpoints[i].undone) {
        count++;
      }
    }
    return count;
  }

  /**
   * Restores the target checkpoint (and optionally all later active changes on the same file)
   * in strict reverse chronological order via VaultBookAdapter.restoreSnapshot.
   */
  undoCheckpoint(
    checkpointId: string,
    includeLater: boolean,
    adapter: VaultBookAdapter
  ): { undoneIds: string[]; relPath: string } {
    const targetIdx = this.checkpoints.findIndex((c) => c.changeId === checkpointId);
    if (targetIdx < 0) {
      throw new SandboxError("CHECKPOINT_NOT_FOUND", `找不到修改快照: ${checkpointId}`);
    }

    const target = this.checkpoints[targetIdx];
    const laterCount = this.countLaterActiveChanges(checkpointId);
    if (laterCount > 0 && !includeLater) {
      throw new SandboxError(
        "LATER_CHANGES_EXIST",
        `文件 ${target.relPath} 在此之后还有 ${laterCount} 次修改，需确认逆序批量撤回。`
      );
    }

    const toUndo: AssistantCheckpoint[] = [];
    for (let i = this.checkpoints.length - 1; i >= targetIdx; i--) {
      const cp = this.checkpoints[i];
      if (cp.relPath === target.relPath && !cp.undone) {
        toUndo.push(cp);
      }
    }
    if (toUndo.length === 0) {
      throw new SandboxError("CHECKPOINT_ALREADY_UNDONE", "该修改快照已被撤回");
    }
    if (toUndo.some((cp) => cp.pending)) {
      throw new SandboxError(
        "CHECKPOINT_CONFLICT",
        "存在未完成确认或对账冲突的修改快照，请通过时光机人工核对后恢复"
      );
    }

    const touchesManuscript = toUndo.some((cp) => isManuscriptRelPath(cp.relPath));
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

    const plannedRestores = planCheckpointUndoRestores(toUndo, adapter, {
      allowManuscriptWrite: touchesManuscript
    });

    for (const restore of plannedRestores) {
      adapter.restoreSnapshot(restore, { allowManuscriptWrite: touchesManuscript });
    }

    for (const cp of toUndo) {
      cp.undone = true;
    }
    this.saveCheckpoints();

    const undoneSet = new Set(toUndo.map((c) => c.changeId));
    const knownThreadIds = new Set(this.threads.map((t) => t.id));
    const touchedThreads = new Set([
      this.activeThreadId,
      ...toUndo.map((c) => c.threadId).filter((tid) => isSafeThreadId(tid) && knownThreadIds.has(tid))
    ]);

    for (const tid of touchedThreads) {
      const thread = tid === this.activeThreadId ? this.activeThread : this.readThreadFile(tid);
      if (markThreadFileChangesUndone(thread, undoneSet)) this.saveThread(thread);
    }

    return { undoneIds: Array.from(undoneSet), relPath: target.relPath };
  }
}

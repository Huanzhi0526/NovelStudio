import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import type {
  AssistantCheckpoint,
  AssistantFileChange,
  AssistantMessage,
  AssistantThreadDetail,
  AssistantThreadSummary,
  FileWriteSnapshot
} from "../../shared/types";
import { SandboxError } from "../book/book-sandbox-fs";
import type { VaultBookAdapter } from "../book/vault-book-adapter";

export const MAX_ROLLING_CHECKPOINTS = 60;

interface ThreadsIndexFile {
  version: 1;
  activeThreadId: string;
  threads: AssistantThreadSummary[];
}

interface CheckpointsFile {
  version: 1;
  items: AssistantCheckpoint[];
}

function atomicWriteJson(filePath: string, data: unknown): void {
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

export function deriveThreadTitle(messages: readonly AssistantMessage[], fallback = "新对话"): string {
  for (const m of messages) {
    if (m?.role === "user" && typeof m.text === "string" && m.text.trim()) {
      return m.text.trim().replace(/\s+/g, " ").slice(0, 24);
    }
  }
  return fallback;
}

/**
 * Per-book isolated session persistence (`threads/*.json` + rolling 60 `checkpoints.json`).
 */
export class AssistantSessionStore {
  readonly sessionDir: string;
  readonly threadsDir: string;
  readonly threadsIndexPath: string;
  readonly checkpointsPath: string;

  private threads: AssistantThreadSummary[] = [];
  private activeThreadId = "";
  private activeThread!: AssistantThreadDetail;
  private checkpoints: AssistantCheckpoint[] = [];

  constructor(sessionDir: string) {
    this.sessionDir = resolve(sessionDir);
    this.threadsDir = join(this.sessionDir, "threads");
    this.threadsIndexPath = join(this.sessionDir, "threads.json");
    this.checkpointsPath = join(this.sessionDir, "checkpoints.json");
    this.loadFromDisk();
  }

  private createThreadObject(opts: {
    id?: string;
    title?: string;
    modelId?: string;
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
      ...(opts.modelId ? { modelId: opts.modelId } : {}),
      ...(opts.lastTargetSignature ? { lastTargetSignature: opts.lastTargetSignature } : {}),
      ...(opts.lastTargetLabel ? { lastTargetLabel: opts.lastTargetLabel } : {}),
      acpSessionId: opts.acpSessionId ?? null,
      compactedSummary: opts.compactedSummary ?? "",
      messages: opts.messages ?? []
    };
  }

  private loadFromDisk(): void {
    mkdirSync(this.threadsDir, { recursive: true });

    if (existsSync(this.checkpointsPath)) {
      try {
        const parsed = JSON.parse(readFileSync(this.checkpointsPath, "utf8")) as Partial<CheckpointsFile>;
        if (Array.isArray(parsed.items)) {
          this.checkpoints = parsed.items.slice(-MAX_ROLLING_CHECKPOINTS);
        }
      } catch {
        this.checkpoints = [];
      }
    }

    if (existsSync(this.threadsIndexPath)) {
      try {
        const parsed = JSON.parse(readFileSync(this.threadsIndexPath, "utf8")) as Partial<ThreadsIndexFile>;
        if (Array.isArray(parsed.threads) && parsed.threads.length > 0) {
          this.threads = parsed.threads;
          const candidateId = parsed.activeThreadId ?? parsed.threads[0].id;
          this.activeThreadId = this.threads.some((t) => t.id === candidateId)
            ? candidateId
            : this.threads[0].id;
          this.activeThread = this.readThreadFile(this.activeThreadId);
          return;
        }
      } catch {
        // recreate fresh index below
      }
    }

    const fresh = this.createThreadObject();
    this.activeThread = fresh;
    this.activeThreadId = fresh.id;
    this.threads = [
      {
        id: fresh.id,
        title: fresh.title,
        createdAt: fresh.createdAt,
        updatedAt: fresh.updatedAt,
        messageCount: 0
      }
    ];
    atomicWriteJson(join(this.threadsDir, `${fresh.id}.json`), fresh);
    this.saveThreadsIndex();
  }

  private readThreadFile(threadId: string): AssistantThreadDetail {
    const file = join(this.threadsDir, `${threadId}.json`);
    if (existsSync(file)) {
      try {
        const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<AssistantThreadDetail>;
        return {
          id: parsed.id ?? threadId,
          title: parsed.title ?? "新对话",
          createdAt: parsed.createdAt ?? new Date().toISOString(),
          updatedAt: parsed.updatedAt ?? new Date().toISOString(),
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
    const created = this.createThreadObject({ id: threadId });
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

  private saveCheckpoints(): void {
    if (this.checkpoints.length > MAX_ROLLING_CHECKPOINTS) {
      this.checkpoints = this.checkpoints.slice(-MAX_ROLLING_CHECKPOINTS);
    }
    const data: CheckpointsFile = { version: 1, items: this.checkpoints };
    atomicWriteJson(this.checkpointsPath, data);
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
    thread.updatedAt = new Date().toISOString();
    const meta = this.threads.find((t) => t.id === thread.id);
    if (meta) {
      meta.title = thread.title;
      meta.updatedAt = thread.updatedAt;
      meta.messageCount = thread.messages.length;
      meta.modelId = thread.modelId;
    }
    atomicWriteJson(join(this.threadsDir, `${thread.id}.json`), thread);
    this.saveThreadsIndex();
  }

  createThread(opts: { title?: string; modelId?: string } = {}): AssistantThreadDetail {
    const created = this.createThreadObject({
      title: opts.title,
      modelId: opts.modelId ?? this.activeThread.modelId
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
    const idx = this.threads.findIndex((t) => t.id === threadId);
    if (idx === -1) {
      throw new SandboxError("THREAD_NOT_FOUND", `找不到指定的对话线程: ${threadId}`);
    }
    this.threads.splice(idx, 1);
    rmSync(join(this.threadsDir, `${threadId}.json`), { force: true });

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

  recordCheckpoint(diff: FileWriteSnapshot, summary = ""): {
    checkpoint: AssistantCheckpoint;
    fileChange: AssistantFileChange;
  } {
    const changeId = randomUUID();
    const now = new Date().toISOString();
    const finalSummary =
      summary.trim() || (diff.existedBefore ? `更新 ${diff.relPath}` : `新建 ${diff.relPath}`);

    const checkpoint: AssistantCheckpoint = {
      changeId,
      threadId: this.activeThreadId,
      relPath: diff.relPath,
      existedBefore: diff.existedBefore,
      beforeContent: diff.beforeContent,
      afterContent: diff.afterContent,
      addedLines: diff.addedLines,
      removedLines: diff.removedLines,
      diffLines: diff.diffLines,
      undone: false,
      summary: finalSummary,
      createdAt: now
    };

    this.checkpoints.push(checkpoint);
    this.saveCheckpoints();

    const fileChange: AssistantFileChange = {
      changeId,
      relPath: diff.relPath,
      existedBefore: diff.existedBefore,
      addedLines: diff.addedLines,
      removedLines: diff.removedLines,
      diffLines: diff.diffLines,
      undone: false,
      summary: finalSummary
    };

    return { checkpoint, fileChange };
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

      const disk = adapter.readCurrentFileForConflictCheck(relPath);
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

    for (const restore of plannedRestores) {
      adapter.restoreSnapshot(restore);
    }

    for (const cp of toUndo) {
      cp.undone = true;
    }
    this.saveCheckpoints();

    const undoneSet = new Set(toUndo.map((c) => c.changeId));
    const touchedThreads = new Set([
      this.activeThreadId,
      ...toUndo.map((c) => c.threadId).filter(Boolean)
    ]);

    for (const tid of touchedThreads) {
      const thread = tid === this.activeThreadId ? this.activeThread : this.readThreadFile(tid);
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
      if (modified) {
        this.saveThread(thread);
      }
    }

    return {
      undoneIds: Array.from(undoneSet),
      relPath: target.relPath
    };
  }
}

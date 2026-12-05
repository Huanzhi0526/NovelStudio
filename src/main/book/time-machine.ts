import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, resolve } from "node:path";
import { MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import { countNovelNetWords } from "../../shared/markdown-clean";
import type {
  TimeMachineRestoreResult,
  TimeMachineSnapshotDetail,
  TimeMachineSnapshotMeta,
  TimeMachineTrigger
} from "../../shared/types";
import {
  assertNoSymlinkInChain,
  atomicWriteInsideRoot,
  isStrictlyInside,
  SandboxError
} from "./book-sandbox-fs";
import {
  type CachedTimeMachineDb,
  closeAllTimeMachineDbs,
  closeTimeMachineDb,
  getOrOpenTimeMachineDb,
  MAX_SNAPSHOTS_PER_CHAPTER,
  migrateTimeMachineDbStorage,
  resolveRealBookRoot,
  safeRollback,
  sha256Hex
} from "./time-machine-db";

export interface TimeMachineServiceOptions {
  storageDir: string;
}

export interface RecordSnapshotInput {
  bookRoot: string;
  relPath: string;
  content: string;
  trigger: TimeMachineTrigger;
}

function normalizeManuscriptPathOrPrefix(
  realBookRoot: string,
  rawRelPath: string
): string | null {
  if (typeof rawRelPath !== "string" || !rawRelPath.trim() || rawRelPath.includes("\0")) {
    return null;
  }
  const parts = rawRelPath
    .replace(/\\/g, "/")
    .split("/")
    .filter(Boolean);
  if (parts.includes("..") || parts.includes(".") || parts.some((p) => p.startsWith("."))) {
    return null;
  }

  let bookRelParts: string[] | null = null;
  if (parts[0] === MANUSCRIPT_DIR_NAME) {
    bookRelParts = parts;
  } else if (parts.length >= 3 && parts[0] === basename(realBookRoot) && parts[1] === MANUSCRIPT_DIR_NAME) {
    bookRelParts = parts.slice(1);
  }

  if (!bookRelParts || bookRelParts.length < 2) return null;
  return bookRelParts.join("/");
}

/**
 * Normalizes a workspace-relative or book-relative manuscript path into
 * `正文/.../*.md`. Preserves original segment whitespace. Returns null if not under `正文/`.
 */
export function normalizeManuscriptRelPath(
  realBookRoot: string,
  rawRelPath: string
): string | null {
  const normalized = normalizeManuscriptPathOrPrefix(realBookRoot, rawRelPath);
  if (!normalized || !normalized.toLowerCase().endsWith(".md")) return null;
  return normalized;
}

export class BookTimeMachineService {
  readonly storageDir: string;
  private readonly dbs = new Map<string, CachedTimeMachineDb>();

  constructor(options: TimeMachineServiceOptions) {
    this.storageDir = resolve(options.storageDir);
  }

  private getDbEntryForBook(realBookRoot: string): CachedTimeMachineDb {
    return getOrOpenTimeMachineDb(this.dbs, this.storageDir, realBookRoot);
  }

  closeBook(bookRoot: string): void {
    closeTimeMachineDb(this.dbs, bookRoot);
  }

  closeAll(): void {
    closeAllTimeMachineDbs(this.dbs);
  }

  recordSnapshot(input: RecordSnapshotInput): TimeMachineSnapshotMeta | null {
    const realBook = resolveRealBookRoot(input.bookRoot);
    const relPath = normalizeManuscriptRelPath(realBook, input.relPath);
    if (!relPath) return null;

    const entry = this.getDbEntryForBook(realBook);
    const { db } = entry;
    const content = String(input.content ?? "");
    const contentHash = sha256Hex(content);

    if (input.trigger !== "before_restore" && input.trigger !== "ai_before_write") {
      const latest = entry.selectLatestHash.get(relPath) as { content_hash: string } | undefined;

      if (latest && latest.content_hash === contentHash) {
        return null;
      }
    }

    const id = randomUUID();
    const wordCount = countNovelNetWords(content);
    const createdAt = new Date().toISOString();

    db.exec("BEGIN IMMEDIATE");
    try {
      entry.insertSnapshot.run(id, relPath, contentHash, content, wordCount, input.trigger, createdAt);
      entry.pruneSnapshots.run(relPath, relPath, MAX_SNAPSHOTS_PER_CHAPTER);
      db.exec("COMMIT");
    } catch (err) {
      safeRollback(db);
      throw err;
    }

    return {
      id,
      relPath,
      contentHash,
      wordCount,
      trigger: input.trigger,
      createdAt
    };
  }

  listSnapshots(bookRoot: string, rawRelPath: string, limit = 100): TimeMachineSnapshotMeta[] {
    const realBook = resolveRealBookRoot(bookRoot);
    const relPath = normalizeManuscriptRelPath(realBook, rawRelPath);
    if (!relPath) return [];

    const entry = this.getDbEntryForBook(realBook);
    const rows = entry.listSnapshots.all(
      relPath,
      Math.min(MAX_SNAPSHOTS_PER_CHAPTER, Math.max(1, limit))
    ) as Array<{
      id: string;
      rel_path: string;
      content_hash: string;
      word_count: number;
      trigger: TimeMachineTrigger;
      created_at: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      relPath: r.rel_path,
      contentHash: r.content_hash,
      wordCount: r.word_count,
      trigger: r.trigger,
      createdAt: r.created_at
    }));
  }

  getSnapshot(bookRoot: string, snapshotId: string): TimeMachineSnapshotDetail | null {
    const realBook = resolveRealBookRoot(bookRoot);
    const entry = this.getDbEntryForBook(realBook);
    const row = entry.getSnapshotById.get(snapshotId) as
      | {
          id: string;
          rel_path: string;
          content_hash: string;
          content: string;
          word_count: number;
          trigger: TimeMachineTrigger;
          created_at: string;
        }
      | undefined;

    if (!row) return null;
    return {
      id: row.id,
      relPath: row.rel_path,
      contentHash: row.content_hash,
      content: row.content,
      wordCount: row.word_count,
      trigger: row.trigger,
      createdAt: row.created_at
    };
  }

  migratePathPrefix(bookRoot: string, oldRelPath: string, newRelPath: string): number {
    const realBook = resolveRealBookRoot(bookRoot);
    const oldNorm = normalizeManuscriptPathOrPrefix(realBook, oldRelPath);
    const newNorm = normalizeManuscriptPathOrPrefix(realBook, newRelPath);
    if (!oldNorm || !newNorm || oldNorm === newNorm) return 0;

    const entry = this.getDbEntryForBook(realBook);
    const { db } = entry;
    const prefixSlash = `${oldNorm}/`;

    db.exec("BEGIN IMMEDIATE");
    try {
      const rows = entry.selectPrefixRows.all(oldNorm, prefixSlash, prefixSlash) as Array<{
        id: string;
        rel_path: string;
      }>;

      if (rows.length === 0) {
        db.exec("COMMIT");
        return 0;
      }

      for (const row of rows) {
        const nextRel =
          row.rel_path === oldNorm ? newNorm : `${newNorm}${row.rel_path.slice(oldNorm.length)}`;
        entry.updateRowPath.run(nextRel, row.id);
      }

      db.exec("COMMIT");
      return rows.length;
    } catch (err) {
      safeRollback(db);
      throw err;
    }
  }

  migrateBookRoot(oldBookRoot: string, newBookRoot: string): boolean {
    return migrateTimeMachineDbStorage(this.dbs, this.storageDir, oldBookRoot, newBookRoot);
  }

  restoreSnapshot(
    bookRoot: string,
    snapshotId: string,
    optionsOrTargetAbs?: string | { targetAbsPath?: string; currentEditorContent?: string }
  ): TimeMachineRestoreResult {
    const realBook = resolveRealBookRoot(bookRoot);
    const targetSnap = this.getSnapshot(realBook, snapshotId);
    if (!targetSnap) {
      throw new SandboxError("SNAPSHOT_NOT_FOUND", "找不到指定的时光机历史快照");
    }

    const opts =
      typeof optionsOrTargetAbs === "string"
        ? { targetAbsPath: optionsOrTargetAbs }
        : (optionsOrTargetAbs ?? {});

    const expectedAbs = resolve(realBook, ...targetSnap.relPath.split("/"));
    const resolvedTarget = opts.targetAbsPath ? resolve(opts.targetAbsPath) : expectedAbs;
    const manuscriptCandidate = resolve(realBook, MANUSCRIPT_DIR_NAME);
    assertNoSymlinkInChain(realBook, manuscriptCandidate);
    const manuscriptDir = existsSync(manuscriptCandidate)
      ? realpathSync(manuscriptCandidate)
      : manuscriptCandidate;

    if (!isStrictlyInside(manuscriptDir, resolvedTarget)) {
      throw new SandboxError("PATH_TRAVERSAL", "时光机仅允许恢复 正文/ 目录内的章节文件");
    }
    assertNoSymlinkInChain(manuscriptDir, resolvedTarget);

    let diskContent: string | null = null;
    let backupSnapshot: TimeMachineSnapshotMeta | null = null;
    if (existsSync(resolvedTarget)) {
      const lst = lstatSync(resolvedTarget);
      if (lst.isSymbolicLink()) {
        throw new SandboxError("SYMLINK_FORBIDDEN", "禁止向符号链接恢复时光机快照");
      }
      const realTarget = realpathSync(resolvedTarget);
      if (!isStrictlyInside(manuscriptDir, realTarget)) {
        throw new SandboxError("PATH_TRAVERSAL", "恢复目标真实路径越界 正文/ 目录");
      }
      if (lst.isFile()) {
        diskContent = readFileSync(realTarget, "utf8");
        backupSnapshot = this.recordSnapshot({
          bookRoot: realBook,
          relPath: targetSnap.relPath,
          content: diskContent,
          trigger: "before_restore"
        });
      }
    }

    if (
      typeof opts.currentEditorContent === "string" &&
      (diskContent === null || opts.currentEditorContent !== diskContent)
    ) {
      backupSnapshot = this.recordSnapshot({
        bookRoot: realBook,
        relPath: targetSnap.relPath,
        content: opts.currentEditorContent,
        trigger: "before_restore"
      });
    }

    atomicWriteInsideRoot(realBook, resolvedTarget, targetSnap.content);

    return {
      snapshot: targetSnap,
      backupSnapshot,
      restoredContent: targetSnap.content,
      relPath: targetSnap.relPath,
      contentHash: targetSnap.contentHash
    };
  }
}

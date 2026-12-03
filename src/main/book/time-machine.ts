import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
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
  assertSafePathInput,
  atomicWriteInsideRoot,
  isStrictlyInside,
  SandboxError
} from "./book-sandbox-fs";

const MAX_SNAPSHOTS_PER_CHAPTER = 200;

const TIME_MACHINE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS snapshots (
  id TEXT PRIMARY KEY,
  rel_path TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  content TEXT NOT NULL,
  word_count INTEGER NOT NULL,
  trigger TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_snapshots_rel_time
  ON snapshots(rel_path, created_at DESC);
`;

export interface TimeMachineServiceOptions {
  storageDir: string;
}

export interface RecordSnapshotInput {
  bookRoot: string;
  relPath: string;
  content: string;
  trigger: TimeMachineTrigger;
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function resolveRealBookRoot(bookRoot: string): string {
  assertSafePathInput(bookRoot, "作品目录");
  const resolved = resolve(bookRoot);
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
    throw new SandboxError("BOOK_NOT_FOUND", `作品目录不存在: ${bookRoot}`);
  }
  return realpathSync(resolved);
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
  private readonly dbs = new Map<string, DatabaseSync>();

  constructor(options: TimeMachineServiceOptions) {
    this.storageDir = resolve(options.storageDir);
  }

  private getDbForBook(realBookRoot: string): DatabaseSync {
    const existing = this.dbs.get(realBookRoot);
    if (existing) return existing;

    mkdirSync(this.storageDir, { recursive: true });
    const bookHash = sha256Hex(realBookRoot).slice(0, 16);
    const dbPath = join(this.storageDir, `${bookHash}.sqlite`);
    const db = new DatabaseSync(dbPath);
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    db.exec(TIME_MACHINE_SCHEMA_SQL);
    this.dbs.set(realBookRoot, db);
    return db;
  }

  closeBook(bookRoot: string): void {
    const candidates = new Set<string>([resolve(bookRoot)]);
    try {
      candidates.add(resolveRealBookRoot(bookRoot));
    } catch {
      // bookRoot may already be inaccessible
    }
    for (const [key, db] of Array.from(this.dbs.entries())) {
      const normalizedKey = process.platform === "win32" ? key.toLowerCase() : key;
      const matches = Array.from(candidates).some((cand) => {
        const normalizedCand = process.platform === "win32" ? cand.toLowerCase() : cand;
        return normalizedKey === normalizedCand;
      });
      if (!matches) continue;
      try {
        db.close();
      } catch {
        // ignore close errors
      }
      this.dbs.delete(key);
    }
  }

  closeAll(): void {
    for (const db of this.dbs.values()) {
      try {
        db.close();
      } catch {
        // ignore close errors
      }
    }
    this.dbs.clear();
  }

  recordSnapshot(input: RecordSnapshotInput): TimeMachineSnapshotMeta | null {
    const realBook = resolveRealBookRoot(input.bookRoot);
    const relPath = normalizeManuscriptRelPath(realBook, input.relPath);
    if (!relPath) return null;

    const db = this.getDbForBook(realBook);
    const content = String(input.content ?? "");
    const contentHash = sha256Hex(content);

    if (input.trigger !== "before_restore") {
      const latest = db
        .prepare(
          `SELECT content_hash FROM snapshots
           WHERE rel_path = ?
           ORDER BY created_at DESC, rowid DESC
           LIMIT 1`
        )
        .get(relPath) as { content_hash: string } | undefined;

      if (latest && latest.content_hash === contentHash) {
        return null;
      }
    }

    const id = randomUUID();
    const wordCount = countNovelNetWords(content);
    const createdAt = new Date().toISOString();

    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(
        `INSERT INTO snapshots(id, rel_path, content_hash, content, word_count, trigger, created_at)
         VALUES(?, ?, ?, ?, ?, ?, ?)`
      ).run(id, relPath, contentHash, content, wordCount, input.trigger, createdAt);

      db.prepare(
        `DELETE FROM snapshots
         WHERE rel_path = ?
           AND id NOT IN (
             SELECT id FROM snapshots
             WHERE rel_path = ?
             ORDER BY created_at DESC, rowid DESC
             LIMIT ?
           )`
      ).run(relPath, relPath, MAX_SNAPSHOTS_PER_CHAPTER);

      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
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

    const db = this.getDbForBook(realBook);
    const rows = db
      .prepare(
        `SELECT id, rel_path, content_hash, word_count, trigger, created_at
         FROM snapshots
         WHERE rel_path = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?`
      )
      .all(relPath, Math.min(MAX_SNAPSHOTS_PER_CHAPTER, Math.max(1, limit))) as Array<{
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
    const db = this.getDbForBook(realBook);
    const row = db
      .prepare(
        `SELECT id, rel_path, content_hash, content, word_count, trigger, created_at
         FROM snapshots WHERE id = ?`
      )
      .get(snapshotId) as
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

    const db = this.getDbForBook(realBook);
    const prefixSlash = `${oldNorm}/`;

    db.exec("BEGIN IMMEDIATE");
    try {
      const rows = db
        .prepare(
          `SELECT id, rel_path FROM snapshots
           WHERE rel_path = ? OR substr(rel_path, 1, length(?)) = ?`
        )
        .all(oldNorm, prefixSlash, prefixSlash) as Array<{
        id: string;
        rel_path: string;
      }>;

      if (rows.length === 0) {
        db.exec("COMMIT");
        return 0;
      }

      const updateStmt = db.prepare("UPDATE snapshots SET rel_path = ? WHERE id = ?");
      for (const row of rows) {
        const nextRel =
          row.rel_path === oldNorm ? newNorm : `${newNorm}${row.rel_path.slice(oldNorm.length)}`;
        updateStmt.run(nextRel, row.id);
      }

      db.exec("COMMIT");
      return rows.length;
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  migrateBookRoot(oldBookRoot: string, newBookRoot: string): boolean {
    const resolveCanonicalForMigration = (targetPath: string): string => {
      const resolved = resolve(targetPath);
      if (existsSync(resolved)) {
        return realpathSync(resolved);
      }
      const parent = dirname(resolved);
      if (existsSync(parent)) {
        return join(realpathSync(parent), basename(resolved));
      }
      return resolved;
    };

    const oldReal = resolveCanonicalForMigration(oldBookRoot);
    const newReal = resolveCanonicalForMigration(newBookRoot);
    const oldHash = sha256Hex(oldReal).slice(0, 16);
    const newHash = sha256Hex(newReal).slice(0, 16);
    if (oldHash === newHash) return false;

    const oldDbPath = join(this.storageDir, `${oldHash}.sqlite`);
    const newDbPath = join(this.storageDir, `${newHash}.sqlite`);
    if (!existsSync(oldDbPath) || existsSync(newDbPath)) {
      return false;
    }

    const runCheckpoint = (
      db: DatabaseSync
    ): { busy: number; log: number; checkpointed: number } | undefined => {
      db.exec("PRAGMA busy_timeout = 150;");
      return db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get() as
        | { busy: number; log: number; checkpointed: number }
        | undefined;
    };

    const vacuumIntoTarget = (db: DatabaseSync): void => {
      const tmpTarget = `${newDbPath}.${randomUUID()}.tmp`;
      try {
        db.prepare("VACUUM INTO ?").run(tmpTarget);
        renameSync(tmpTarget, newDbPath);
      } finally {
        rmSync(tmpTarget, { force: true });
      }
    };

    const openDb = this.dbs.get(oldReal);
    let fullyCheckpointed = false;
    let migratedViaVacuum = false;

    if (openDb) {
      try {
        const res = runCheckpoint(openDb);
        fullyCheckpointed =
          !res || (res.busy === 0 && (res.log === 0 || res.checkpointed >= res.log));
        if (!fullyCheckpointed) {
          vacuumIntoTarget(openDb);
          migratedViaVacuum = true;
        }
      } finally {
        openDb.close();
        this.dbs.delete(oldReal);
      }
    } else if (existsSync(`${oldDbPath}-wal`)) {
      const tempDb = new DatabaseSync(oldDbPath);
      try {
        tempDb.exec("PRAGMA busy_timeout = 5000;");
        const res = runCheckpoint(tempDb);
        fullyCheckpointed =
          !res || (res.busy === 0 && (res.log === 0 || res.checkpointed >= res.log));
        if (!fullyCheckpointed) {
          vacuumIntoTarget(tempDb);
          migratedViaVacuum = true;
        }
      } finally {
        tempDb.close();
      }
    } else {
      fullyCheckpointed = true;
    }

    if (migratedViaVacuum) {
      // Do NOT delete oldDbPath-wal while external readers hold transactions; newDbPath already contains all committed snapshots.
      return true;
    }

    if (!fullyCheckpointed) {
      return false;
    }

    rmSync(`${oldDbPath}-wal`, { force: true });
    rmSync(`${oldDbPath}-shm`, { force: true });
    renameSync(oldDbPath, newDbPath);
    return true;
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

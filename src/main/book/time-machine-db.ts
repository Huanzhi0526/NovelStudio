import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { normalizePathKey } from "../utils/path-utils";
import { assertSafePathInput, SandboxError } from "./book-sandbox-fs";

export const MAX_SNAPSHOTS_PER_CHAPTER = 200;
export const MAX_OPEN_TIME_MACHINE_DBS = 8;

export interface CachedTimeMachineDb {
  db: DatabaseSync;
  selectLatestHash: StatementSync;
  insertSnapshot: StatementSync;
  pruneSnapshots: StatementSync;
  listSnapshots: StatementSync;
  getSnapshotById: StatementSync;
  selectPrefixRows: StatementSync;
  updateRowPath: StatementSync;
}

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

export function safeRollback(db: DatabaseSync): void {
  try {
    db.exec("ROLLBACK");
  } catch {
    // Ignore when no transaction is active
  }
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function resolveRealBookRoot(bookRoot: string): string {
  assertSafePathInput(bookRoot, "作品目录");
  const resolved = resolve(bookRoot);
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
    throw new SandboxError("BOOK_NOT_FOUND", `作品目录不存在: ${bookRoot}`);
  }
  return realpathSync(resolved);
}

export function getOrOpenTimeMachineDb(
  dbs: Map<string, CachedTimeMachineDb>,
  storageDir: string,
  realBookRoot: string
): CachedTimeMachineDb {
  const mapKey = normalizePathKey(realBookRoot);
  const existing = dbs.get(mapKey);
  if (existing) {
    // Refresh LRU insertion order
    dbs.delete(mapKey);
    dbs.set(mapKey, existing);
    return existing;
  }

  while (dbs.size >= MAX_OPEN_TIME_MACHINE_DBS) {
    const oldestKey = dbs.keys().next().value;
    if (!oldestKey) break;
    const oldest = dbs.get(oldestKey);
    dbs.delete(oldestKey);
    try {
      oldest?.db.close();
    } catch {
      // ignore eviction close errors
    }
  }

  mkdirSync(storageDir, { recursive: true });
  const bookHash = sha256Hex(mapKey).slice(0, 16);
  const dbPath = join(storageDir, `${bookHash}.sqlite`);
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
  db.exec(TIME_MACHINE_SCHEMA_SQL);
  const entry: CachedTimeMachineDb = {
    db,
    selectLatestHash: db.prepare(
      `SELECT content_hash FROM snapshots
       WHERE rel_path = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT 1`
    ),
    insertSnapshot: db.prepare(
      `INSERT INTO snapshots(id, rel_path, content_hash, content, word_count, trigger, created_at)
       VALUES(?, ?, ?, ?, ?, ?, ?)`
    ),
    pruneSnapshots: db.prepare(
      `DELETE FROM snapshots
       WHERE rel_path = ?
         AND id NOT IN (
           SELECT id FROM snapshots
           WHERE rel_path = ?
           ORDER BY created_at DESC, rowid DESC
           LIMIT ?
         )`
    ),
    listSnapshots: db.prepare(
      `SELECT id, rel_path, content_hash, word_count, trigger, created_at
       FROM snapshots
       WHERE rel_path = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?`
    ),
    getSnapshotById: db.prepare(
      `SELECT id, rel_path, content_hash, content, word_count, trigger, created_at
       FROM snapshots WHERE id = ?`
    ),
    selectPrefixRows: db.prepare(
      `SELECT id, rel_path FROM snapshots
       WHERE rel_path = ? OR substr(rel_path, 1, length(?)) = ?`
    ),
    updateRowPath: db.prepare("UPDATE snapshots SET rel_path = ? WHERE id = ?")
  };
  dbs.set(mapKey, entry);
  return entry;
}

export function closeTimeMachineDb(
  dbs: Map<string, CachedTimeMachineDb>,
  bookRoot: string
): void {
  const candidates = new Set<string>([normalizePathKey(bookRoot)]);
  try {
    candidates.add(normalizePathKey(resolveRealBookRoot(bookRoot)));
  } catch {
    // bookRoot may already be inaccessible
  }
  for (const key of candidates) {
    const entry = dbs.get(key);
    if (!entry) continue;
    try {
      entry.db.close();
    } catch {
      // ignore close errors
    }
    dbs.delete(key);
  }
}

export function closeAllTimeMachineDbs(dbs: Map<string, CachedTimeMachineDb>): void {
  for (const entry of dbs.values()) {
    try {
      entry.db.close();
    } catch {
      // ignore close errors
    }
  }
  dbs.clear();
}

export function migrateTimeMachineDbStorage(
  dbs: Map<string, CachedTimeMachineDb>,
  storageDir: string,
  oldBookRoot: string,
  newBookRoot: string
): boolean {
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
  const oldKey = process.platform === "win32" ? oldReal.toLowerCase() : oldReal;
  const newKey = process.platform === "win32" ? newReal.toLowerCase() : newReal;
  const oldHash = sha256Hex(oldKey).slice(0, 16);
  const newHash = sha256Hex(newKey).slice(0, 16);
  if (oldHash === newHash) return false;

  const oldDbPath = join(storageDir, `${oldHash}.sqlite`);
  const newDbPath = join(storageDir, `${newHash}.sqlite`);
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

  const openEntry = dbs.get(oldKey);
  const openDb = openEntry?.db;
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
      dbs.delete(oldKey);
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

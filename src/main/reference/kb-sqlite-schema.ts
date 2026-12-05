import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { KbMountConfig, KbMountStatus } from "../../shared/types";
import {
  collectCanonicalBookKeys,
  removeBookScopeEntry,
  resolveBookScopeOverride
} from "./kb-scope-utils";

export const MAX_KB_RANGE_SPAN = 80;
export const MAX_KB_RANGE_WINDOW = 120;
export const DEFAULT_KB_RANGE_MAX_CHARS = 24_000;

export const KB_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS kb_mounts (
  mount_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  root_path TEXT NOT NULL UNIQUE,
  root_identity TEXT NOT NULL DEFAULT '',
  enabled_by_default INTEGER NOT NULL DEFAULT 0,
  book_scopes_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  last_synced_at TEXT,
  last_error TEXT
);

CREATE TABLE IF NOT EXISTS kb_docs (
  doc_id TEXT PRIMARY KEY,
  mount_id TEXT NOT NULL REFERENCES kb_mounts(mount_id) ON DELETE CASCADE,
  rel_path TEXT NOT NULL,
  folder_path TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  format TEXT NOT NULL,
  doc_kind TEXT NOT NULL,
  char_count INTEGER NOT NULL DEFAULT 0,
  paragraph_count INTEGER NOT NULL DEFAULT 0,
  mtime_ms REAL NOT NULL DEFAULT 0,
  size INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  aliases_json TEXT NOT NULL DEFAULT '[]',
  headings_json TEXT NOT NULL DEFAULT '[]',
  full_text TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  UNIQUE(mount_id, rel_path)
);
CREATE INDEX IF NOT EXISTS idx_kb_docs_mount ON kb_docs(mount_id, doc_kind, folder_path);

CREATE TABLE IF NOT EXISTS kb_paragraphs (
  doc_id TEXT NOT NULL REFERENCES kb_docs(doc_id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  chapter_title TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL,
  PRIMARY KEY (doc_id, ordinal)
);

CREATE TABLE IF NOT EXISTS kb_chunks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chunk_id TEXT NOT NULL UNIQUE,
  doc_id TEXT NOT NULL REFERENCES kb_docs(doc_id) ON DELETE CASCADE,
  mount_id TEXT NOT NULL REFERENCES kb_mounts(mount_id) ON DELETE CASCADE,
  doc_kind TEXT NOT NULL,
  chapter_title TEXT NOT NULL DEFAULT '',
  start_ordinal INTEGER NOT NULL,
  end_ordinal INTEGER NOT NULL,
  text TEXT NOT NULL,
  search_text TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_kb_chunks_doc ON kb_chunks(doc_id);
CREATE INDEX IF NOT EXISTS idx_kb_chunks_mount ON kb_chunks(mount_id, doc_kind);

CREATE VIRTUAL TABLE IF NOT EXISTS kb_fts USING fts5(
  chunk_id UNINDEXED,
  doc_id UNINDEXED,
  mount_id UNINDEXED,
  doc_kind UNINDEXED,
  title_tokens,
  body_tokens,
  tokenize='unicode61 remove_diacritics 0'
);
`;

export interface KbMountRecord extends KbMountConfig {
  rootIdentity: string;
}

export interface StoredKbDocFingerprint {
  docId: string;
  relPath: string;
  mtimeMs: number;
  size: number;
  sha256: string;
}

export function ensureKbSchemaMigrations(db: DatabaseSync): void {
  const cols = db.prepare("PRAGMA table_info(kb_mounts)").all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === "root_identity")) {
    db.exec("ALTER TABLE kb_mounts ADD COLUMN root_identity TEXT NOT NULL DEFAULT ''");
  }
}

export function normalizeKbFolderPrefix(raw?: string): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) return "";
  // On Windows, normalize path separators from user/UI input; on POSIX preserve literal characters except edge slashes
  const sepNormalized = process.platform === "win32" ? trimmed.replace(/\\/g, "/") : trimmed;
  return sepNormalized.replace(/^\/+|\/+$/g, "");
}

export function makeStableKbDocId(mountId: string, relPath: string): string {
  const hash = createHash("sha256").update(`${mountId}\0${relPath}`).digest("hex").slice(0, 16);
  return `kbd_${hash}`;
}

export function parseJsonStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function parseBookScopes(raw: string): Record<string, boolean> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "boolean") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export interface KbMountRow {
  mount_id: string;
  name: string;
  root_path: string;
  root_identity?: string | null;
  enabled_by_default: number;
  book_scopes_json: string;
  created_at: string;
  last_synced_at: string | null;
  last_error: string | null;
}

export function rowToMountRecord(row: KbMountRow): KbMountRecord {
  return {
    id: row.mount_id,
    name: row.name,
    rootPath: row.root_path,
    rootIdentity: row.root_identity ?? "",
    enabledByDefault: Boolean(row.enabled_by_default),
    bookScopes: parseBookScopes(row.book_scopes_json),
    createdAt: row.created_at,
    lastSyncedAt: row.last_synced_at,
    lastError: row.last_error
  };
}

export function toPublicMountConfig(rec: KbMountRecord): KbMountConfig {
  return {
    id: rec.id,
    name: rec.name,
    rootPath: rec.rootPath,
    enabledByDefault: rec.enabledByDefault,
    bookScopes: rec.bookScopes,
    createdAt: rec.createdAt,
    lastSyncedAt: rec.lastSyncedAt,
    lastError: rec.lastError
  };
}

export function loadDocFingerprintsByMount(
  db: DatabaseSync,
  mountId: string
): Map<string, StoredKbDocFingerprint> {
  const rows = db
    .prepare("SELECT doc_id, rel_path, mtime_ms, size, sha256 FROM kb_docs WHERE mount_id = ?")
    .all(mountId) as Array<{
    doc_id: string;
    rel_path: string;
    mtime_ms: number;
    size: number;
    sha256: string;
  }>;
  const map = new Map<string, StoredKbDocFingerprint>();
  for (const r of rows) {
    map.set(r.rel_path, {
      docId: r.doc_id,
      relPath: r.rel_path,
      mtimeMs: r.mtime_ms,
      size: r.size,
      sha256: r.sha256
    });
  }
  return map;
}

export function loadAllMountRecordsFromDb(db: DatabaseSync): KbMountRecord[] {
  const rows = db
    .prepare(
      `SELECT mount_id, name, root_path, root_identity, enabled_by_default, book_scopes_json,
              created_at, last_synced_at, last_error
       FROM kb_mounts ORDER BY created_at ASC, name ASC`
    )
    .all() as unknown as KbMountRow[];
  return rows.map(rowToMountRecord);
}

export function getMountRecordFromDb(db: DatabaseSync, mountId: string): KbMountRecord | null {
  const row = db
    .prepare(
      `SELECT mount_id, name, root_path, root_identity, enabled_by_default, book_scopes_json,
              created_at, last_synced_at, last_error
       FROM kb_mounts WHERE mount_id = ?`
    )
    .get(mountId) as KbMountRow | undefined;
  return row ? rowToMountRecord(row) : null;
}

export function listMountStatusesFromDb(
  db: DatabaseSync,
  syncingMountIds: ReadonlySet<string>,
  bookKey?: string | null
): KbMountStatus[] {
  const records = loadAllMountRecordsFromDb(db);
  const docStats = db
    .prepare(
      `SELECT mount_id,
              count(*) AS doc_count,
              sum(CASE WHEN doc_kind = 'note' THEN 1 ELSE 0 END) AS note_count,
              sum(CASE WHEN doc_kind = 'long_work' THEN 1 ELSE 0 END) AS long_count
       FROM kb_docs GROUP BY mount_id`
    )
    .all() as Array<{ mount_id: string; doc_count: number; note_count: number; long_count: number }>;
  const chunkStats = db
    .prepare("SELECT mount_id, count(*) AS chunk_count FROM kb_chunks GROUP BY mount_id")
    .all() as Array<{ mount_id: string; chunk_count: number }>;

  const docMap = new Map(docStats.map((r) => [r.mount_id, r]));
  const chunkMap = new Map(chunkStats.map((r) => [r.mount_id, r.chunk_count]));

  return records.map((rec) => {
    const cfg = toPublicMountConfig(rec);
    const ds = docMap.get(cfg.id);
    const currentBookOverride = resolveBookScopeOverride(cfg, bookKey);
    return {
      ...cfg,
      effectiveEnabled: currentBookOverride !== null ? currentBookOverride : cfg.enabledByDefault,
      currentBookOverride,
      docCount: ds?.doc_count ?? 0,
      noteCount: ds?.note_count ?? 0,
      longWorkCount: ds?.long_count ?? 0,
      chunkCount: chunkMap.get(cfg.id) ?? 0,
      syncing: syncingMountIds.has(cfg.id)
    };
  });
}

export function buildFallbackMountStatus(
  mountId: string,
  bookKey?: string | null,
  rec?: KbMountRecord
): KbMountStatus {
  if (rec) {
    const cfg = toPublicMountConfig(rec);
    const ov = resolveBookScopeOverride(cfg, bookKey);
    return {
      ...cfg,
      effectiveEnabled: ov !== null ? ov : cfg.enabledByDefault,
      currentBookOverride: ov,
      docCount: 0,
      noteCount: 0,
      longWorkCount: 0,
      chunkCount: 0,
      syncing: false
    };
  }
  return {
    id: mountId,
    name: "",
    rootPath: "",
    enabledByDefault: false,
    bookScopes: {},
    createdAt: "",
    effectiveEnabled: false,
    currentBookOverride: null,
    docCount: 0,
    noteCount: 0,
    longWorkCount: 0,
    chunkCount: 0,
    syncing: false
  };
}

export function deleteMountFromDbTx(db: DatabaseSync, mountId: string): number {
  let changed = 0;
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("DELETE FROM kb_fts WHERE mount_id = ?").run(mountId);
    db.prepare("DELETE FROM kb_chunks WHERE mount_id = ?").run(mountId);
    db.prepare("DELETE FROM kb_paragraphs WHERE doc_id IN (SELECT doc_id FROM kb_docs WHERE mount_id = ?)").run(mountId);
    db.prepare("DELETE FROM kb_docs WHERE mount_id = ?").run(mountId);
    changed = Number(db.prepare("DELETE FROM kb_mounts WHERE mount_id = ?").run(mountId).changes);
    db.exec("COMMIT");
    return changed;
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore rollback error
    }
    throw err;
  }
}

export function migrateMountGlobalDefaultsTx(db: DatabaseSync, bookRoots: readonly string[]): number {
  const canonBooks = collectCanonicalBookKeys(bookRoots);
  const legacyMounts = loadAllMountRecordsFromDb(db).filter((r) => r.enabledByDefault);
  if (legacyMounts.length === 0) return 0;

  db.exec("BEGIN IMMEDIATE");
  try {
    const stmt = db.prepare(
      "UPDATE kb_mounts SET enabled_by_default = 0, book_scopes_json = ? WHERE mount_id = ?"
    );
    for (const rec of legacyMounts) {
      const nextScopes = { ...rec.bookScopes };
      for (const canonBook of canonBooks) {
        if (resolveBookScopeOverride(rec, canonBook) === null) {
          nextScopes[canonBook] = true;
        }
      }
      stmt.run(JSON.stringify(nextScopes), rec.id);
    }
    db.exec("COMMIT");
    return legacyMounts.length;
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore rollback error
    }
    throw err;
  }
}

export function cleanupMountBookScopeTx(db: DatabaseSync, bookRoot: string): number {
  const updates: Array<{ id: string; nextScopes: Record<string, boolean> }> = [];
  for (const rec of loadAllMountRecordsFromDb(db)) {
    const { nextScopes, removed } = removeBookScopeEntry(rec.bookScopes, bookRoot);
    if (removed) updates.push({ id: rec.id, nextScopes });
  }
  if (updates.length === 0) return 0;

  db.exec("BEGIN IMMEDIATE");
  try {
    const stmt = db.prepare("UPDATE kb_mounts SET book_scopes_json = ? WHERE mount_id = ?");
    for (const u of updates) stmt.run(JSON.stringify(u.nextScopes), u.id);
    db.exec("COMMIT");
    return updates.length;
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore rollback error
    }
    throw err;
  }
}

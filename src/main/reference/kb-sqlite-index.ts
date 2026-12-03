import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  KbDocFormat,
  KbDocKind,
  KbDocSummary,
  KbMountConfig,
  KbMountStatus,
  KbParagraphItem,
  KbReadDocResult,
  KbReadRangeResult,
  KbSearchHit,
  KbTreeResult
} from "../../shared/types";
import { SandboxError } from "../book/book-sandbox-fs";
import type { ParsedKbDocument } from "./kb-folder-scanner";
import {
  buildExcerptSnippet,
  buildFtsMatchExpression,
  extractSearchTermsV2,
  normalizeTextV2
} from "./text-index";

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

export function rowToMountRecord(row: {
  mount_id: string;
  name: string;
  root_path: string;
  root_identity?: string | null;
  enabled_by_default: number;
  book_scopes_json: string;
  created_at: string;
  last_synced_at: string | null;
  last_error: string | null;
}): KbMountRecord {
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

export function upsertParsedKbDoc(
  db: DatabaseSync,
  mountId: string,
  parsed: ParsedKbDocument
): string | null {
  const docId = makeStableKbDocId(mountId, parsed.relPath);
  const updatedAt = new Date().toISOString();

  db.exec("BEGIN IMMEDIATE");
  try {
    const mountStillExists = db
      .prepare("SELECT 1 FROM kb_mounts WHERE mount_id = ?")
      .get(mountId);
    if (!mountStillExists) {
      db.exec("ROLLBACK");
      return null;
    }

    db.prepare("DELETE FROM kb_fts WHERE doc_id = ?").run(docId);
    db.prepare("DELETE FROM kb_chunks WHERE doc_id = ?").run(docId);
    db.prepare("DELETE FROM kb_paragraphs WHERE doc_id = ?").run(docId);

    db.prepare(
      `INSERT INTO kb_docs(
         doc_id, mount_id, rel_path, folder_path, title, format, doc_kind,
         char_count, paragraph_count, mtime_ms, size, sha256,
         tags_json, aliases_json, headings_json, full_text, updated_at
       ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(doc_id) DO UPDATE SET
         mount_id=excluded.mount_id,
         rel_path=excluded.rel_path,
         folder_path=excluded.folder_path,
         title=excluded.title,
         format=excluded.format,
         doc_kind=excluded.doc_kind,
         char_count=excluded.char_count,
         paragraph_count=excluded.paragraph_count,
         mtime_ms=excluded.mtime_ms,
         size=excluded.size,
         sha256=excluded.sha256,
         tags_json=excluded.tags_json,
         aliases_json=excluded.aliases_json,
         headings_json=excluded.headings_json,
         full_text=excluded.full_text,
         updated_at=excluded.updated_at`
    ).run(
      docId,
      mountId,
      parsed.relPath,
      parsed.folderPath,
      parsed.title,
      parsed.format,
      parsed.docKind,
      parsed.charCount,
      parsed.paragraphCount,
      parsed.mtimeMs,
      parsed.size,
      parsed.sha256,
      JSON.stringify(parsed.tags),
      JSON.stringify(parsed.aliases),
      JSON.stringify(parsed.headings),
      parsed.fullText,
      updatedAt
    );

    const insPara = db.prepare(
      "INSERT INTO kb_paragraphs(doc_id, ordinal, chapter_title, text) VALUES(?, ?, ?, ?)"
    );
    for (const p of parsed.paragraphs) {
      insPara.run(docId, p.ordinal, p.chapterTitle, p.text);
    }

    const insChunk = db.prepare(
      `INSERT INTO kb_chunks(chunk_id, doc_id, mount_id, doc_kind, chapter_title, start_ordinal, end_ordinal, text, search_text)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insFts = db.prepare(
      `INSERT INTO kb_fts(rowid, chunk_id, doc_id, mount_id, doc_kind, title_tokens, body_tokens)
       VALUES(?, ?, ?, ?, ?, ?, ?)`
    );

    for (const chunk of parsed.chunks) {
      const chunkId = `${docId}_${chunk.startOrdinal}_${chunk.endOrdinal}_${randomUUID().slice(0, 6)}`;
      const res = insChunk.run(
        chunkId,
        docId,
        mountId,
        parsed.docKind,
        chunk.chapterTitle,
        chunk.startOrdinal,
        chunk.endOrdinal,
        chunk.text,
        chunk.searchText
      );
      insFts.run(
        res.lastInsertRowid,
        chunkId,
        docId,
        mountId,
        parsed.docKind,
        chunk.titleTokens,
        chunk.bodyTokens
      );
    }

    db.exec("COMMIT");
    return docId;
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore rollback failure if no active txn
    }
    throw err;
  }
}

export function deleteKbDocsByIds(db: DatabaseSync, docIds: readonly string[]): void {
  if (docIds.length === 0) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    const delFts = db.prepare("DELETE FROM kb_fts WHERE doc_id = ?");
    const delChunks = db.prepare("DELETE FROM kb_chunks WHERE doc_id = ?");
    const delParas = db.prepare("DELETE FROM kb_paragraphs WHERE doc_id = ?");
    const delDoc = db.prepare("DELETE FROM kb_docs WHERE doc_id = ?");
    for (const id of docIds) {
      delFts.run(id);
      delChunks.run(id);
      delParas.run(id);
      delDoc.run(id);
    }
    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore
    }
    throw err;
  }
}

export function queryKbTree(
  db: DatabaseSync,
  mounts: readonly KbMountStatus[],
  options: {
    mountId?: string;
    folderPrefix?: string;
    docKind?: KbDocKind;
    limit?: number;
  } = {}
): KbTreeResult {
  // Always enforce per-book effectiveEnabled scope even when caller supplies an explicit mountId
  const enabledMounts = mounts.filter((m) => m.effectiveEnabled);
  const activeMountIds = options.mountId
    ? enabledMounts.filter((m) => m.id === options.mountId).map((m) => m.id)
    : enabledMounts.map((m) => m.id);

  if (activeMountIds.length === 0) {
    return { mounts: [...mounts], folders: [], docs: [], totalDocs: 0 };
  }

  const mountJson = JSON.stringify(activeMountIds);
  const folderPrefix = normalizeKbFolderPrefix(options.folderPrefix);
  const docKindFilter = options.docKind ?? "";
  const limit = Math.min(500, Math.max(1, options.limit ?? 200));

  const rows = db
    .prepare(
      `SELECT d.doc_id, d.mount_id, m.name AS mount_name, d.rel_path, d.folder_path,
              d.title, d.format, d.doc_kind, d.char_count, d.paragraph_count,
              d.tags_json, d.aliases_json, d.headings_json, d.updated_at
       FROM kb_docs d
       JOIN kb_mounts m ON m.mount_id = d.mount_id
       WHERE d.mount_id IN (SELECT value FROM json_each(?))
         AND (? = '' OR d.doc_kind = ?)
         AND (? = '' OR d.folder_path = ? OR substr(d.folder_path, 1, length(?) + 1) = ? || '/')
       ORDER BY CASE WHEN d.doc_kind = 'note' THEN 0 ELSE 1 END, d.rel_path
       LIMIT ?`
    )
    .all(
      mountJson,
      docKindFilter,
      docKindFilter,
      folderPrefix,
      folderPrefix,
      folderPrefix,
      folderPrefix,
      limit
    ) as Array<{
    doc_id: string;
    mount_id: string;
    mount_name: string;
    rel_path: string;
    folder_path: string;
    title: string;
    format: KbDocFormat;
    doc_kind: KbDocKind;
    char_count: number;
    paragraph_count: number;
    tags_json: string;
    aliases_json: string;
    headings_json: string;
    updated_at: string;
  }>;

  const docs: KbDocSummary[] = rows.map((r) => ({
    docId: r.doc_id,
    mountId: r.mount_id,
    mountName: r.mount_name,
    relPath: r.rel_path,
    folderPath: r.folder_path,
    title: r.title,
    format: r.format,
    docKind: r.doc_kind,
    charCount: r.char_count,
    paragraphCount: r.paragraph_count,
    tags: parseJsonStringArray(r.tags_json),
    aliases: parseJsonStringArray(r.aliases_json),
    headings: parseJsonStringArray(r.headings_json),
    updatedAt: r.updated_at
  }));

  const folderMap = new Map<string, { mountId: string; mountName: string; folderPath: string; docCount: number }>();
  for (const d of docs) {
    const key = `${d.mountId}::${d.folderPath}`;
    const existing = folderMap.get(key);
    if (existing) existing.docCount += 1;
    else {
      folderMap.set(key, {
        mountId: d.mountId,
        mountName: d.mountName,
        folderPath: d.folderPath,
        docCount: 1
      });
    }
  }

  return {
    mounts: [...mounts],
    folders: Array.from(folderMap.values()),
    docs,
    totalDocs: docs.length
  };
}

export function queryKbFtsSearch(
  db: DatabaseSync,
  query: string,
  mountIds: readonly string[],
  options: {
    folderPrefix?: string;
    docKind?: KbDocKind;
    limit?: number;
  } = {}
): KbSearchHit[] {
  if (mountIds.length === 0) return [];
  const limit = Math.min(40, Math.max(1, options.limit ?? 15));
  const terms = extractSearchTermsV2(query);
  const expr = buildFtsMatchExpression(terms);
  const normQuery = normalizeTextV2(query);
  const mountJson = JSON.stringify(mountIds);
  const folderPrefix = normalizeKbFolderPrefix(options.folderPrefix);
  const docKindFilter = options.docKind ?? "";

  const hits: KbSearchHit[] = [];

  if (expr) {
    const rows = db
      .prepare(
        `SELECT c.chunk_id, c.doc_id, c.mount_id, m.name AS mount_name, d.rel_path,
                d.title, d.format, d.doc_kind, d.tags_json, c.chapter_title,
                c.start_ordinal, c.end_ordinal, c.text, c.search_text,
                bm25(kb_fts, 1.8, 1.0) AS rank
         FROM kb_fts
         JOIN kb_chunks c ON c.id = kb_fts.rowid
         JOIN kb_docs d ON d.doc_id = c.doc_id
         JOIN kb_mounts m ON m.mount_id = c.mount_id
         WHERE kb_fts MATCH ?
           AND c.mount_id IN (SELECT value FROM json_each(?))
           AND (? = '' OR d.doc_kind = ?)
           AND (? = '' OR d.folder_path = ? OR substr(d.folder_path, 1, length(?) + 1) = ? || '/')
         ORDER BY CASE WHEN d.doc_kind = 'note' THEN 0 ELSE 1 END, rank, c.id
         LIMIT ?`
      )
      .all(
        expr,
        mountJson,
        docKindFilter,
        docKindFilter,
        folderPrefix,
        folderPrefix,
        folderPrefix,
        folderPrefix,
        limit * 4
      ) as Array<{
      chunk_id: string;
      doc_id: string;
      mount_id: string;
      mount_name: string;
      rel_path: string;
      title: string;
      format: KbDocFormat;
      doc_kind: KbDocKind;
      tags_json: string;
      chapter_title: string;
      start_ordinal: number;
      end_ordinal: number;
      text: string;
      search_text: string;
      rank: number;
    }>;

    for (const r of rows) {
      const tags = parseJsonStringArray(r.tags_json);
      const normTitle = normalizeTextV2(`${r.title} ${r.rel_path} ${tags.join(" ")}`);
      let bodyMatches = 0;
      let titleMatches = 0;
      for (const t of terms) {
        if (r.search_text.includes(t)) bodyMatches += 1;
        if (normTitle.includes(t)) titleMatches += 1;
      }
      const bm25Score = Math.min(14, Math.max(0, -r.rank));
      const notePriorityBoost = r.doc_kind === "note" ? 14 : 0;
      const score = bodyMatches * 2.2 + titleMatches * 4 + bm25Score + notePriorityBoost;

      hits.push({
        hitId: `kb:${r.chunk_id}`,
        docId: r.doc_id,
        mountId: r.mount_id,
        mountName: r.mount_name,
        relPath: r.rel_path,
        title: r.title,
        format: r.format,
        docKind: r.doc_kind,
        ...(r.chapter_title ? { chapterTitle: r.chapter_title } : {}),
        paragraphStart: r.start_ordinal,
        paragraphEnd: r.end_ordinal,
        snippet: buildExcerptSnippet(r.text, terms),
        score,
        tags
      });
    }
  }

  // Fallback literal substring scan (immune to LIKE wildcards `%` and `_`)
  if (hits.length === 0 && normQuery.length >= 2) {
    const fallbackTerms = terms.length > 0 ? terms : [normQuery];
    const rows = db
      .prepare(
        `SELECT c.chunk_id, c.doc_id, c.mount_id, m.name AS mount_name, d.rel_path,
                d.title, d.format, d.doc_kind, d.tags_json, c.chapter_title,
                c.start_ordinal, c.end_ordinal, c.text, c.search_text
         FROM kb_chunks c
         JOIN kb_docs d ON d.doc_id = c.doc_id
         JOIN kb_mounts m ON m.mount_id = c.mount_id
         WHERE c.mount_id IN (SELECT value FROM json_each(?))
           AND (? = '' OR d.doc_kind = ?)
           AND (? = '' OR d.folder_path = ? OR substr(d.folder_path, 1, length(?) + 1) = ? || '/')
           AND instr(c.search_text, ?) > 0
         ORDER BY CASE WHEN d.doc_kind = 'note' THEN 0 ELSE 1 END, c.id
         LIMIT ?`
      )
      .all(
        mountJson,
        docKindFilter,
        docKindFilter,
        folderPrefix,
        folderPrefix,
        folderPrefix,
        folderPrefix,
        fallbackTerms[0],
        limit * 2
      ) as Array<{
      chunk_id: string;
      doc_id: string;
      mount_id: string;
      mount_name: string;
      rel_path: string;
      title: string;
      format: KbDocFormat;
      doc_kind: KbDocKind;
      tags_json: string;
      chapter_title: string;
      start_ordinal: number;
      end_ordinal: number;
      text: string;
      search_text: string;
    }>;

    for (const r of rows) {
      const tags = parseJsonStringArray(r.tags_json);
      hits.push({
        hitId: `kb:${r.chunk_id}`,
        docId: r.doc_id,
        mountId: r.mount_id,
        mountName: r.mount_name,
        relPath: r.rel_path,
        title: r.title,
        format: r.format,
        docKind: r.doc_kind,
        ...(r.chapter_title ? { chapterTitle: r.chapter_title } : {}),
        paragraphStart: r.start_ordinal,
        paragraphEnd: r.end_ordinal,
        snippet: buildExcerptSnippet(r.text, fallbackTerms),
        score: r.doc_kind === "note" ? 16 : 4,
        tags
      });
    }
  }

  hits.sort((a, b) => b.score - a.score || a.relPath.localeCompare(b.relPath));

  const perDocCount = new Map<string, number>();
  const deduped: KbSearchHit[] = [];
  for (const hit of hits) {
    const count = perDocCount.get(hit.docId) ?? 0;
    const cap = hit.docKind === "note" ? 1 : 2;
    if (count >= cap) continue;
    perDocCount.set(hit.docId, count + 1);
    deduped.push(hit);
    if (deduped.length >= limit) break;
  }
  return deduped;
}

export function readKbDocById(
  db: DatabaseSync,
  docId: string,
  options: {
    allowedMountIds?: ReadonlySet<string>;
    maxLongPreviewChars?: number;
  } = {}
): KbReadDocResult {
  const maxLongPreviewChars = Math.max(400, options.maxLongPreviewChars ?? 12_000);
  const row = db
    .prepare(
      `SELECT d.doc_id, d.mount_id, m.name AS mount_name, d.rel_path, d.title, d.format, d.doc_kind,
              d.char_count, d.paragraph_count, d.sha256, d.tags_json, d.aliases_json, d.headings_json, d.full_text
       FROM kb_docs d
       JOIN kb_mounts m ON m.mount_id = d.mount_id
       WHERE d.doc_id = ?`
    )
    .get(docId) as
    | {
        doc_id: string;
        mount_id: string;
        mount_name: string;
        rel_path: string;
        title: string;
        format: KbDocFormat;
        doc_kind: KbDocKind;
        char_count: number;
        paragraph_count: number;
        sha256: string;
        tags_json: string;
        aliases_json: string;
        headings_json: string;
        full_text: string;
      }
    | undefined;

  if (!row) {
    throw new SandboxError("NOT_FOUND", `找不到知识库文档: ${docId}`);
  }
  if (options.allowedMountIds && !options.allowedMountIds.has(row.mount_id)) {
    throw new SandboxError("KB_SCOPE_DENIED", `该知识库文档所属挂载库在当前作品未启用: ${docId}`);
  }

  let content = row.full_text;
  let truncated = false;
  let guidance: string | undefined;

  if (row.doc_kind === "note" && content) {
    if (content.length > 26_000) {
      content = content.slice(0, 26_000);
      truncated = true;
      guidance = `内容超过单次上限，已返回前 26,000 字符；如需继续阅读请调用 kb_read_range(docId="${row.doc_id}")。`;
    }
  } else {
    const paras = db
      .prepare("SELECT ordinal, chapter_title, text FROM kb_paragraphs WHERE doc_id = ? ORDER BY ordinal LIMIT 120")
      .all(docId) as Array<{ ordinal: number; chapter_title: string; text: string }>;
    const lines: string[] = [];
    let used = 0;
    let lastChap = "";
    for (const p of paras) {
      if (p.chapter_title && p.chapter_title !== lastChap) {
        const headingLine = `### ${p.chapter_title}`;
        if (used + headingLine.length + 2 <= maxLongPreviewChars) {
          lastChap = p.chapter_title;
          lines.push(headingLine);
          used += headingLine.length + 2;
        }
      }
      const line = `[#${p.ordinal}] ${p.text}`;
      if (used + line.length > maxLongPreviewChars) {
        if (lines.length === 0) {
          const cap = Math.max(40, maxLongPreviewChars - 1);
          lines.push(`${line.slice(0, cap)}…`);
          used += cap + 1;
        }
        truncated = true;
        break;
      }
      lines.push(line);
      used += line.length + 2;
    }
    if (paras.length < row.paragraph_count) {
      truncated = true;
    }
    content = lines.join("\n\n");
    if (truncated) {
      guidance = `该文档为长篇资料（共 ${row.char_count.toLocaleString("zh-CN")} 字 / ${row.paragraph_count} 段），已返回开篇概览。请使用 kb_read_range(docId="${row.doc_id}", startIdx, endIdx) 按段落序号分段精读。`;
    }
  }

  return {
    docId: row.doc_id,
    mountId: row.mount_id,
    mountName: row.mount_name,
    relPath: row.rel_path,
    title: row.title,
    format: row.format,
    docKind: row.doc_kind,
    charCount: row.char_count,
    paragraphCount: row.paragraph_count,
    tags: parseJsonStringArray(row.tags_json),
    aliases: parseJsonStringArray(row.aliases_json),
    headings: parseJsonStringArray(row.headings_json),
    content,
    truncated,
    ...(guidance ? { guidance } : {}),
    ...(row.sha256 ? { docSha256: row.sha256 } : {})
  };
}

export function readKbRangeById(
  db: DatabaseSync,
  args: {
    docId: string;
    startIdx?: number;
    endIdx?: number;
    beforeCount?: number;
    afterCount?: number;
    allowedMountIds?: ReadonlySet<string>;
    maxChars?: number;
  }
): KbReadRangeResult {
  const docRow = db
    .prepare(
      `SELECT d.doc_id, d.mount_id, m.name AS mount_name, d.rel_path, d.title, d.doc_kind, d.paragraph_count, d.sha256
       FROM kb_docs d
       JOIN kb_mounts m ON m.mount_id = d.mount_id
       WHERE d.doc_id = ?`
    )
    .get(args.docId) as
    | {
        doc_id: string;
        mount_id: string;
        mount_name: string;
        rel_path: string;
        title: string;
        doc_kind: KbDocKind;
        paragraph_count: number;
        sha256: string;
      }
    | undefined;

  if (!docRow) {
    throw new SandboxError("NOT_FOUND", `找不到知识库文档: ${args.docId}`);
  }
  if (args.allowedMountIds && !args.allowedMountIds.has(docRow.mount_id)) {
    throw new SandboxError("KB_SCOPE_DENIED", `该知识库文档所属挂载库在当前作品未启用: ${args.docId}`);
  }

  const total = Math.max(1, docRow.paragraph_count);
  const startRaw = Math.max(1, Math.min(total, Math.trunc(args.startIdx ?? 1)));
  const requestedEnd = Math.max(startRaw, Math.trunc(args.endIdx ?? Math.min(total, startRaw + 24)));
  const endRaw = Math.min(total, startRaw + MAX_KB_RANGE_SPAN - 1, requestedEnd);
  const beforeCount = Math.max(0, Math.min(40, Math.trunc(args.beforeCount ?? 5)));
  const afterCount = Math.max(0, Math.min(40, Math.trunc(args.afterCount ?? 10)));

  const winStart = Math.max(1, startRaw - beforeCount);
  const winEnd = Math.min(total, endRaw + afterCount, winStart + MAX_KB_RANGE_WINDOW - 1);
  const maxChars = Math.max(400, Math.min(40_000, Math.trunc(args.maxChars ?? DEFAULT_KB_RANGE_MAX_CHARS)));

  const rows = db
    .prepare(
      `SELECT ordinal, chapter_title, text FROM kb_paragraphs
       WHERE doc_id = ? AND ordinal BETWEEN ? AND ?
       ORDER BY ordinal`
    )
    .all(args.docId, winStart, winEnd) as Array<{
    ordinal: number;
    chapter_title: string;
    text: string;
  }>;

  const paragraphs: KbParagraphItem[] = [];
  let usedChars = 0;
  for (const r of rows) {
    const cost = r.text.length + (r.chapter_title ? r.chapter_title.length : 0);
    if (usedChars + cost > maxChars) {
      if (paragraphs.length === 0) {
        const cap = Math.max(80, maxChars - 1);
        paragraphs.push({
          ordinal: r.ordinal,
          ...(r.chapter_title ? { chapterTitle: r.chapter_title } : {}),
          text: `${r.text.slice(0, cap)}…`
        });
      }
      break;
    }
    usedChars += cost;
    paragraphs.push({
      ordinal: r.ordinal,
      ...(r.chapter_title ? { chapterTitle: r.chapter_title } : {}),
      text: r.text
    });
  }

  const actualStart = paragraphs.length > 0 ? paragraphs[0].ordinal : winStart;
  const actualEnd = paragraphs.length > 0 ? paragraphs[paragraphs.length - 1].ordinal : winEnd;

  return {
    docId: docRow.doc_id,
    mountId: docRow.mount_id,
    mountName: docRow.mount_name,
    relPath: docRow.rel_path,
    title: docRow.title,
    docKind: docRow.doc_kind,
    paragraphs,
    startOrdinal: actualStart,
    endOrdinal: actualEnd,
    totalParagraphs: docRow.paragraph_count,
    hasMoreBefore: actualStart > 1,
    hasMoreAfter: actualEnd < docRow.paragraph_count,
    ...(docRow.sha256 ? { docSha256: docRow.sha256 } : {})
  };
}

import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ParsedKbDocument } from "./kb-file-parsers";
import { makeStableKbDocId } from "./kb-sqlite-schema";

interface KbUpsertStatements {
  checkMount: ReturnType<DatabaseSync["prepare"]>;
  delFts: ReturnType<DatabaseSync["prepare"]>;
  delChunks: ReturnType<DatabaseSync["prepare"]>;
  delParas: ReturnType<DatabaseSync["prepare"]>;
  upsertDoc: ReturnType<DatabaseSync["prepare"]>;
  insPara: ReturnType<DatabaseSync["prepare"]>;
  insChunk: ReturnType<DatabaseSync["prepare"]>;
  insFts: ReturnType<DatabaseSync["prepare"]>;
}

const upsertStmtCache = new WeakMap<DatabaseSync, KbUpsertStatements>();

function getUpsertStatements(db: DatabaseSync): KbUpsertStatements {
  let cached = upsertStmtCache.get(db);
  if (!cached) {
    cached = {
      checkMount: db.prepare("SELECT 1 FROM kb_mounts WHERE mount_id = ?"),
      delFts: db.prepare("DELETE FROM kb_fts WHERE doc_id = ?"),
      delChunks: db.prepare("DELETE FROM kb_chunks WHERE doc_id = ?"),
      delParas: db.prepare("DELETE FROM kb_paragraphs WHERE doc_id = ?"),
      upsertDoc: db.prepare(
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
      ),
      insPara: db.prepare(
        "INSERT INTO kb_paragraphs(doc_id, ordinal, chapter_title, text) VALUES(?, ?, ?, ?)"
      ),
      insChunk: db.prepare(
        `INSERT INTO kb_chunks(chunk_id, doc_id, mount_id, doc_kind, chapter_title, start_ordinal, end_ordinal, text, search_text)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ),
      insFts: db.prepare(
        `INSERT INTO kb_fts(rowid, chunk_id, doc_id, mount_id, doc_kind, title_tokens, body_tokens)
         VALUES(?, ?, ?, ?, ?, ?, ?)`
      )
    };
    upsertStmtCache.set(db, cached);
  }
  return cached;
}

export function upsertParsedKbDocsBatch(
  db: DatabaseSync,
  mountId: string,
  parsedDocs: readonly ParsedKbDocument[]
): string[] {
  if (parsedDocs.length === 0) return [];
  const stmts = getUpsertStatements(db);
  const updatedAt = new Date().toISOString();
  const insertedIds: string[] = [];

  db.exec("BEGIN IMMEDIATE");
  try {
    if (!stmts.checkMount.get(mountId)) {
      db.exec("ROLLBACK");
      return [];
    }

    for (const parsed of parsedDocs) {
      const docId = makeStableKbDocId(mountId, parsed.relPath);
      stmts.delFts.run(docId);
      stmts.delChunks.run(docId);
      stmts.delParas.run(docId);

      stmts.upsertDoc.run(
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

      for (const p of parsed.paragraphs) {
        stmts.insPara.run(docId, p.ordinal, p.chapterTitle, p.text);
      }

      for (const chunk of parsed.chunks) {
        const chunkId = `${docId}_${chunk.startOrdinal}_${chunk.endOrdinal}_${randomUUID().slice(0, 6)}`;
        const res = stmts.insChunk.run(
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
        stmts.insFts.run(
          res.lastInsertRowid,
          chunkId,
          docId,
          mountId,
          parsed.docKind,
          chunk.titleTokens,
          chunk.bodyTokens
        );
      }
      insertedIds.push(docId);
    }

    db.exec("COMMIT");
    return insertedIds;
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore rollback failure if no active txn
    }
    throw err;
  }
}

export function upsertParsedKbDoc(
  db: DatabaseSync,
  mountId: string,
  parsed: ParsedKbDocument
): string | null {
  const ids = upsertParsedKbDocsBatch(db, mountId, [parsed]);
  return ids[0] ?? null;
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

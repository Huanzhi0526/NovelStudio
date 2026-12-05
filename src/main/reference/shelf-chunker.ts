import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ReferenceSearchHit, ReferenceWorkInfo } from "../../shared/types";
import { buildExcerptSnippet, normalizeTextV2, tokenizeForIndex } from "./text-index";
import type { ImportedBookPayload, ImportedParagraph } from "./txt-epub-importer";

export const LOCAL_SHELF_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS works (
  work_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '',
  source_format TEXT NOT NULL,
  chapter_count INTEGER NOT NULL DEFAULT 0,
  paragraph_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS volumes (
  volume_id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL,
  title TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  paragraph_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS paragraphs (
  work_id TEXT NOT NULL,
  volume_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  chapter_title TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL,
  PRIMARY KEY (work_id, volume_id, ordinal)
);
CREATE INDEX IF NOT EXISTS idx_paragraphs_range ON paragraphs(work_id, volume_id, ordinal);

CREATE TABLE IF NOT EXISTS passages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  passage_id TEXT NOT NULL UNIQUE,
  work_id TEXT NOT NULL,
  volume_id TEXT NOT NULL,
  chapter_title TEXT NOT NULL DEFAULT '',
  start_ordinal INTEGER NOT NULL,
  end_ordinal INTEGER NOT NULL,
  text TEXT NOT NULL,
  search_text TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_passages_work ON passages(work_id, volume_id);

CREATE VIRTUAL TABLE IF NOT EXISTS passage_fts USING fts5(
  passage_id UNINDEXED,
  work_id UNINDEXED,
  title_tokens,
  body_tokens,
  tokenize='unicode61 remove_diacritics 0'
);
`;

export interface BuiltPassageChunk {
  chapterTitle: string;
  startOrdinal: number;
  endOrdinal: number;
  text: string;
  searchText: string;
  titleTokens: string;
  bodyTokens: string;
}

export function buildPassageChunks(
  workTitle: string,
  volumeTitle: string,
  paragraphs: readonly ImportedParagraph[],
  targetChars = 460,
  maxChars = 680
): BuiltPassageChunk[] {
  const chunks: BuiltPassageChunk[] = [];
  let windowItems: ImportedParagraph[] = [];
  let windowChars = 0;
  let currentChapter: string | null = null;

  const flush = () => {
    if (windowItems.length === 0) return;
    const text = windowItems.map((p) => p.text).join("\n");
    const chap = currentChapter ?? "";
    const titleStr = `${workTitle} ${volumeTitle} ${chap}`.trim();
    const searchText = normalizeTextV2(`${titleStr} ${text}`);
    chunks.push({
      chapterTitle: chap,
      startOrdinal: windowItems[0].ordinal,
      endOrdinal: windowItems[windowItems.length - 1].ordinal,
      text,
      searchText,
      titleTokens: tokenizeForIndex(titleStr).join(" "),
      bodyTokens: tokenizeForIndex(text).join(" ")
    });
  };

  for (const para of paragraphs) {
    if (currentChapter !== null && para.chapterTitle !== currentChapter && windowItems.length > 0) {
      flush();
      windowItems = [];
      windowChars = 0;
    }
    currentChapter = para.chapterTitle;
    windowItems.push(para);
    windowChars += para.text.length;

    if (windowChars >= targetChars || windowChars >= maxChars) {
      flush();
      const tail = windowItems[windowItems.length - 1];
      if (tail && tail.text.length <= 140 && windowItems.length > 1) {
        windowItems = [tail];
        windowChars = tail.text.length;
      } else {
        windowItems = [];
        windowChars = 0;
      }
    }
  }
  if (windowItems.length > 0) flush();
  return chunks;
}

export function queryLocalShelfPassages(
  db: DatabaseSync,
  expr: string,
  terms: readonly string[],
  workIds: readonly string[],
  limit: number
): ReferenceSearchHit[] {
  const workJson = JSON.stringify(workIds);
  const rows = db
    .prepare(
      `SELECT p.passage_id, p.work_id, w.title AS work_title, p.volume_id, v.title AS volume_title,
              p.chapter_title, p.start_ordinal, p.end_ordinal, p.text, p.search_text,
              bm25(passage_fts, 1.5, 1.0) AS rank
       FROM passage_fts
       JOIN passages p ON p.id = passage_fts.rowid
       JOIN works w ON w.work_id = p.work_id
       JOIN volumes v ON v.volume_id = p.volume_id
       WHERE passage_fts MATCH ?
         AND (json_array_length(?) = 0 OR p.work_id IN (SELECT value FROM json_each(?)))
       ORDER BY rank, p.id
       LIMIT ?`
    )
    .all(expr, workJson, workJson, limit) as Array<{
    passage_id: string;
    work_id: string;
    work_title: string;
    volume_id: string;
    volume_title: string;
    chapter_title: string;
    start_ordinal: number;
    end_ordinal: number;
    text: string;
    search_text: string;
    rank: number;
  }>;

  return rows.map((r) => {
    let matched = 0;
    for (const t of terms) {
      if (r.search_text.includes(t)) matched += 1;
    }
    return {
      hitId: `loc:${r.passage_id}`,
      source: "local",
      workId: r.work_id,
      workTitle: r.work_title,
      volumeId: r.volume_id,
      volumeTitle: r.volume_title,
      chapterTitle: r.chapter_title || r.volume_title,
      startOrdinal: r.start_ordinal,
      endOrdinal: r.end_ordinal,
      snippet: buildExcerptSnippet(r.text, terms),
      score: matched * 2 + Math.min(12, -r.rank),
      category: "passage"
    };
  });
}

export function insertImportedBookIntoDb(
  db: DatabaseSync,
  parsed: ImportedBookPayload
): ReferenceWorkInfo {
  const workId = `ref_${randomUUID().slice(0, 12)}`;
  const createdAt = new Date().toISOString();

  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      `INSERT INTO works(work_id, title, author, source_format, chapter_count, paragraph_count, created_at)
       VALUES(?, ?, ?, ?, ?, ?, ?)`
    ).run(
      workId,
      parsed.title,
      parsed.author,
      parsed.sourceFormat,
      parsed.chapterCount,
      parsed.paragraphCount,
      createdAt
    );

    const insertVol = db.prepare(
      `INSERT INTO volumes(volume_id, work_id, title, sort_order, paragraph_count) VALUES(?, ?, ?, ?, ?)`
    );
    const insertPara = db.prepare(
      `INSERT INTO paragraphs(work_id, volume_id, ordinal, chapter_title, text) VALUES(?, ?, ?, ?, ?)`
    );
    const insertPassage = db.prepare(
      `INSERT INTO passages(passage_id, work_id, volume_id, chapter_title, start_ordinal, end_ordinal, text, search_text)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insertFts = db.prepare(
      `INSERT INTO passage_fts(rowid, passage_id, work_id, title_tokens, body_tokens) VALUES(?, ?, ?, ?, ?)`
    );

    for (const vol of parsed.volumes) {
      const volId = `${workId}_${vol.volumeId}`;
      insertVol.run(volId, workId, vol.title, vol.sortOrder, vol.paragraphs.length);
      for (const p of vol.paragraphs) {
        insertPara.run(workId, volId, p.ordinal, p.chapterTitle, p.text);
      }

      const chunks = buildPassageChunks(parsed.title, vol.title, vol.paragraphs);
      for (const chunk of chunks) {
        const passageId = `${volId}_${chunk.startOrdinal}_${chunk.endOrdinal}_${randomUUID().slice(0, 6)}`;
        const res = insertPassage.run(
          passageId,
          workId,
          volId,
          chunk.chapterTitle,
          chunk.startOrdinal,
          chunk.endOrdinal,
          chunk.text,
          chunk.searchText
        );
        insertFts.run(res.lastInsertRowid, passageId, workId, chunk.titleTokens, chunk.bodyTokens);
      }
    }

    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // Ignore rollback error if transaction already closed
    }
    throw err;
  }

  return {
    workId,
    title: parsed.title,
    author: parsed.author,
    sourceFormat: parsed.sourceFormat,
    chapterCount: parsed.chapterCount,
    paragraphCount: parsed.paragraphCount,
    createdAt,
    source: "local"
  };
}

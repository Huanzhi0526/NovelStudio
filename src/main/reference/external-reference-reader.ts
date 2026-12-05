import { existsSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type {
  ReferenceParagraphItem,
  ReferenceReadRangeResult,
  ReferenceSearchHit,
  ReferenceWorkInfo
} from "../../shared/types";
import { buildExcerptSnippet, buildFtsMatchExpression } from "./text-index";

export interface ExternalSearchOptions {
  workIds?: string[];
  categories?: string[];
  limit?: number;
}

export interface ExternalReadRangeOptions {
  workId?: string;
  volumeId: string;
  revisionId?: string;
  startOrdinal: number;
  endOrdinal: number;
  beforeCount: number;
  afterCount: number;
}

const REQUIRED_TABLES = ["works", "volumes", "revisions", "blocks"] as const;

/**
 * Read-only adapter for an external kb-v2 `reference-v2.sqlite` database.
 * Validates schema gracefully and never mutates the external file.
 */
export class ExternalReferenceReader {
  readonly dbPath: string;
  private db: DatabaseSync | null = null;
  private tableSet = new Set<string>();

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (!existsSync(dbPath) || !statSync(dbPath).isFile()) {
      throw new Error(`外部参考库文件不存在: ${dbPath}`);
    }
    this.db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      this.db.exec("PRAGMA busy_timeout = 3000;");
      const tables = this.db
        .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')")
        .all() as Array<{ name: string }>;
      this.tableSet = new Set(tables.map((t) => t.name));
      for (const req of REQUIRED_TABLES) {
        if (!this.tableSet.has(req)) {
          throw new Error(`外部数据库缺少必要表 "${req}"，不是兼容的 reference-v2.sqlite`);
        }
      }
    } catch (err) {
      this.close();
      throw err;
    }
  }

  close(): void {
    try {
      this.db?.close();
    } catch {
      // ignore close error
    }
    this.db = null;
  }

  private getDb(): DatabaseSync {
    if (!this.db) {
      throw new Error("外部参考库连接已关闭");
    }
    return this.db;
  }

  listWorks(): ReferenceWorkInfo[] {
    const db = this.getDb();
    const rows = db
      .prepare(
        `SELECT w.work_id, w.title,
          COALESCE((SELECT count(*) FROM volumes v WHERE v.work_id = w.work_id), 0) AS vol_count,
          COALESCE((SELECT sum(r.count) FROM revisions r JOIN volumes v USING(volume_id) WHERE v.work_id = w.work_id), 0) AS para_count
         FROM works w
         WHERE w.deleted IS NULL
         ORDER BY w.title, w.work_id`
      )
      .all() as Array<{ work_id: string; title: string; vol_count: number; para_count: number }>;

    const structCountByWork = new Map<string, number>();
    if (this.tableSet.has("structures")) {
      const countRows = db
        .prepare(
          `SELECT v.work_id, count(*) AS c
           FROM structures s
           JOIN volumes v USING(volume_id)
           WHERE s.type NOT IN ('volume', 'frontmatter')
           GROUP BY v.work_id`
        )
        .all() as Array<{ work_id: string; c: number }>;
      for (const cr of countRows) {
        structCountByWork.set(cr.work_id, cr.c);
      }
    }

    return rows.map((r) => {
      const chapCount = structCountByWork.get(r.work_id) ?? 0;
      return {
        workId: r.work_id,
        title: r.title,
        author: "外部参考库",
        sourceFormat: "sqlite",
        chapterCount: chapCount || r.vol_count,
        paragraphCount: r.para_count,
        createdAt: "",
        source: "external"
      };
    });
  }

  search(terms: readonly string[], options: ExternalSearchOptions = {}): ReferenceSearchHit[] {
    const expr = buildFtsMatchExpression(terms);
    if (!expr) return [];
    const db = this.getDb();
    const limit = Math.min(40, Math.max(1, options.limit ?? 16));
    const workFilterIds = (options.workIds ?? []).filter(Boolean);
    const workJson = JSON.stringify(workFilterIds);
    const categoryFilter =
      options.categories && options.categories.length > 0
        ? new Set(options.categories.map((c) => c.toLowerCase()))
        : null;
    const allowCategory = (cat: string): boolean => !categoryFilter || categoryFilter.has(cat);
    const hits: ReferenceSearchHit[] = [];

    if (allowCategory("passage") && this.tableSet.has("passage_chunks") && this.tableSet.has("passage_fts")) {
      const rows = db
        .prepare(
          `SELECT p.id, p.work_id, w.title AS work_title, p.volume_id, v.title AS volume_title,
                  p.chapter_title, p.start_ordinal, p.end_ordinal, p.text, p.search_text,
                  bm25(passage_fts) AS rank
           FROM passage_fts
           JOIN passage_chunks p ON p.id = passage_fts.rowid
           JOIN works w ON w.work_id = p.work_id
           JOIN volumes v ON v.volume_id = p.volume_id
           WHERE passage_fts MATCH ?
             AND w.deleted IS NULL
             AND (json_array_length(?) = 0 OR p.work_id IN (SELECT value FROM json_each(?)))
           ORDER BY rank, p.id
           LIMIT ?`
        )
        .all(expr, workJson, workJson, limit) as Array<{
        id: number;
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

      for (const r of rows) {
        let matched = 0;
        for (const t of terms) {
          if (r.search_text.includes(t)) matched += 1;
        }
        hits.push({
          hitId: `ext:passage:${r.id}`,
          source: "external",
          workId: r.work_id,
          workTitle: r.work_title,
          volumeId: r.volume_id,
          volumeTitle: r.volume_title,
          chapterTitle: r.chapter_title || r.volume_title,
          startOrdinal: r.start_ordinal,
          endOrdinal: r.end_ordinal,
          snippet: buildExcerptSnippet(r.text, terms),
          score: matched * 2 + Math.min(12, -r.rank),
          category: "passage",
          cardId: `passage:${r.id}`
        });
      }
    }

    if (allowCategory("scene") && this.tableSet.has("scenes") && this.tableSet.has("scene_fts")) {
      const rows = db
        .prepare(
          `SELECT s.id, s.scene_id, s.work_id, w.title AS work_title, s.volume_id, v.title AS volume_title,
                  s.chapter_title, s.title, s.objective_summary, s.evidence_start, s.evidence_end, s.search_text,
                  bm25(scene_fts) AS rank
           FROM scene_fts
           JOIN scenes s ON s.id = scene_fts.rowid
           JOIN works w ON w.work_id = s.work_id
           JOIN volumes v ON v.volume_id = s.volume_id
           WHERE scene_fts MATCH ?
             AND w.deleted IS NULL
             AND (json_array_length(?) = 0 OR s.work_id IN (SELECT value FROM json_each(?)))
           ORDER BY rank, s.id
           LIMIT ?`
        )
        .all(expr, workJson, workJson, Math.ceil(limit / 2)) as Array<{
        id: number;
        scene_id: string;
        work_id: string;
        work_title: string;
        volume_id: string;
        volume_title: string;
        chapter_title: string;
        title: string;
        objective_summary: string;
        evidence_start: number;
        evidence_end: number;
        search_text: string;
        rank: number;
      }>;

      for (const r of rows) {
        let matched = 0;
        for (const t of terms) {
          if (r.search_text.includes(t)) matched += 1;
        }
        hits.push({
          hitId: `ext:scene:${r.id}`,
          source: "external",
          workId: r.work_id,
          workTitle: r.work_title,
          volumeId: r.volume_id,
          volumeTitle: r.volume_title,
          chapterTitle: r.chapter_title ? `${r.chapter_title} · ${r.title}` : r.title,
          startOrdinal: r.evidence_start,
          endOrdinal: r.evidence_end,
          snippet: buildExcerptSnippet(r.objective_summary, terms),
          score: matched * 2.2 + Math.min(12, -r.rank),
          category: "scene",
          cardId: `scene:${r.scene_id}`
        });
      }
    }

    if (
      (allowCategory("character") || allowCategory("setting") || allowCategory("facet")) &&
      this.tableSet.has("dossier_facets") &&
      this.tableSet.has("facet_fts")
    ) {
      const rows = db
        .prepare(
          `SELECT f.id, f.facet_id, f.work_id, w.title AS work_title, f.entity_type,
                  f.title, f.content, f.evidence_json, f.search_text,
                  bm25(facet_fts) AS rank
           FROM facet_fts
           JOIN dossier_facets f ON f.id = facet_fts.rowid
           JOIN works w ON w.work_id = f.work_id
           WHERE facet_fts MATCH ?
             AND w.deleted IS NULL
             AND (json_array_length(?) = 0 OR f.work_id IN (SELECT value FROM json_each(?)))
           ORDER BY rank, f.id
           LIMIT ?`
        )
        .all(expr, workJson, workJson, Math.ceil(limit / 2)) as Array<{
        id: number;
        facet_id: string;
        work_id: string;
        work_title: string;
        entity_type: string;
        title: string;
        content: string;
        evidence_json: string;
        search_text: string;
        rank: number;
      }>;

      for (const r of rows) {
        let ev: { volume_id?: string; start?: number; end?: number } = {};
        try {
          const parsed = JSON.parse(r.evidence_json) as Array<{
            volume_id?: string;
            start?: number;
            end?: number;
          }>;
          if (Array.isArray(parsed) && parsed[0]) ev = parsed[0];
        } catch {
          // ignore malformed evidence json
        }
        let matched = 0;
        for (const t of terms) {
          if (r.search_text.includes(t)) matched += 1;
        }
        const facetCategory = r.entity_type === "character" ? "character" : "setting";
        if (!allowCategory(facetCategory) && !allowCategory("facet")) continue;
        hits.push({
          hitId: `ext:facet:${r.id}`,
          source: "external",
          workId: r.work_id,
          workTitle: r.work_title,
          volumeId: ev.volume_id ?? "",
          volumeTitle: r.entity_type === "character" ? "人物档案" : "世界设定",
          chapterTitle: r.title,
          startOrdinal: ev.start ?? 1,
          endOrdinal: ev.end ?? ev.start ?? 1,
          snippet: buildExcerptSnippet(r.content, terms),
          score: matched * 2.2 + Math.min(12, -r.rank),
          category: facetCategory,
          cardId: `facet:${r.facet_id}`
        });
      }
    }

    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, limit);
  }

  getCard(args: { workId?: string; cardId: string }): Record<string, unknown> | null {
    const db = this.getDb();
    const { cardId, workId } = args;
    if (cardId.startsWith("passage:") && this.tableSet.has("passage_chunks")) {
      const id = Number(cardId.slice(8));
      if (!Number.isInteger(id)) return null;
      const row = db
        .prepare(
          `SELECT p.*, w.title AS work_title, v.title AS volume_title
           FROM passage_chunks p JOIN works w USING(work_id) JOIN volumes v USING(volume_id)
           WHERE p.id = ? ${workId ? "AND p.work_id = ?" : ""}`
        )
        .get(...(workId ? [id, workId] : [id])) as Record<string, unknown> | undefined;
      return row ?? null;
    }
    if (cardId.startsWith("scene:") && this.tableSet.has("scenes")) {
      const sceneId = cardId.slice(6);
      const row = db
        .prepare(
          `SELECT s.*, w.title AS work_title, v.title AS volume_title
           FROM scenes s JOIN works w USING(work_id) JOIN volumes v USING(volume_id)
           WHERE s.scene_id = ? ${workId ? "AND s.work_id = ?" : ""}`
        )
        .get(...(workId ? [sceneId, workId] : [sceneId])) as Record<string, unknown> | undefined;
      return row ?? null;
    }
    if (cardId.startsWith("facet:") && this.tableSet.has("dossier_facets")) {
      const facetId = cardId.slice(6);
      const row = db
        .prepare(
          `SELECT f.*, w.title AS work_title
           FROM dossier_facets f JOIN works w USING(work_id)
           WHERE f.facet_id = ? ${workId ? "AND f.work_id = ?" : ""}`
        )
        .get(...(workId ? [facetId, workId] : [facetId])) as Record<string, unknown> | undefined;
      return row ?? null;
    }
    return null;
  }

  readRange(opts: ExternalReadRangeOptions): ReferenceReadRangeResult {
    const db = this.getDb();
    const revRow = opts.revisionId
      ? (db
          .prepare(
            `SELECT r.volume_id, r.revision_id, r.count, v.work_id, v.title AS volume_title, w.title AS work_title
             FROM revisions r JOIN volumes v USING(volume_id) JOIN works w USING(work_id)
             WHERE r.volume_id = ? AND r.revision_id = ?`
          )
          .get(opts.volumeId, opts.revisionId) as
          | {
              volume_id: string;
              revision_id: string;
              count: number;
              work_id: string;
              volume_title: string;
              work_title: string;
            }
          | undefined)
      : (db
          .prepare(
            `SELECT r.volume_id, r.revision_id, r.count, v.work_id, v.title AS volume_title, w.title AS work_title
             FROM revisions r JOIN volumes v USING(volume_id) JOIN works w USING(work_id)
             WHERE r.volume_id = ? ${opts.workId ? "AND v.work_id = ?" : ""}
             ORDER BY r.imported DESC LIMIT 1`
          )
          .get(...(opts.workId ? [opts.volumeId, opts.workId] : [opts.volumeId])) as
          | {
              volume_id: string;
              revision_id: string;
              count: number;
              work_id: string;
              volume_title: string;
              work_title: string;
            }
          | undefined);

    if (!revRow) {
      throw new Error(`外部参考库中找不到分卷 ${opts.volumeId}`);
    }

    const winStart = Math.max(1, opts.startOrdinal - opts.beforeCount);
    const winEnd = Math.min(revRow.count, opts.endOrdinal + opts.afterCount);

    const blocks = db
      .prepare(
        `SELECT ordinal, text FROM blocks
         WHERE volume_id = ? AND revision_id = ? AND ordinal BETWEEN ? AND ? AND kind = 'text'
         ORDER BY ordinal`
      )
      .all(revRow.volume_id, revRow.revision_id, winStart, winEnd) as Array<{
      ordinal: number;
      text: string;
    }>;

    const structs = this.tableSet.has("structures")
      ? (db
          .prepare(
            `SELECT title, start, end FROM structures
             WHERE volume_id = ? AND revision_id = ?
               AND type NOT IN ('volume', 'frontmatter')
               AND start <= ? AND end >= ?
             ORDER BY end - start`
          )
          .all(revRow.volume_id, revRow.revision_id, winEnd, winStart) as Array<{
          title: string | null;
          start: number;
          end: number;
        }>)
      : [];

    const paragraphs: ReferenceParagraphItem[] = blocks.map((b) => {
      const chap = structs.find((s) => s.title && b.ordinal >= s.start && b.ordinal <= s.end);
      return {
        ordinal: b.ordinal,
        ...(chap?.title ? { chapterTitle: chap.title } : {}),
        text: b.text
      };
    });

    return {
      workId: revRow.work_id,
      workTitle: revRow.work_title,
      volumeId: revRow.volume_id,
      volumeTitle: revRow.volume_title,
      paragraphs,
      startOrdinal: winStart,
      endOrdinal: winEnd,
      totalParagraphs: revRow.count,
      hasMoreBefore: winStart > 1,
      hasMoreAfter: winEnd < revRow.count,
      source: "external"
    };
  }
}

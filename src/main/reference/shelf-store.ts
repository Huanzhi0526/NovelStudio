import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  ReferenceParagraphItem,
  ReferenceReadRangeResult,
  ReferenceSearchHit,
  ReferenceSearchResult,
  ReferenceShelfOverview,
  ReferenceSourceKind,
  ReferenceWorkInfo
} from "../../shared/types";
import type { ReferenceProvider } from "../agent/mcp-tools";
import { ExternalReferenceReader } from "./external-reference-reader";
import {
  insertImportedBookIntoDb,
  LOCAL_SHELF_SCHEMA_SQL,
  queryLocalShelfPassages
} from "./shelf-chunker";
import {
  buildFtsMatchExpression,
  extractSearchTermsV2,
  parseOrdinalInput
} from "./text-index";
import { parseReferenceFile } from "./txt-epub-importer";

export interface ShelfStoreOptions {
  dbPath: string;
  initialExternalDbPath?: string | null;
  onExternalDbPathChanged?: (nextPath: string | null) => void;
}

export interface ReadRangeRequest {
  workId?: string;
  volumeId: string;
  revisionId?: string;
  source?: ReferenceSourceKind;
  startOrdinal?: number;
  endOrdinal?: number;
  start?: string;
  end?: string;
  beforeCount?: number;
  afterCount?: number;
}

export class ReferenceShelfStore implements ReferenceProvider {
  readonly dbPath: string;
  private db: DatabaseSync;
  private externalDbPath: string | null = null;
  private externalReader: ExternalReferenceReader | null = null;
  private externalDbError: string | undefined;
  private readonly jobCache = new Map<string, ReferenceSearchResult>();
  private readonly onExternalDbPathChanged?: (nextPath: string | null) => void;

  constructor(options: ShelfStoreOptions) {
    this.dbPath = options.dbPath;
    this.onExternalDbPathChanged = options.onExternalDbPathChanged;
    if (this.dbPath !== ":memory:") {
      mkdirSync(dirname(this.dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec("PRAGMA busy_timeout = 5000;");
    if (this.dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    }
    this.db.exec(LOCAL_SHELF_SCHEMA_SQL);

    if (options.initialExternalDbPath) {
      try {
        this.attachExternalDb(options.initialExternalDbPath, false);
      } catch (err) {
        this.externalDbPath = options.initialExternalDbPath;
        this.externalDbError = err instanceof Error ? err.message : String(err);
      }
    }
  }

  close(): void {
    this.externalReader?.close();
    this.externalReader = null;
    try {
      this.db.close();
    } catch {
      // ignore close error
    }
  }

  getExternalDbPath(): string | null {
    return this.externalDbPath;
  }

  private attachExternalDb(dbPath: string | null, persist = true): void {
    this.externalReader?.close();
    this.externalReader = null;
    this.externalDbError = undefined;

    const clean = dbPath?.trim() || null;
    if (!clean) {
      this.externalDbPath = null;
      if (persist) this.onExternalDbPathChanged?.(null);
      return;
    }

    try {
      this.externalReader = new ExternalReferenceReader(clean);
      this.externalDbPath = clean;
      if (persist) this.onExternalDbPathChanged?.(clean);
    } catch (err) {
      this.externalDbPath = clean;
      this.externalDbError = err instanceof Error ? err.message : String(err);
      if (persist) this.onExternalDbPathChanged?.(clean);
      throw err;
    }
  }

  setExternalDbPath(dbPath: string | null): ReferenceShelfOverview {
    this.attachExternalDb(dbPath, true);
    return this.listOverview();
  }

  listOverview(): ReferenceShelfOverview {
    const localRows = this.db
      .prepare(
        `SELECT work_id, title, author, source_format, chapter_count, paragraph_count, created_at
         FROM works ORDER BY created_at DESC, title`
      )
      .all() as Array<{
      work_id: string;
      title: string;
      author: string;
      source_format: "txt" | "epub" | "md";
      chapter_count: number;
      paragraph_count: number;
      created_at: string;
    }>;

    const localWorks: ReferenceWorkInfo[] = localRows.map((r) => ({
      workId: r.work_id,
      title: r.title,
      author: r.author,
      sourceFormat: r.source_format,
      chapterCount: r.chapter_count,
      paragraphCount: r.paragraph_count,
      createdAt: r.created_at,
      source: "local"
    }));

    let externalWorks: ReferenceWorkInfo[] = [];
    let externalError = this.externalDbError;
    if (this.externalReader) {
      try {
        externalWorks = this.externalReader.listWorks();
      } catch (err) {
        externalError = err instanceof Error ? err.message : String(err);
      }
    }

    return {
      works: [...localWorks, ...externalWorks],
      externalDbPath: this.externalDbPath,
      externalWorksCount: externalWorks.length,
      ...(externalError ? { externalDbError: externalError } : {})
    };
  }

  async importFile(filePath: string): Promise<ReferenceWorkInfo> {
    const parsed = await parseReferenceFile(filePath);
    return insertImportedBookIntoDb(this.db, parsed);
  }

  deleteWork(workId: string): boolean {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("DELETE FROM passage_fts WHERE work_id = ?").run(workId);
      this.db.prepare("DELETE FROM passages WHERE work_id = ?").run(workId);
      this.db.prepare("DELETE FROM paragraphs WHERE work_id = ?").run(workId);
      this.db.prepare("DELETE FROM volumes WHERE work_id = ?").run(workId);
      const changed = this.db.prepare("DELETE FROM works WHERE work_id = ?").run(workId).changes;
      this.db.exec("COMMIT");
      return changed > 0;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // Ignore rollback error if transaction already closed
      }
      throw err;
    }
  }

  search(args: {
    query: string;
    mode?: string;
    workIds?: string[];
    categories?: string[];
    limit?: number;
  }): ReferenceSearchResult {
    const query = String(args.query ?? "").trim();
    const jobId = `job_${randomUUID().slice(0, 10)}`;
    const terms = extractSearchTermsV2(query);
    const expr = buildFtsMatchExpression(terms);
    const limit = Math.min(40, Math.max(1, args.limit ?? 20));

    const localWorkCount = (
      this.db.prepare("SELECT count(*) AS c FROM works").get() as { c: number }
    ).c;
    const extCount = this.externalReader ? this.safeExternalCount() : 0;

    if (localWorkCount + extCount === 0) {
      const empty: ReferenceSearchResult = {
        available: false,
        jobId,
        query,
        hits: [],
        totalCount: 0,
        message: "当前参考书架为空，请先在「设置中心 → 参考书架」导入 .txt / .epub 参考书或挂载外部只读参考库。"
      };
      this.cacheJob(empty);
      return empty;
    }

    if (!expr) {
      const noTerms: ReferenceSearchResult = {
        available: true,
        jobId,
        query,
        hits: [],
        totalCount: 0,
        message: "检索词过短或仅包含停用词，请输入至少 2 个有效汉字或关键词。"
      };
      this.cacheJob(noTerms);
      return noTerms;
    }

    const workIds = (args.workIds ?? []).filter(Boolean);
    const hits: ReferenceSearchHit[] = queryLocalShelfPassages(
      this.db,
      expr,
      terms,
      workIds,
      limit
    );

    if (this.externalReader) {
      try {
        hits.push(
          ...this.externalReader.search(terms, {
            workIds,
            categories: args.categories,
            limit
          })
        );
      } catch (err) {
        this.externalDbError = err instanceof Error ? err.message : String(err);
      }
    }

    hits.sort((a, b) => b.score - a.score);
    const trimmed = hits.slice(0, limit);
    const result: ReferenceSearchResult = {
      available: true,
      jobId,
      query,
      hits: trimmed,
      totalCount: trimmed.length,
      message:
        trimmed.length > 0
          ? `共命中 ${trimmed.length} 条参考片段（已启用繁简归一化与分词匹配）。`
          : `未在参考书架中找到与“${query}”匹配的内容。`
    };
    this.cacheJob(result);
    return result;
  }

  getResult(args: { jobId: string }): ReferenceSearchResult {
    return (
      this.jobCache.get(args.jobId) ?? {
        available: true,
        jobId: args.jobId,
        query: "",
        hits: [],
        totalCount: 0,
        message: "检索任务已过期或不存在，请重新发起检索。"
      }
    );
  }

  getCard(args: { workId?: string; cardId: string }): Record<string, unknown> {
    if (this.externalReader) {
      const extCard = this.externalReader.getCard(args);
      if (extCard) return extCard;
    }
    const row = this.db
      .prepare(
        `SELECT p.*, w.title AS work_title, v.title AS volume_title
         FROM passages p JOIN works w USING(work_id) JOIN volumes v USING(volume_id)
         WHERE p.passage_id = ? ${args.workId ? "AND p.work_id = ?" : ""}`
      )
      .get(...(args.workId ? [args.cardId, args.workId] : [args.cardId])) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      throw new Error(`找不到参考条目: ${args.cardId}`);
    }
    return row;
  }

  readRange(args: ReadRangeRequest): ReferenceReadRangeResult {
    const startOrd = args.startOrdinal ?? parseOrdinalInput(args.start) ?? 1;
    const endOrd = Math.max(startOrd, args.endOrdinal ?? parseOrdinalInput(args.end) ?? startOrd);
    const beforeCount = Math.max(0, Math.min(80, args.beforeCount ?? 8));
    const afterCount = Math.max(0, Math.min(80, args.afterCount ?? 12));

    const volMeta =
      args.source !== "external"
        ? (this.db
            .prepare(
              `SELECT v.volume_id, v.work_id, v.title AS volume_title, v.paragraph_count, w.title AS work_title
               FROM volumes v JOIN works w USING(work_id)
               WHERE v.volume_id = ? ${args.workId ? "AND v.work_id = ?" : ""}`
            )
            .get(...(args.workId ? [args.volumeId, args.workId] : [args.volumeId])) as
            | {
                volume_id: string;
                work_id: string;
                volume_title: string;
                paragraph_count: number;
                work_title: string;
              }
            | undefined)
        : undefined;

    if (!volMeta) {
      if (this.externalReader && args.source !== "local") {
        return this.externalReader.readRange({
          workId: args.workId,
          volumeId: args.volumeId,
          revisionId: args.revisionId,
          startOrdinal: startOrd,
          endOrdinal: endOrd,
          beforeCount,
          afterCount
        });
      }
      throw new Error(`找不到分卷或参考位置: ${args.volumeId}`);
    }

    const total = Math.max(1, volMeta.paragraph_count);
    const winStart = Math.max(1, startOrd - beforeCount);
    const winEnd = Math.min(total, endOrd + afterCount);

    const rows = this.db
      .prepare(
        `SELECT ordinal, chapter_title, text FROM paragraphs
         WHERE work_id = ? AND volume_id = ? AND ordinal BETWEEN ? AND ?
         ORDER BY ordinal`
      )
      .all(volMeta.work_id, volMeta.volume_id, winStart, winEnd) as Array<{
      ordinal: number;
      chapter_title: string;
      text: string;
    }>;

    const paragraphs: ReferenceParagraphItem[] = rows.map((r) => ({
      ordinal: r.ordinal,
      ...(r.chapter_title ? { chapterTitle: r.chapter_title } : {}),
      text: r.text
    }));

    return {
      workId: volMeta.work_id,
      workTitle: volMeta.work_title,
      volumeId: volMeta.volume_id,
      volumeTitle: volMeta.volume_title,
      paragraphs,
      startOrdinal: winStart,
      endOrdinal: winEnd,
      totalParagraphs: volMeta.paragraph_count,
      hasMoreBefore: winStart > 1,
      hasMoreAfter: winEnd < volMeta.paragraph_count,
      source: "local"
    };
  }

  private safeExternalCount(): number {
    if (!this.externalReader) return 0;
    try {
      return this.externalReader.listWorks().length;
    } catch {
      return 0;
    }
  }

  private cacheJob(res: ReferenceSearchResult): void {
    this.jobCache.set(res.jobId, res);
    if (this.jobCache.size > 50) {
      const oldestKey = this.jobCache.keys().next().value;
      if (oldestKey) this.jobCache.delete(oldestKey);
    }
  }
}

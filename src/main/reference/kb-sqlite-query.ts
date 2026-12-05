import type { DatabaseSync } from "node:sqlite";
import type {
  KbDocFormat,
  KbDocKind,
  KbDocSummary,
  KbMountStatus,
  KbSearchHit,
  KbSearchResult,
  KbTreeResult
} from "../../shared/types";
import { readKbDocById, readKbRangeById } from "./kb-sqlite-read";
import { normalizeKbFolderPrefix, parseJsonStringArray } from "./kb-sqlite-schema";
import {
  buildExcerptSnippet,
  buildFtsMatchExpression,
  extractSearchTermsV2,
  normalizeTextV2
} from "./text-index";

export { readKbDocById, readKbRangeById };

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

  const folderMap = new Map<
    string,
    { mountId: string; mountName: string; folderPath: string; docCount: number }
  >();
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

export function executeKbMountSearch(
  db: DatabaseSync,
  mounts: readonly KbMountStatus[],
  query: string,
  options: {
    mountId?: string;
    folderPrefix?: string;
    docKind?: KbDocKind;
    limit?: number;
  } = {}
): KbSearchResult {
  const cleanQuery = String(query ?? "").trim();
  const activeMounts = mounts.filter((m) => m.effectiveEnabled);
  // Never allow explicit mountId to bypass per-book effectiveEnabled scope
  const targetMounts = options.mountId
    ? activeMounts.filter((m) => m.id === options.mountId)
    : activeMounts;

  if (activeMounts.length === 0) {
    return {
      available: false,
      query: cleanQuery,
      hits: [],
      totalCount: 0,
      activeMountCount: 0,
      message: "当前未启用任何本地知识库文件夹，请在「设置中心 → 参考书架与知识库」挂载文件夹。"
    };
  }
  if (!cleanQuery) {
    return {
      available: true,
      query: "",
      hits: [],
      totalCount: 0,
      activeMountCount: activeMounts.length,
      message: "请输入检索关键词。"
    };
  }
  if (targetMounts.length === 0) {
    return {
      available: true,
      query: cleanQuery,
      hits: [],
      totalCount: 0,
      activeMountCount: activeMounts.length,
      message: "指定的知识库挂载在当前作品未启用或不存在。"
    };
  }

  const hits = queryKbFtsSearch(db, cleanQuery, targetMounts.map((m) => m.id), {
    folderPrefix: options.folderPrefix,
    docKind: options.docKind,
    limit: options.limit
  });

  return {
    available: true,
    query: cleanQuery,
    hits,
    totalCount: hits.length,
    activeMountCount: activeMounts.length,
    message:
      hits.length > 0
        ? `共在 ${activeMounts.length} 个知识库中命中 ${hits.length} 条结果（技巧/卡片优先排序）。`
        : `在当前启用的知识库中未检索到与“${cleanQuery}”直接匹配的内容。`
  };
}

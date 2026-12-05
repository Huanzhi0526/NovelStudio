import type { DatabaseSync } from "node:sqlite";
import type {
  KbDocFormat,
  KbDocKind,
  KbParagraphItem,
  KbReadDocResult,
  KbReadRangeResult
} from "../../shared/types";
import { SandboxError } from "../book/book-sandbox-fs";
import {
  DEFAULT_KB_RANGE_MAX_CHARS,
  MAX_KB_RANGE_SPAN,
  MAX_KB_RANGE_WINDOW,
  parseJsonStringArray
} from "./kb-sqlite-schema";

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
              d.char_count, d.paragraph_count, d.sha256, d.tags_json, d.aliases_json, d.headings_json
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
      }
    | undefined;

  if (!row) {
    throw new SandboxError("NOT_FOUND", `找不到知识库文档: ${docId}`);
  }
  if (options.allowedMountIds && !options.allowedMountIds.has(row.mount_id)) {
    throw new SandboxError("KB_SCOPE_DENIED", `该知识库文档所属挂载库在当前作品未启用: ${docId}`);
  }

  let content = "";
  let truncated = false;
  let guidance: string | undefined;

  if (row.doc_kind === "note") {
    const fullRow = db
      .prepare("SELECT full_text FROM kb_docs WHERE doc_id = ?")
      .get(docId) as { full_text: string } | undefined;
    content = fullRow?.full_text ?? "";
  }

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

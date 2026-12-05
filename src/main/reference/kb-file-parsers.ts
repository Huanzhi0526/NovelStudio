import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { parseJsonCanvas } from "../../shared/canvas-graph-types";
import {
  cleanMarkdownForPureCopy,
  parseFrontmatterAliases,
  parseSimpleFrontmatter
} from "../../shared/markdown-clean";
import type { KbDocFormat, KbDocKind } from "../../shared/types";
import { parseDocxBuffer } from "./kb-docx-parser";
import type { ScannedKbFileMeta } from "./kb-folder-scanner";
import { buildPassageChunks, type BuiltPassageChunk } from "./shelf-chunker";
import {
  decodeBufferSmart,
  importEpubBuffer,
  splitPlainTextToVolumes,
  type ImportedParagraph
} from "./txt-epub-importer";

export const KB_NOTE_MAX_CHARS = 24_000;
export const MAX_CANVAS_EDGES = 1000;
export const MAX_CANVAS_OUTPUT_CHARS = 180_000;

export interface ParsedKbDocument {
  relPath: string;
  folderPath: string;
  title: string;
  format: KbDocFormat;
  docKind: KbDocKind;
  charCount: number;
  paragraphCount: number;
  tags: string[];
  aliases: string[];
  headings: string[];
  fullText: string;
  paragraphs: ImportedParagraph[];
  chunks: BuiltPassageChunk[];
  sha256: string;
  mtimeMs: number;
  size: number;
}

export function computeBufferSha256(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

function normalizeStringList(val: string | string[] | undefined): string[] {
  if (!val) return [];
  const list = Array.isArray(val) ? val : val.split(/[,，]/);
  return Array.from(
    new Set(
      list
        .map((s) => s.trim().replace(/^#/, ""))
        .filter((s) => s.length > 0 && s.length <= 64)
    )
  );
}

function extractMarkdownHeadings(body: string): string[] {
  const headings: string[] = [];
  for (const line of body.replace(/\r\n?/g, "\n").split("\n")) {
    const m = /^#{1,6}\s+(.+)$/.exec(line.trim());
    if (m) {
      const text = m[1].replace(/\s+#+\s*$/, "").trim();
      if (text) headings.push(text);
    }
  }
  return headings;
}

function markdownToParagraphs(body: string, fallbackTitle: string): ImportedParagraph[] {
  const paragraphs: ImportedParagraph[] = [];
  let currentChapter = fallbackTitle;
  const blocks = body.replace(/\r\n?/g, "\n").split(/\n{2,}/);

  for (const block of blocks) {
    const lines = block
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;

    for (const line of lines) {
      const h = /^#{1,6}\s+(.+)$/.exec(line);
      if (h) {
        currentChapter = h[1].trim();
        paragraphs.push({
          ordinal: paragraphs.length + 1,
          chapterTitle: currentChapter,
          text: currentChapter
        });
      } else {
        const clean = cleanMarkdownForPureCopy(line) || line;
        if (!clean) continue;
        paragraphs.push({
          ordinal: paragraphs.length + 1,
          chapterTitle: currentChapter,
          text: clean
        });
      }
    }
  }
  return paragraphs;
}

function flattenAndRenumberVolumeParagraphs(
  volumes: ReadonlyArray<{ title: string; paragraphs: readonly ImportedParagraph[] }>
): ImportedParagraph[] {
  const out: ImportedParagraph[] = [];
  for (const vol of volumes) {
    for (const p of vol.paragraphs) {
      out.push({
        ordinal: out.length + 1,
        chapterTitle: p.chapterTitle || vol.title,
        text: p.text
      });
    }
  }
  return out;
}

function parseCanvasToTextAndParagraphs(
  raw: string,
  fallbackTitle: string
): { title: string; headings: string[]; fullText: string; paragraphs: ImportedParagraph[] } {
  const parsed = parseJsonCanvas(raw);
  if (!parsed.ok) {
    throw new Error(`Canvas 解析失败: ${parsed.error}`);
  }
  const { nodes, edges } = parsed.doc;
  const nodeLabelMap = new Map<string, string>();
  const headings: string[] = [];
  const sections: string[] = [];
  const paragraphs: ImportedParagraph[] = [];
  let outputChars = 0;

  const pushSection = (text: string): boolean => {
    if (!text || outputChars >= MAX_CANVAS_OUTPUT_CHARS) return false;
    const remaining = MAX_CANVAS_OUTPUT_CHARS - outputChars;
    const clipped = text.length > remaining ? `${text.slice(0, Math.max(0, remaining - 1))}…` : text;
    sections.push(clipped);
    outputChars += clipped.length + 2;
    return true;
  };

  for (const node of nodes) {
    if (outputChars >= MAX_CANVAS_OUTPUT_CHARS) break;
    if (node.type === "group") {
      const label = (node.label?.trim() || `分组 ${node.id.slice(0, 6)}`).slice(0, 60);
      nodeLabelMap.set(node.id, label);
      headings.push(label);
      const text = `[分组] ${label}`;
      if (pushSection(`## ${label}`)) {
        paragraphs.push({ ordinal: paragraphs.length + 1, chapterTitle: label, text });
      }
    } else if (node.type === "text") {
      const text = node.text.trim();
      if (!text) continue;
      const firstLine = (text.split(/\r?\n/)[0]?.replace(/^#{1,6}\s+/, "").trim() || node.id).slice(0, 48);
      nodeLabelMap.set(node.id, firstLine);
      if (!pushSection(text)) break;
      let nodeParaChars = 0;
      for (const paraLine of text.replace(/\r\n?/g, "\n").split(/\n+/)) {
        const clean = paraLine.trim();
        if (!clean) continue;
        if (nodeParaChars + clean.length > MAX_CANVAS_OUTPUT_CHARS) break;
        nodeParaChars += clean.length;
        paragraphs.push({
          ordinal: paragraphs.length + 1,
          chapterTitle: firstLine,
          text: clean
        });
      }
    } else if (node.type === "file") {
      const label = basename(node.file).slice(0, 60);
      nodeLabelMap.set(node.id, label);
      const line = `[引用文件] ${node.file.slice(0, 260)}${(node.subpath ?? "").slice(0, 80)}`;
      if (pushSection(line)) {
        paragraphs.push({ ordinal: paragraphs.length + 1, chapterTitle: fallbackTitle, text: line });
      }
    } else if (node.type === "link") {
      const safeUrl = node.url.slice(0, 260);
      nodeLabelMap.set(node.id, safeUrl.slice(0, 60));
      const line = `[链接] ${safeUrl}`;
      if (pushSection(line)) {
        paragraphs.push({ ordinal: paragraphs.length + 1, chapterTitle: fallbackTitle, text: line });
      }
    }
  }

  const edgeLines: string[] = [];
  for (const edge of edges.slice(0, MAX_CANVAS_EDGES)) {
    if (outputChars >= MAX_CANVAS_OUTPUT_CHARS) break;
    const fromLabel = (nodeLabelMap.get(edge.fromNode) ?? edge.fromNode).slice(0, 60);
    const toLabel = (nodeLabelMap.get(edge.toNode) ?? edge.toNode).slice(0, 60);
    const relLabel = edge.label?.trim().slice(0, 120);
    const line = relLabel ? `${fromLabel} --[${relLabel}]--> ${toLabel}` : `${fromLabel} --> ${toLabel}`;
    if (outputChars + line.length + 1 > MAX_CANVAS_OUTPUT_CHARS) break;
    edgeLines.push(line);
    outputChars += line.length + 1;
    paragraphs.push({ ordinal: paragraphs.length + 1, chapterTitle: "连线关系", text: line });
  }
  if (edgeLines.length > 0) {
    headings.push("连线关系");
    sections.push(`## 连线关系\n${edgeLines.join("\n")}`);
  }

  return {
    title: fallbackTitle,
    headings,
    fullText: sections.join("\n\n").trim().slice(0, MAX_CANVAS_OUTPUT_CHARS),
    paragraphs
  };
}

export async function parseKbFile(
  meta: ScannedKbFileMeta,
  fileBuffer?: Buffer
): Promise<ParsedKbDocument | null> {
  const buf = fileBuffer ?? readFileSync(meta.fullPath);
  const sha256 = computeBufferSha256(buf);
  const baseName = basename(meta.relPath, meta.ext).trim() || "未命名资料";
  const pathMetaLabel = meta.relPath.split("/").join(" ");

  if (meta.format === "epub") {
    const epub = await importEpubBuffer(buf, baseName);
    const paragraphs = flattenAndRenumberVolumeParagraphs(epub.volumes);
    if (paragraphs.length === 0) return null;
    const charCount = paragraphs.reduce((acc, p) => acc + p.text.length, 0);
    const headings = Array.from(new Set(paragraphs.map((p) => p.chapterTitle).filter(Boolean))).slice(0, 80);
    const chunks = buildPassageChunks(
      `${epub.title} ${pathMetaLabel}`.trim(),
      "正文",
      paragraphs
    );
    return {
      relPath: meta.relPath,
      folderPath: meta.folderPath,
      title: epub.title || baseName,
      format: "epub",
      docKind: "long_work",
      charCount,
      paragraphCount: paragraphs.length,
      tags: [],
      aliases: [],
      headings,
      fullText: "",
      paragraphs,
      chunks,
      sha256,
      mtimeMs: meta.mtimeMs,
      size: meta.size
    };
  }

  if (meta.format === "canvas") {
    const raw = decodeBufferSmart(buf);
    const canvas = parseCanvasToTextAndParagraphs(raw, baseName);
    if (!canvas.fullText) return null;
    const chunks = buildPassageChunks(
      `${canvas.title} ${pathMetaLabel}`.trim(),
      canvas.headings.join(" "),
      canvas.paragraphs,
      700,
      1000
    );
    return {
      relPath: meta.relPath,
      folderPath: meta.folderPath,
      title: canvas.title,
      format: "canvas",
      docKind: "note",
      charCount: canvas.fullText.length,
      paragraphCount: canvas.paragraphs.length,
      tags: [],
      aliases: [],
      headings: canvas.headings.slice(0, 60),
      fullText: canvas.fullText,
      paragraphs: canvas.paragraphs,
      chunks,
      sha256,
      mtimeMs: meta.mtimeMs,
      size: meta.size
    };
  }

  if (meta.format === "docx") {
    const docx = await parseDocxBuffer(buf, baseName);
    if (!docx.fullText) return null;
    const isNote = docx.fullText.length <= KB_NOTE_MAX_CHARS;
    const docKind: KbDocKind = isNote ? "note" : "long_work";
    const paragraphs: ImportedParagraph[] = docx.paragraphs.map((p) => ({
      ordinal: p.ordinal,
      chapterTitle: p.chapterTitle,
      text: p.text
    }));
    const headings = docx.headings.map((h) => h.text).slice(0, 80);
    const chunks = buildPassageChunks(
      `${docx.title} ${pathMetaLabel} ${headings.slice(0, 12).join(" ")}`.trim(),
      "正文",
      paragraphs,
      isNote ? 700 : 460,
      isNote ? 1000 : 680
    );
    return {
      relPath: meta.relPath,
      folderPath: meta.folderPath,
      title: docx.title || baseName,
      format: "docx",
      docKind,
      charCount: docx.fullText.length,
      paragraphCount: paragraphs.length,
      tags: [],
      aliases: [],
      headings,
      fullText: isNote ? docx.fullText : "",
      paragraphs,
      chunks,
      sha256,
      mtimeMs: meta.mtimeMs,
      size: meta.size
    };
  }

  if (meta.format === "md") {
    const raw = decodeBufferSmart(buf);
    const { frontmatter, body } = parseSimpleFrontmatter(raw);
    const cleanBody = body.trim();
    if (!cleanBody) return null;
    const tags = normalizeStringList(frontmatter.tags ?? frontmatter.tag);
    const aliases = Array.from(
      new Set([
        ...parseFrontmatterAliases(raw),
        ...normalizeStringList(frontmatter.aliases ?? frontmatter.alias)
      ])
    );
    const headings = extractMarkdownHeadings(cleanBody).slice(0, 80);
    const fmTitle = typeof frontmatter.title === "string" ? frontmatter.title.trim() : "";
    const title = fmTitle || headings[0] || baseName;
    const isNote = cleanBody.length <= KB_NOTE_MAX_CHARS;
    const docKind: KbDocKind = isNote ? "note" : "long_work";
    const paragraphs = markdownToParagraphs(cleanBody, title);
    if (paragraphs.length === 0) return null;
    const metaTokens = `${title} ${pathMetaLabel} ${tags.join(" ")} ${aliases.join(" ")} ${headings.slice(0, 12).join(" ")}`;
    const chunks = buildPassageChunks(
      metaTokens.trim(),
      "",
      paragraphs,
      isNote ? 700 : 460,
      isNote ? 1000 : 680
    );
    return {
      relPath: meta.relPath,
      folderPath: meta.folderPath,
      title,
      format: "md",
      docKind,
      charCount: cleanBody.length,
      paragraphCount: paragraphs.length,
      tags,
      aliases,
      headings,
      fullText: isNote ? cleanBody : "",
      paragraphs,
      chunks,
      sha256,
      mtimeMs: meta.mtimeMs,
      size: meta.size
    };
  }

  // .txt — renumber multi-volume paragraphs to contiguous document-wide ordinals before chunking
  const rawTxt = decodeBufferSmart(buf).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
  if (!rawTxt) return null;
  const isNote = rawTxt.length <= KB_NOTE_MAX_CHARS;
  const docKind: KbDocKind = isNote ? "note" : "long_work";
  const volumes = splitPlainTextToVolumes(rawTxt, baseName);
  const paragraphs = flattenAndRenumberVolumeParagraphs(volumes);
  if (paragraphs.length === 0) return null;
  const headings = Array.from(
    new Set(paragraphs.map((p) => p.chapterTitle).filter((c) => c && c !== baseName))
  ).slice(0, 80);
  const chunks = buildPassageChunks(
    `${baseName} ${pathMetaLabel}`.trim(),
    "",
    paragraphs,
    isNote ? 700 : 460,
    isNote ? 1000 : 680
  );
  return {
    relPath: meta.relPath,
    folderPath: meta.folderPath,
    title: baseName,
    format: "txt",
    docKind,
    charCount: rawTxt.length,
    paragraphCount: paragraphs.length,
    tags: [],
    aliases: [],
    headings,
    fullText: isNote ? rawTxt : "",
    paragraphs,
    chunks,
    sha256,
    mtimeMs: meta.mtimeMs,
    size: meta.size
  };
}

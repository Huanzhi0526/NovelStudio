import { createRequire } from "node:module";
import type JSZip from "jszip";
import { lstatSync, readFileSync } from "node:fs";
import { basename, extname, posix as pathPosix } from "node:path";
import { cleanMarkdownForPureCopy, parseSimpleFrontmatter } from "../../shared/markdown-clean";
import { assertZipEntryCountWithinLimit, readZipEntryWithBudget } from "../book/zip-budget";

let cachedChardet: typeof import("chardet") | null = null;
function getChardet(): typeof import("chardet") {
  if (!cachedChardet) {
    const req = createRequire(import.meta.url);
    cachedChardet = req("chardet") as typeof import("chardet");
  }
  return cachedChardet;
}

export { assertZipEntryCountWithinLimit, readZipEntryWithBudget };

export const MAX_REFERENCE_FILE_BYTES = 64 * 1024 * 1024;
export const MAX_EPUB_ZIP_ENTRIES = 2000;
export const MAX_EPUB_ENTRY_BYTES = 10 * 1024 * 1024;
export const MAX_EPUB_TOTAL_BYTES = 120 * 1024 * 1024;

export interface ImportedParagraph {
  ordinal: number;
  chapterTitle: string;
  text: string;
}

export interface ImportedVolume {
  volumeId: string;
  title: string;
  sortOrder: number;
  chapterCount: number;
  paragraphs: ImportedParagraph[];
}

export interface ImportedBookPayload {
  title: string;
  author: string;
  sourceFormat: "txt" | "epub" | "md";
  chapterCount: number;
  paragraphCount: number;
  volumes: ImportedVolume[];
}

const VOLUME_HEADING_RE = /^第[零一二三四五六七八九十百千万0-9]+[卷部](?:[\s：:—\-\u3000].*)?$/u;
const CHAPTER_HEADING_RE =
  /^(?:第[零一二三四五六七八九十百千万0-9]+[章节回]|(?:序章|楔子|尾声|后记|番外[零一二三四五六七八九十0-9]*))(?:[\s：:—\-\u3000].*)?$/u;

export function decodeBufferSmart(buf: Buffer): string {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(buf.subarray(3));
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(buf.subarray(2));
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    // Swap bytes to decode UTF-16BE safely without relying on optional runtime label
    const swapped = Buffer.allocUnsafe(buf.length - 2);
    for (let i = 2; i + 1 < buf.length; i += 2) {
      swapped[i - 2] = buf[i + 1];
      swapped[i - 1] = buf[i];
    }
    return new TextDecoder("utf-16le").decode(swapped);
  }

  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    // Fall back to chardet + GB18030/Big5 decoding for legacy Chinese TXT novels
  }

  const sample = buf.subarray(0, Math.min(buf.length, 64 * 1024));
  const detected = String(getChardet().detect(sample) ?? "").toLowerCase();

  if (detected.includes("big5")) {
    try {
      return new TextDecoder("big5", { fatal: false }).decode(buf);
    } catch {
      // Fallback to gb18030 if big5 decoder is unavailable
    }
  }
  return new TextDecoder("gb18030", { fatal: false }).decode(buf);
}

export function splitPlainTextToVolumes(rawText: string, bookTitle: string): ImportedVolume[] {
  const lines = rawText.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
  const volumes: ImportedVolume[] = [];

  let currentVol: ImportedVolume = {
    volumeId: "vol_001",
    title: "正文",
    sortOrder: 1,
    chapterCount: 0,
    paragraphs: []
  };
  let currentChapter = "";
  let seenExplicitChapter = false;

  const flushCurrentVolumeIfNotEmpty = () => {
    if (currentVol.paragraphs.length > 0) {
      if (currentVol.chapterCount === 0) currentVol.chapterCount = 1;
      volumes.push(currentVol);
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.length <= 60 && VOLUME_HEADING_RE.test(line)) {
      flushCurrentVolumeIfNotEmpty();
      const idx = volumes.length + 1;
      currentVol = {
        volumeId: `vol_${String(idx).padStart(3, "0")}`,
        title: line,
        sortOrder: idx,
        chapterCount: 0,
        paragraphs: []
      };
      currentChapter = "";
      continue;
    }

    if (line.length <= 80 && CHAPTER_HEADING_RE.test(line)) {
      currentChapter = line;
      currentVol.chapterCount += 1;
      seenExplicitChapter = true;
      currentVol.paragraphs.push({
        ordinal: currentVol.paragraphs.length + 1,
        chapterTitle: currentChapter,
        text: line
      });
      continue;
    }

    currentVol.paragraphs.push({
      ordinal: currentVol.paragraphs.length + 1,
      chapterTitle: currentChapter || (seenExplicitChapter ? currentVol.title : bookTitle),
      text: line
    });
  }

  flushCurrentVolumeIfNotEmpty();
  if (volumes.length === 0) {
    return [
      {
        volumeId: "vol_001",
        title: "正文",
        sortOrder: 1,
        chapterCount: 0,
        paragraphs: []
      }
    ];
  }
  return volumes;
}

function safeCodePoint(code: number): string {
  if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff) return "";
  if (code >= 0xd800 && code <= 0xdfff) return "";
  return String.fromCodePoint(code);
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, dec: string) => safeCodePoint(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => safeCodePoint(Number.parseInt(hex, 16)));
}

function extractXmlAttr(tag: string, attrName: string): string | null {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i");
  const m = re.exec(tag);
  return m ? decodeHtmlEntities((m[1] ?? m[2] ?? "").trim()) : null;
}

function extractXmlTagText(xml: string, tagPattern: string): string {
  const re = new RegExp(`<${tagPattern}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagPattern}>`, "i");
  const m = re.exec(xml);
  if (!m) return "";
  return decodeHtmlEntities(m[1].replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function htmlToParagraphs(html: string): { heading: string; lines: string[] } {
  const bodyMatch = /<body(?:\s[^>]*)?>([\s\S]*?)<\/body>/i.exec(html);
  const bodyHtml = bodyMatch ? bodyMatch[1] : html;
  const headingMatch = /<h[1-3](?:\s[^>]*)?>([\s\S]*?)<\/h[1-3]>/i.exec(bodyHtml);
  const titleFallback = extractXmlTagText(html, "title");
  const heading = headingMatch
    ? decodeHtmlEntities(headingMatch[1].replace(/<[^>]+>/g, " "))
        .replace(/\s+/g, " ")
        .trim()
    : titleFallback;

  const cleaned = bodyHtml
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<(?:\/p|\/div|\/h[1-6]|\/li|\/blockquote|\/tr|br\s*\/?)>/gi, "\n")
    .replace(/<[^>]+>/g, "");

  const lines = decodeHtmlEntities(cleaned)
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  return { heading, lines };
}

export async function importEpubBuffer(buf: Buffer, fallbackTitle: string): Promise<ImportedBookPayload> {
  assertZipEntryCountWithinLimit(buf, MAX_EPUB_ZIP_ENTRIES, "EPUB");
  const { default: JSZipCtor } = await import("jszip");
  const zip = await JSZipCtor.loadAsync(buf);
  const totalArchiveEntries = Object.keys(zip.files).length;
  if (totalArchiveEntries > MAX_EPUB_ZIP_ENTRIES) {
    throw new Error(`EPUB 内部条目数超过上限（>${MAX_EPUB_ZIP_ENTRIES}）`);
  }
  const allEntries = Object.values(zip.files).filter((f) => !f.dir);

  let totalUncompressedBytes = 0;
  const readZipTextWithBudget = async (entry: JSZip.JSZipObject): Promise<string> => {
    const entryBuf = await readZipEntryWithBudget(entry, {
      maxEntryBytes: MAX_EPUB_ENTRY_BYTES,
      remainingTotalBytes: MAX_EPUB_TOTAL_BYTES - totalUncompressedBytes,
      label: "EPUB"
    });
    totalUncompressedBytes += entryBuf.length;
    return entryBuf.toString("utf8");
  };

  const findEntryCaseInsensitive = (targetPath: string) => {
    const direct = zip.file(targetPath);
    if (direct) return direct;
    const lower = targetPath.toLowerCase();
    return allEntries.find((f) => f.name.toLowerCase() === lower) ?? null;
  };

  let opfPath = "";
  const containerFile = findEntryCaseInsensitive("META-INF/container.xml");
  if (containerFile) {
    const containerXml = await readZipTextWithBudget(containerFile);
    const rootfileTag = /<rootfile\b[^>]*>/i.exec(containerXml)?.[0];
    if (rootfileTag) {
      opfPath = extractXmlAttr(rootfileTag, "full-path") ?? "";
    }
  }
  if (!opfPath) {
    const anyOpf = allEntries.find((f) => f.name.toLowerCase().endsWith(".opf"));
    opfPath = anyOpf?.name ?? "";
  }
  if (!opfPath) {
    throw new Error("EPUB 缺少 OPF 清单文件，无法解析书籍结构");
  }

  const opfEntry = findEntryCaseInsensitive(opfPath);
  if (!opfEntry) {
    throw new Error(`找不到 OPF 文件: ${opfPath}`);
  }
  const opfXml = await readZipTextWithBudget(opfEntry);
  const opfDir = pathPosix.dirname(opfPath);

  const title = extractXmlTagText(opfXml, "dc:title") || fallbackTitle;
  const author = extractXmlTagText(opfXml, "dc:creator") || "";

  const manifestMap = new Map<string, { href: string; mediaType: string }>();
  for (const m of opfXml.matchAll(/<item\b[^>]*>/gi)) {
    const tag = m[0];
    const id = extractXmlAttr(tag, "id");
    const href = extractXmlAttr(tag, "href");
    const mediaType = extractXmlAttr(tag, "media-type") ?? "";
    if (id && href) {
      const cleanHref = href.split(/[?#]/)[0] ?? href;
      let decodedHref = cleanHref;
      try {
        decodedHref = decodeURIComponent(cleanHref);
      } catch {
        // Keep raw href when an EPUB contains unescaped '%' characters
      }
      manifestMap.set(id, { href: decodedHref, mediaType });
    }
  }

  const spineIds: string[] = [];
  for (const m of opfXml.matchAll(/<itemref\b[^>]*>/gi)) {
    const idref = extractXmlAttr(m[0], "idref");
    if (idref) spineIds.push(idref);
  }

  const paragraphs: ImportedParagraph[] = [];
  let chapterCount = 0;

  for (const idref of spineIds) {
    const item = manifestMap.get(idref);
    if (!item) continue;
    const isHtml =
      item.mediaType.includes("html") ||
      /\.(?:xhtml|html|htm)$/i.test(item.href);
    if (!isHtml) continue;

    const resolvedHref =
      opfDir && opfDir !== "."
        ? pathPosix.normalize(pathPosix.join(opfDir, item.href))
        : pathPosix.normalize(item.href);
    const entry = findEntryCaseInsensitive(resolvedHref);
    if (!entry) continue;

    const html = await readZipTextWithBudget(entry);
    const { heading, lines } = htmlToParagraphs(html);
    if (lines.length === 0) continue;

    chapterCount += 1;
    const chapterTitle = heading || `第 ${chapterCount} 节`;
    for (const line of lines) {
      paragraphs.push({
        ordinal: paragraphs.length + 1,
        chapterTitle,
        text: line
      });
    }
  }

  if (paragraphs.length === 0) {
    throw new Error("EPUB 中未提取到有效正文段落");
  }

  return {
    title,
    author,
    sourceFormat: "epub",
    chapterCount: Math.max(1, chapterCount),
    paragraphCount: paragraphs.length,
    volumes: [
      {
        volumeId: "vol_001",
        title: "正文",
        sortOrder: 1,
        chapterCount: Math.max(1, chapterCount),
        paragraphs
      }
    ]
  };
}

function importMarkdownBuffer(buf: Buffer, fallbackTitle: string): ImportedBookPayload {
  const raw = decodeBufferSmart(buf);
  const { frontmatter, body } = parseSimpleFrontmatter(raw);
  const fmTitle = typeof frontmatter.title === "string" ? frontmatter.title.trim() : "";
  const fmAuthor = typeof frontmatter.author === "string" ? frontmatter.author.trim() : "";
  const lines = body.replace(/\r\n?/g, "\n").split("\n");

  let title = fmTitle || fallbackTitle;
  let currentChapter = "";
  let chapterCount = 0;
  const paragraphs: ImportedParagraph[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const h1 = /^#\s+(.+)$/.exec(trimmed);
    if (h1 && !fmTitle && paragraphs.length === 0 && chapterCount === 0) {
      title = h1[1].trim();
      continue;
    }
    const heading = /^#{1,3}\s+(.+)$/.exec(trimmed);
    if (heading) {
      currentChapter = heading[1].trim();
      chapterCount += 1;
      paragraphs.push({
        ordinal: paragraphs.length + 1,
        chapterTitle: currentChapter,
        text: currentChapter
      });
      continue;
    }
    const cleanLine = cleanMarkdownForPureCopy(trimmed);
    if (!cleanLine) continue;
    paragraphs.push({
      ordinal: paragraphs.length + 1,
      chapterTitle: currentChapter || title,
      text: cleanLine
    });
  }

  return {
    title,
    author: fmAuthor,
    sourceFormat: "md",
    chapterCount: Math.max(1, chapterCount || (paragraphs.length > 0 ? 1 : 0)),
    paragraphCount: paragraphs.length,
    volumes: [
      {
        volumeId: "vol_001",
        title: "正文",
        sortOrder: 1,
        chapterCount: Math.max(1, chapterCount || (paragraphs.length > 0 ? 1 : 0)),
        paragraphs
      }
    ]
  };
}

export async function parseReferenceFile(filePath: string): Promise<ImportedBookPayload> {
  const lst = lstatSync(filePath);
  if (lst.isSymbolicLink()) {
    throw new Error("禁止导入符号链接参考书文件");
  }
  if (!lst.isFile()) {
    throw new Error("仅支持导入常规参考书文件");
  }
  if (lst.size > MAX_REFERENCE_FILE_BYTES) {
    throw new Error("参考书文件大小超过 64MB 安全上限");
  }
  const ext = extname(filePath).toLowerCase();
  const baseName = basename(filePath, ext).trim() || "未命名参考书";
  const buf = readFileSync(filePath);

  if (ext === ".epub") {
    return importEpubBuffer(buf, baseName);
  }
  if (ext === ".md" || ext === ".markdown") {
    return importMarkdownBuffer(buf, baseName);
  }
  if (ext === ".txt") {
    const text = decodeBufferSmart(buf);
    const volumes = splitPlainTextToVolumes(text, baseName);
    const chapterCount = volumes.reduce((acc, v) => acc + v.chapterCount, 0);
    const paragraphCount = volumes.reduce((acc, v) => acc + v.paragraphs.length, 0);
    if (paragraphCount === 0) {
      throw new Error("TXT 文件内容为空，未提取到正文段落");
    }
    return {
      title: baseName,
      author: "",
      sourceFormat: "txt",
      chapterCount,
      paragraphCount,
      volumes
    };
  }
  throw new Error(`不支持的参考书格式: ${ext || "(无扩展名)"}，仅支持 .txt / .epub / .md`);
}

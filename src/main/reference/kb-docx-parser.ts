import type JSZip from "jszip";
import { assertZipEntryCountWithinLimit, readZipEntryWithBudget } from "./txt-epub-importer";

export const MAX_DOCX_FILE_BYTES = 64 * 1024 * 1024;
export const MAX_DOCX_ZIP_ENTRIES = 2000;
export const MAX_DOCX_ENTRY_BYTES = 20 * 1024 * 1024;
export const MAX_DOCX_TOTAL_BYTES = 80 * 1024 * 1024;

export interface DocxHeadingItem {
  level: number;
  text: string;
  paragraphIndex: number;
}

export interface DocxParagraphItem {
  ordinal: number;
  headingLevel?: number;
  chapterTitle: string;
  text: string;
}

export interface ParsedDocxResult {
  title: string;
  headings: DocxHeadingItem[];
  paragraphs: DocxParagraphItem[];
  fullText: string;
}

const NAMED_XML_ENTITIES: Record<string, string> = {
  lt: "<",
  gt: ">",
  amp: "&",
  quot: '"',
  apos: "'",
  nbsp: " "
};

function safeCodePoint(code: number): string {
  if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff) return "";
  if (code >= 0xd800 && code <= 0xdfff) return "";
  return String.fromCodePoint(code);
}

export function decodeXmlEntities(text: string): string {
  return text.replace(
    /&(lt|gt|amp|quot|apos|nbsp|#(\d+)|#x([0-9a-fA-F]+));/g,
    (_match, name: string, dec?: string, hex?: string) => {
      if (dec) return safeCodePoint(Number(dec));
      if (hex) return safeCodePoint(Number.parseInt(hex, 16));
      return NAMED_XML_ENTITIES[name.toLowerCase()] ?? "";
    }
  );
}

function assertNoXmlDtd(xml: string): void {
  const head = xml.slice(0, 8192);
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(head)) {
    throw new Error("DOCX XML 包含受禁用的 DTD/实体声明，已拒绝解析");
  }
}

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Detects the XML namespace prefix bound to WordprocessingML (`w:` by default,
 * empty string when bound as the default `xmlns="..."`, or any custom prefix like `ns0:`).
 */
function detectWordNsPrefix(xml: string): string {
  const rootTagMatch = /<[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?\b[^>]*>/.exec(
    xml.replace(/<\?[\s\S]*?\?>/g, "").replace(/<!--[\s\S]*?-->/g, "")
  );
  if (!rootTagMatch) return "w:";
  const rootTag = rootTagMatch[0];
  const nsRe =
    /\bxmlns(?::([A-Za-z_][\w.-]*))?\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  let m: RegExpExecArray | null;
  while ((m = nsRe.exec(rootTag)) !== null) {
    const uri = (m[2] ?? m[3] ?? "").trim().toLowerCase();
    if (
      uri === "http://schemas.openxmlformats.org/wordprocessingml/2006/main" ||
      uri === "http://purl.oclc.org/ooxml/wordprocessingml/main"
    ) {
      return m[1] ? `${m[1]}:` : "";
    }
  }
  return "w:";
}

function extractXmlAttrValue(tag: string, localAttrName: string, nsPrefix: string): string | null {
  const names = nsPrefix
    ? [`${nsPrefix}${localAttrName}`, localAttrName]
    : [localAttrName];
  for (const attrName of names) {
    const escaped = escapeRegExp(attrName);
    const re = new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i");
    const match = re.exec(tag);
    if (match) {
      return decodeXmlEntities((match[1] ?? match[2] ?? "").trim());
    }
  }
  return null;
}

function inferHeadingLevelFromStyleName(styleVal: string): number | undefined {
  const clean = styleVal.trim();
  if (!clean) return undefined;
  const en = /^(?:heading|title|h)\s*([1-6])$/i.exec(clean);
  if (en) return Number(en[1]);
  const zh = /^(?:标题|大纲)\s*([1-6])$/u.exec(clean);
  if (zh) return Number(zh[1]);
  if (/^title$/i.test(clean)) return 1;
  return undefined;
}

function makeBlockTagRegex(nsPrefix: string, localName: string): RegExp {
  const tag = escapeRegExp(`${nsPrefix}${localName}`);
  // Match explicit open/close blocks only (never treat self-closing `<w:p/>` as an open tag)
  return new RegExp(`<${tag}(\\s[^>]*[^/]|\\s*)>([\\s\\S]*?)<\\/${tag}>`, "gi");
}

function makeAnyTagRegex(nsPrefix: string, localName: string): RegExp {
  const tag = escapeRegExp(`${nsPrefix}${localName}`);
  return new RegExp(`<${tag}\\b[^>]*>`, "i");
}

function parseDocxStylesMap(stylesXml: string): Map<string, number> {
  assertNoXmlDtd(stylesXml);
  const nsPrefix = detectWordNsPrefix(stylesXml);
  const map = new Map<string, number>();
  const styleBlockRe = makeBlockTagRegex(nsPrefix, "style");
  const nameTagRe = makeAnyTagRegex(nsPrefix, "name");
  const outlineTagRe = makeAnyTagRegex(nsPrefix, "outlineLvl");
  let m: RegExpExecArray | null;
  while ((m = styleBlockRe.exec(stylesXml)) !== null) {
    const attrs = m[1];
    const body = m[2];
    const styleId = extractXmlAttrValue(attrs, "styleId", nsPrefix);
    if (!styleId) continue;

    let level = inferHeadingLevelFromStyleName(styleId);
    if (!level) {
      const nameTag = nameTagRe.exec(body)?.[0];
      const nameVal = nameTag ? extractXmlAttrValue(nameTag, "val", nsPrefix) : null;
      if (nameVal) level = inferHeadingLevelFromStyleName(nameVal);
    }
    if (!level) {
      const outlineTag = outlineTagRe.exec(body)?.[0];
      const outlineVal = outlineTag ? extractXmlAttrValue(outlineTag, "val", nsPrefix) : null;
      if (outlineVal !== null && /^[0-5]$/.test(outlineVal)) {
        level = Number(outlineVal) + 1;
      }
    }
    if (level) {
      map.set(styleId, level);
    }
  }
  return map;
}

function detectParagraphHeadingLevel(
  pXml: string,
  nsPrefix: string,
  stylesMap: ReadonlyMap<string, number>
): number | undefined {
  const pPrMatch = makeBlockTagRegex(nsPrefix, "pPr").exec(pXml);
  if (!pPrMatch) return undefined;
  const pPr = pPrMatch[2];

  const outlineTag = makeAnyTagRegex(nsPrefix, "outlineLvl").exec(pPr)?.[0];
  if (outlineTag) {
    const val = extractXmlAttrValue(outlineTag, "val", nsPrefix);
    if (val !== null && /^[0-5]$/.test(val)) {
      return Number(val) + 1;
    }
  }

  const pStyleTag = makeAnyTagRegex(nsPrefix, "pStyle").exec(pPr)?.[0];
  if (pStyleTag) {
    const styleId = extractXmlAttrValue(pStyleTag, "val", nsPrefix);
    if (styleId) {
      return stylesMap.get(styleId) ?? inferHeadingLevelFromStyleName(styleId);
    }
  }

  return undefined;
}

function extractParagraphText(pXml: string, nsPrefix: string): string {
  // Strip paragraph properties, deleted revisions, and field instruction text before collecting text runs
  const sanitized = pXml
    .replace(makeBlockTagRegex(nsPrefix, "pPr"), "")
    .replace(makeBlockTagRegex(nsPrefix, "del"), "")
    .replace(makeBlockTagRegex(nsPrefix, "instrText"), "");

  const pfx = escapeRegExp(nsPrefix);
  const tokenRe = new RegExp(
    `<${pfx}t(?:\\s[^>]*[^/]|\\s*)>([\\s\\S]*?)<\\/${pfx}t>|<${pfx}(tab|br|cr)\\b[^>]*\\/?>`,
    "gi"
  );
  const parts: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(sanitized)) !== null) {
    if (typeof m[1] === "string") {
      parts.push(decodeXmlEntities(m[1]));
    } else if (m[2]) {
      const kind = m[2].toLowerCase();
      parts.push(kind === "tab" ? "\t" : "\n");
    }
  }

  return parts
    .join("")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .join("\n")
    .trim();
}

export async function parseDocxBuffer(
  buf: Buffer,
  fallbackTitle = "未命名文档"
): Promise<ParsedDocxResult> {
  if (buf.byteLength > MAX_DOCX_FILE_BYTES) {
    throw new Error("DOCX 文件大小超过 64MB 安全上限");
  }
  assertZipEntryCountWithinLimit(buf, MAX_DOCX_ZIP_ENTRIES, "DOCX");

  const { default: JSZipCtor } = await import("jszip");
  const zip = await JSZipCtor.loadAsync(buf);
  const allNames = Object.keys(zip.files);
  if (allNames.length > MAX_DOCX_ZIP_ENTRIES) {
    throw new Error(`DOCX 内部条目数超过上限（>${MAX_DOCX_ZIP_ENTRIES}）`);
  }

  const entries = Object.values(zip.files).filter((f) => !f.dir);
  const findEntry = (target: string): JSZip.JSZipObject | null => {
    const direct = zip.file(target);
    if (direct) return direct;
    const lower = target.toLowerCase();
    return entries.find((e) => e.name.toLowerCase() === lower) ?? null;
  };

  let totalUncompressedBytes = 0;
  const readEntryText = async (entry: JSZip.JSZipObject): Promise<string> => {
    const entryBuf = await readZipEntryWithBudget(entry, {
      maxEntryBytes: MAX_DOCX_ENTRY_BYTES,
      remainingTotalBytes: MAX_DOCX_TOTAL_BYTES - totalUncompressedBytes,
      label: "DOCX"
    });
    totalUncompressedBytes += entryBuf.length;
    return entryBuf.toString("utf8");
  };

  const docEntry = findEntry("word/document.xml");
  if (!docEntry) {
    throw new Error("DOCX 缺少 word/document.xml 正文内容");
  }
  const documentXml = await readEntryText(docEntry);
  assertNoXmlDtd(documentXml);
  const docNsPrefix = detectWordNsPrefix(documentXml);

  let stylesMap = new Map<string, number>();
  const stylesEntry = findEntry("word/styles.xml");
  if (stylesEntry) {
    try {
      const stylesXml = await readEntryText(stylesEntry);
      stylesMap = parseDocxStylesMap(stylesXml);
    } catch {
      // Ignore optional styles.xml parsing issues if document.xml itself is valid
    }
  }

  const headings: DocxHeadingItem[] = [];
  const paragraphs: DocxParagraphItem[] = [];
  const fullLines: string[] = [];

  let currentChapter = fallbackTitle;
  let inferredTitle = "";

  const pRe = makeBlockTagRegex(docNsPrefix, "p");
  let match: RegExpExecArray | null;
  while ((match = pRe.exec(documentXml)) !== null) {
    const pXml = match[2];
    const text = extractParagraphText(pXml, docNsPrefix);
    if (!text) continue;

    const headingLevel = detectParagraphHeadingLevel(pXml, docNsPrefix, stylesMap);
    if (headingLevel) {
      const cleanHeading = text.replace(/\s+/g, " ").trim();
      if (!inferredTitle && headingLevel === 1) {
        inferredTitle = cleanHeading;
      }
      currentChapter = cleanHeading;
      const ordinal = paragraphs.length + 1;
      headings.push({
        level: headingLevel,
        text: cleanHeading,
        paragraphIndex: ordinal
      });
      paragraphs.push({
        ordinal,
        headingLevel,
        chapterTitle: currentChapter,
        text: cleanHeading
      });
      fullLines.push(`${"#".repeat(Math.min(6, Math.max(1, headingLevel)))} ${cleanHeading}`);
    } else {
      const ordinal = paragraphs.length + 1;
      paragraphs.push({
        ordinal,
        chapterTitle: currentChapter,
        text
      });
      fullLines.push(text);
    }
  }

  return {
    title: inferredTitle || fallbackTitle,
    headings,
    paragraphs,
    fullText: fullLines.join("\n\n").trim()
  };
}

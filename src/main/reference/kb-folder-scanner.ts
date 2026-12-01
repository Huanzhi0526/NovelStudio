import { createHash } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync
} from "node:fs";
import { lstat as lstatAsync, readdir as readdirAsync, realpath as realpathAsync, stat as statAsync } from "node:fs/promises";
import { basename, extname, join, posix as pathPosix, relative, resolve, sep } from "node:path";
import { parseJsonCanvas } from "../../shared/canvas-graph-types";
import {
  cleanMarkdownForPureCopy,
  parseFrontmatterAliases,
  parseSimpleFrontmatter
} from "../../shared/markdown-clean";
import type { KbDocFormat, KbDocKind } from "../../shared/types";
import { isStrictlyInside } from "../book/book-sandbox-fs";
import { parseDocxBuffer } from "./kb-docx-parser";
import { buildPassageChunks, type BuiltPassageChunk } from "./shelf-chunker";
import {
  decodeBufferSmart,
  importEpubBuffer,
  MAX_REFERENCE_FILE_BYTES,
  splitPlainTextToVolumes,
  type ImportedParagraph
} from "./txt-epub-importer";

export const KB_NOTE_MAX_CHARS = 24_000;
export const MAX_KB_FILES_PER_MOUNT = 10_000;
export const MAX_KB_SCAN_DEPTH = 32;
export const MAX_CANVAS_EDGES = 1000;
export const MAX_CANVAS_OUTPUT_CHARS = 180_000;

export const KB_SUPPORTED_EXTENSIONS = new Set([
  ".md",
  ".markdown",
  ".txt",
  ".epub",
  ".docx",
  ".canvas"
]);

const SKIP_DIR_NAMES = new Set([
  "node_modules",
  "__macosx",
  ".git",
  ".obsidian",
  ".trash"
]);

export interface ScannedKbFileMeta {
  fullPath: string;
  relPath: string;
  folderPath: string;
  ext: string;
  format: KbDocFormat;
  size: number;
  mtimeMs: number;
}

export interface ScanKbFolderResult {
  files: ScannedKbFileMeta[];
  incompleteDirs: string[];
  skippedErrors: Array<{ relPath: string; error: string }>;
  truncatedByLimit: boolean;
}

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

function mapExtToFormat(ext: string): KbDocFormat | null {
  switch (ext) {
    case ".md":
    case ".markdown":
      return "md";
    case ".txt":
      return "txt";
    case ".epub":
      return "epub";
    case ".docx":
      return "docx";
    case ".canvas":
      return "canvas";
    default:
      return null;
  }
}

function sameResolvedPath(a: string, b: string): boolean {
  if (process.platform === "win32") {
    return a.toLowerCase() === b.toLowerCase();
  }
  return a === b;
}

export function hasHiddenOrSkippedSegment(relPath: string): boolean {
  const parts = relPath.split(/[\\/]+/).filter(Boolean);
  for (const part of parts) {
    if (part === "." || part === ".." || part.startsWith(".")) return true;
    if (SKIP_DIR_NAMES.has(part.toLowerCase())) return true;
  }
  return false;
}

export function computeDirIdentity(realDir: string): string {
  try {
    const st = statSync(realDir, { bigint: true });
    if (st.ino !== 0n) {
      return `${st.dev.toString()}:${st.ino.toString()}`;
    }
  } catch {
    // fallback empty on filesystems without stable inode numbers
  }
  return "";
}

export function resolveMountRootReadOnly(rootPath: string): string {
  if (typeof rootPath !== "string" || !rootPath.trim() || rootPath.includes("\0")) {
    throw new Error("知识库文件夹路径无效");
  }
  const abs = resolve(rootPath.trim());
  const lst = lstatSync(abs);
  if (!lst.isDirectory() && !lst.isSymbolicLink()) {
    throw new Error(`目标路径不是有效文件夹: ${abs}`);
  }
  const real = realpathSync(abs);
  if (!statSync(real).isDirectory()) {
    throw new Error(`目标路径不是有效文件夹: ${abs}`);
  }
  return real;
}

/**
 * Verifies that a previously approved real mount root has NOT been replaced by
 * a symlink/junction or swapped to a different directory identity.
 */
export function verifyPinnedMountRoot(
  pinnedRealRoot: string,
  expectedIdentity?: string | null
): string {
  if (typeof pinnedRealRoot !== "string" || !pinnedRealRoot.trim() || pinnedRealRoot.includes("\0")) {
    throw new Error("知识库挂载目录无效");
  }
  const abs = resolve(pinnedRealRoot);
  const lst = lstatSync(abs);
  if (lst.isSymbolicLink()) {
    throw new Error("已挂载的知识库目录已被替换为符号链接，出于安全原因已停止同步，请移除后重新挂载确认");
  }
  if (!lst.isDirectory()) {
    throw new Error(`已挂载的知识库目录不可用: ${abs}`);
  }
  const currentReal = realpathSync(abs);
  if (!sameResolvedPath(currentReal, abs)) {
    throw new Error("已挂载的知识库目录路径边界发生变化，请移除后重新挂载确认");
  }
  // Match fs/promises.realpath in the scanner, including Windows 8.3 aliases.
  // The stored path still uses realpathSync so existing mount records remain valid.
  const canonicalRoot = realpathSync.native(currentReal);
  if (expectedIdentity) {
    const currentId = computeDirIdentity(canonicalRoot);
    if (currentId && currentId !== expectedIdentity) {
      throw new Error("已挂载的知识库目录身份已变更，请移除后重新挂载确认");
    }
  }
  return canonicalRoot;
}

/**
 * Containment-preserving, bounded read from a validated file handle.
 * Prevents TOCTOU symlink swaps and enforces hard byte caps at read time.
 */
export function readKbFileSafelyBounded(
  pinnedRealRoot: string,
  expectedIdentity: string | null | undefined,
  relPath: string,
  maxBytes = MAX_REFERENCE_FILE_BYTES
): { buf: Buffer; size: number; mtimeMs: number } {
  const realRoot = verifyPinnedMountRoot(pinnedRealRoot, expectedIdentity);
  if (!relPath || relPath.includes("\0") || hasHiddenOrSkippedSegment(relPath)) {
    throw new Error(`非法或受隐藏策略限制的知识库路径: ${relPath}`);
  }

  const candidate = resolve(realRoot, ...relPath.split("/"));
  const resolvedReal = realpathSync.native(candidate);
  if (!isStrictlyInside(realRoot, resolvedReal)) {
    throw new Error(`知识库文件越界逃逸挂载边界: ${relPath}`);
  }
  const resolvedRel = relative(realRoot, resolvedReal);
  if (hasHiddenOrSkippedSegment(resolvedRel)) {
    throw new Error(`知识库符号链接指向隐藏或受忽略路径: ${relPath}`);
  }

  const noFollow = typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0;
  const fd = openSync(resolvedReal, fsConstants.O_RDONLY | noFollow);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) {
      throw new Error(`目标不是普通文件: ${relPath}`);
    }
    if (st.size <= 0) {
      throw new Error(`文件为空: ${relPath}`);
    }
    if (st.size > maxBytes) {
      throw new Error(`文件体积超过安全上限 (${maxBytes} bytes): ${relPath}`);
    }

    const chunks: Buffer[] = [];
    let totalRead = 0;
    const chunkSize = 64 * 1024;
    const scratch = Buffer.allocUnsafe(chunkSize);
    while (true) {
      const remainingAllow = maxBytes - totalRead + 1;
      const toRead = Math.min(chunkSize, remainingAllow);
      const n = readSync(fd, scratch, 0, toRead, null);
      if (n <= 0) break;
      totalRead += n;
      if (totalRead > maxBytes) {
        throw new Error(`读取体积超过安全上限 (${maxBytes} bytes): ${relPath}`);
      }
      chunks.push(Buffer.from(scratch.subarray(0, n)));
    }
    return {
      buf: Buffer.concat(chunks, totalRead),
      size: totalRead,
      mtimeMs: st.mtimeMs
    };
  } finally {
    closeSync(fd);
  }
}

function yieldTick(): Promise<void> {
  return new Promise((r) => setImmediate(r));
}

/**
 * Strictly read-only async recursive folder walk with cooperative yielding.
 * Rejects hidden directories/files (including symlink targets inside hidden dirs),
 * any symlink resolving outside `realMountRoot`, and reports incomplete subtrees
 * so callers never prune valid documents on transient read errors.
 */
export async function scanKbFolderFilesAsync(
  mountRoot: string,
  options: {
    expectedIdentity?: string | null;
    isAborted?: () => boolean;
    maxFiles?: number;
  } = {}
): Promise<ScanKbFolderResult> {
  const realRoot = verifyPinnedMountRoot(mountRoot, options.expectedIdentity);
  const maxFiles = Math.max(1, options.maxFiles ?? MAX_KB_FILES_PER_MOUNT);
  const files: ScannedKbFileMeta[] = [];
  const incompleteDirs: string[] = [];
  const skippedErrors: Array<{ relPath: string; error: string }> = [];
  const visitedDirs = new Set<string>([realRoot]);
  let truncatedByLimit = false;
  let visitedEntries = 0;

  const walk = async (dirReal: string, relPrefix: string, depth: number): Promise<void> => {
    if (options.isAborted?.()) return;
    if (depth > MAX_KB_SCAN_DEPTH) {
      incompleteDirs.push(relPrefix);
      return;
    }

    let entries: import("node:fs").Dirent[];
    try {
      entries = (await readdirAsync(dirReal, { withFileTypes: true })).sort((a, b) =>
        a.name.localeCompare(b.name, "zh-CN")
      );
    } catch (err) {
      incompleteDirs.push(relPrefix);
      skippedErrors.push({
        relPath: relPrefix || ".",
        error: err instanceof Error ? err.message : String(err)
      });
      return;
    }

    for (const entry of entries) {
      if (options.isAborted?.()) return;
      if (files.length >= maxFiles) {
        truncatedByLimit = true;
        incompleteDirs.push(relPrefix);
        return;
      }

      visitedEntries += 1;
      if (visitedEntries % 40 === 0) {
        await yieldTick();
        if (options.isAborted?.()) return;
      }

      const name = entry.name;
      if (!name || name.startsWith(".")) continue;
      if (SKIP_DIR_NAMES.has(name.toLowerCase())) continue;

      const fullPath = join(dirReal, name);
      const relPosix = relPrefix ? `${relPrefix}/${name}` : name;

      let resolvedReal: string;
      let st: import("node:fs").Stats;
      try {
        // Verify symlink containment and resolved hidden-component policy
        const lst = await lstatAsync(fullPath);
        resolvedReal = lst.isSymbolicLink() ? await realpathAsync(fullPath) : await realpathAsync(fullPath);
        if (!isStrictlyInside(realRoot, resolvedReal)) {
          continue;
        }
        const resolvedRel = relative(realRoot, resolvedReal);
        if (hasHiddenOrSkippedSegment(resolvedRel)) {
          continue;
        }
        st = await statAsync(resolvedReal);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== "ENOENT") {
          skippedErrors.push({
            relPath: relPosix,
            error: err instanceof Error ? err.message : String(err)
          });
          incompleteDirs.push(relPrefix);
        }
        continue;
      }

      if (st.isDirectory()) {
        if (visitedDirs.has(resolvedReal)) continue;
        visitedDirs.add(resolvedReal);
        await walk(resolvedReal, relPosix, depth + 1);
        continue;
      }

      if (!st.isFile()) continue;
      if (st.size <= 0 || st.size > MAX_REFERENCE_FILE_BYTES) continue;

      const ext = extname(name).toLowerCase();
      const format = mapExtToFormat(ext);
      if (!format) continue;

      const folderPath = pathPosix.dirname(relPosix);
      files.push({
        fullPath: resolvedReal,
        relPath: relPosix,
        folderPath: folderPath === "." ? "" : folderPath,
        ext,
        format,
        size: st.size,
        mtimeMs: st.mtimeMs
      });
    }
  };

  await walk(realRoot, "", 0);
  return { files, incompleteDirs, skippedErrors, truncatedByLimit };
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

export function normalizeKbRelPath(p: string): string {
  return relative("", p).split(sep).join("/");
}

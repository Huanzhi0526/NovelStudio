import { randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import {
  cleanMarkdownForPureCopy,
  countNovelNetWords,
  parseSimpleFrontmatter
} from "../../shared/markdown-clean";
import type {
  BookExportPreviewChapter,
  BookExportPreviewResult,
  BookExportRequest,
  BookExportResult,
  BookExportTitleMode,
  BookOrderConfig,
  BookVolumeChoice
} from "../../shared/types";
import { isStrictlyInside, SandboxError } from "./book-sandbox-fs";
import {
  buildDocxExport,
  buildEpubExport,
  buildTxtExport,
  type CollectedChapter,
  type CollectedVolume
} from "./export-formatters";
import { type DirEntrySortable, readBookOrderSafe, sortEntriesWithOrder } from "./workspace-order";

function formatChapterDisplayTitle(filename: string): string {
  const stem = filename.replace(/\.md$/i, "").trim();
  return stem.replace(/^(第\d+章)_+/u, "$1 ");
}

function stripLeadingComments(text: string): string {
  let s = text;
  let prev = "";
  while (s !== prev) {
    prev = s;
    s = s
      .replace(/^\s*<!--[\s\S]*?-->\s*/g, "")
      .replace(/^\s*%%[\s\S]*?%%\s*/g, "");
  }
  return s;
}

function parseLeadingH1Chapter(
  raw: string,
  filename: string,
  titleMode: BookExportTitleMode
): {
  title: string;
  paragraphs: string[];
  wordCount: number;
  hasLeadingH1: boolean;
  emitHeading: boolean;
} {
  const normalized = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const { body: bodyAfterFm } = parseSimpleFrontmatter(normalized);
  const bodyAfterComments = stripLeadingComments(bodyAfterFm);
  const lines = bodyAfterComments.split("\n");

  let firstNonEmptyIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() !== "") {
      firstNonEmptyIdx = i;
      break;
    }
  }

  let hasLeadingH1 = false;
  let leadingH1Title = "";
  let bodyWithoutH1 = bodyAfterComments;

  if (firstNonEmptyIdx >= 0) {
    // CommonMark ATX heading allows at most 3 leading spaces (4+ spaces is an indented code block).
    const h1Match = /^ {0,3}#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(lines[firstNonEmptyIdx]);
    if (h1Match) {
      hasLeadingH1 = true;
      leadingH1Title = cleanMarkdownForPureCopy(h1Match[1]).trim();
      const remaining = [...lines.slice(0, firstNonEmptyIdx), ...lines.slice(firstNonEmptyIdx + 1)];
      bodyWithoutH1 = remaining.join("\n");
    }
  }

  const filenameTitle = formatChapterDisplayTitle(filename);
  const title =
    titleMode === "filename_strip_h1"
      ? filenameTitle
      : leadingH1Title || filenameTitle;

  // In body_only mode: emit a real structured heading when the body has a leading H1 (stripping it from body
  // so TXT doesn't indent it and DOCX/EPUB emit proper Heading2/<h2>), and suppress extra filename heading when absent.
  const emitHeading = titleMode === "body_only" ? hasLeadingH1 : true;
  const proseSource = hasLeadingH1 ? bodyWithoutH1 : bodyAfterComments;
  const cleaned = cleanMarkdownForPureCopy(proseSource);
  const paragraphs = cleaned
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);

  return {
    title,
    paragraphs,
    wordCount: countNovelNetWords(proseSource),
    hasLeadingH1,
    emitHeading
  };
}

function resolveRealBookAndManuscript(bookRoot: string): {
  realBook: string;
  manuscriptDir: string;
  orderConfig: BookOrderConfig;
} {
  const resolved = resolve(bookRoot);
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
    throw new SandboxError("BOOK_NOT_FOUND", `作品目录不存在: ${bookRoot}`);
  }
  const realBook = realpathSync(resolved);
  const manuscriptCandidate = join(realBook, MANUSCRIPT_DIR_NAME);
  if (
    !existsSync(manuscriptCandidate) ||
    lstatSync(manuscriptCandidate).isSymbolicLink() ||
    !statSync(manuscriptCandidate).isDirectory()
  ) {
    throw new SandboxError("MANUSCRIPT_MISSING", "当前作品缺少 正文/ 目录或目录为非法符号链接，无法导出");
  }
  const manuscriptDir = realpathSync(manuscriptCandidate);
  if (!isStrictlyInside(realBook, manuscriptDir)) {
    throw new SandboxError("PATH_TRAVERSAL", "正文目录越界");
  }
  return {
    realBook,
    manuscriptDir,
    orderConfig: readBookOrderSafe(realBook)
  };
}

function readSortedDirEntries(
  manuscriptDir: string,
  dirAbs: string,
  dirKey: string,
  orderConfig: BookOrderConfig,
  visitedDirs: Set<string>
): Array<DirEntrySortable & { realPath: string }> {
  const raw = readdirSync(dirAbs, { withFileTypes: true });
  const items: Array<DirEntrySortable & { realPath: string }> = [];
  for (const entry of raw) {
    if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
    const full = join(dirAbs, entry.name);
    let realPath: string;
    try {
      if (lstatSync(full).isSymbolicLink()) continue;
      realPath = realpathSync(full);
    } catch {
      continue;
    }
    if (!isStrictlyInside(manuscriptDir, realPath)) continue;
    const st = statSync(realPath);
    if (st.isDirectory()) {
      if (visitedDirs.has(realPath)) continue;
      visitedDirs.add(realPath);
      items.push({ name: entry.name, isDir: true, realPath });
    } else if (st.isFile() && entry.name.toLowerCase().endsWith(".md")) {
      items.push({ name: entry.name, isDir: false, realPath });
    }
  }
  return sortEntriesWithOrder(items, orderConfig.orderByDir[dirKey]);
}

function countChaptersInDir(
  manuscriptDir: string,
  dirAbs: string,
  visitedDirs: Set<string>
): number {
  let count = 0;
  const raw = readdirSync(dirAbs, { withFileTypes: true });
  for (const entry of raw) {
    if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
    const full = join(dirAbs, entry.name);
    let realPath: string;
    try {
      if (lstatSync(full).isSymbolicLink()) continue;
      realPath = realpathSync(full);
    } catch {
      continue;
    }
    if (!isStrictlyInside(manuscriptDir, realPath)) continue;
    const st = statSync(realPath);
    if (st.isDirectory()) {
      if (visitedDirs.has(realPath)) continue;
      visitedDirs.add(realPath);
      count += countChaptersInDir(manuscriptDir, realPath, visitedDirs);
    } else if (st.isFile() && entry.name.toLowerCase().endsWith(".md")) {
      count += 1;
    }
  }
  return count;
}

function collectChaptersInDir(
  manuscriptDir: string,
  dirAbs: string,
  dirKey: string,
  orderConfig: BookOrderConfig,
  recursive: boolean,
  visitedDirs: Set<string>,
  titleMode: BookExportTitleMode
): CollectedChapter[] {
  const sorted = readSortedDirEntries(manuscriptDir, dirAbs, dirKey, orderConfig, visitedDirs);
  const chapters: CollectedChapter[] = [];
  for (const item of sorted) {
    const itemKey = `${dirKey}/${item.name}`;
    if (item.isDir) {
      if (recursive) {
        chapters.push(
          ...collectChaptersInDir(
            manuscriptDir,
            item.realPath,
            itemKey,
            orderConfig,
            true,
            visitedDirs,
            titleMode
          )
        );
      }
      continue;
    }
    const raw = readFileSync(item.realPath, "utf8");
    const parsed = parseLeadingH1Chapter(raw, item.name, titleMode);
    chapters.push({
      relPath: itemKey,
      title: parsed.title,
      paragraphs: parsed.paragraphs,
      wordCount: parsed.wordCount,
      hasLeadingH1: parsed.hasLeadingH1,
      emitHeading: parsed.emitHeading
    });
  }
  return chapters;
}

export function listExportVolumes(bookRoot: string): BookVolumeChoice[] {
  const { manuscriptDir, orderConfig } = resolveRealBookAndManuscript(bookRoot);
  const visitedDirs = new Set<string>([manuscriptDir]);
  const topItems = readSortedDirEntries(
    manuscriptDir,
    manuscriptDir,
    MANUSCRIPT_DIR_NAME,
    orderConfig,
    visitedDirs
  );

  const choices: BookVolumeChoice[] = [];
  let rootMdCount = 0;

  for (const item of topItems) {
    if (item.isDir) {
      const chapterCount = countChaptersInDir(manuscriptDir, item.realPath, visitedDirs);
      choices.push({
        name: item.name,
        relPath: `${MANUSCRIPT_DIR_NAME}/${item.name}`,
        chapterCount
      });
    } else {
      rootMdCount += 1;
    }
  }

  if (rootMdCount > 0) {
    choices.unshift({
      name: MANUSCRIPT_DIR_NAME,
      relPath: MANUSCRIPT_DIR_NAME,
      chapterCount: rootMdCount
    });
  }
  return choices;
}

export function collectExportVolumes(
  bookRoot: string,
  selectedVolumeNames?: string[],
  titleMode: BookExportTitleMode = "smart_dedupe"
): CollectedVolume[] {
  const { manuscriptDir, orderConfig } = resolveRealBookAndManuscript(bookRoot);
  const visitedDirs = new Set<string>([manuscriptDir]);
  const topItems = readSortedDirEntries(
    manuscriptDir,
    manuscriptDir,
    MANUSCRIPT_DIR_NAME,
    orderConfig,
    visitedDirs
  );
  const selectedSet =
    selectedVolumeNames && selectedVolumeNames.length > 0 ? new Set(selectedVolumeNames) : null;

  const volumes: CollectedVolume[] = [];
  let pendingRootChapters: CollectedChapter[] = [];

  const flushRootChapters = () => {
    if (pendingRootChapters.length === 0) return;
    if (!selectedSet || selectedSet.has(MANUSCRIPT_DIR_NAME)) {
      volumes.push({
        name: "",
        relPath: MANUSCRIPT_DIR_NAME,
        chapters: pendingRootChapters
      });
    }
    pendingRootChapters = [];
  };

  for (const item of topItems) {
    if (!item.isDir) {
      const raw = readFileSync(item.realPath, "utf8");
      const parsed = parseLeadingH1Chapter(raw, item.name, titleMode);
      pendingRootChapters.push({
        relPath: `${MANUSCRIPT_DIR_NAME}/${item.name}`,
        title: parsed.title,
        paragraphs: parsed.paragraphs,
        wordCount: parsed.wordCount,
        hasLeadingH1: parsed.hasLeadingH1,
        emitHeading: parsed.emitHeading
      });
      continue;
    }

    flushRootChapters();
    if (selectedSet && !selectedSet.has(item.name)) {
      continue;
    }
    const volRel = `${MANUSCRIPT_DIR_NAME}/${item.name}`;
    const chapters = collectChaptersInDir(
      manuscriptDir,
      item.realPath,
      volRel,
      orderConfig,
      true,
      visitedDirs,
      titleMode
    );
    if (chapters.length > 0) {
      volumes.push({ name: item.name, relPath: volRel, chapters });
    }
  }
  flushRootChapters();
  return volumes;
}

export function previewBookExport(request: {
  bookRoot: string;
  volumeNames?: string[];
  titleMode?: BookExportTitleMode;
}): BookExportPreviewResult {
  const titleMode = request.titleMode ?? "smart_dedupe";
  const volumes = collectExportVolumes(request.bookRoot, request.volumeNames, titleMode);
  const chapters: BookExportPreviewChapter[] = [];
  let wordCount = 0;

  for (const vol of volumes) {
    const volumeTitle = vol.name || MANUSCRIPT_DIR_NAME;
    for (const chap of vol.chapters) {
      wordCount += chap.wordCount;
      chapters.push({
        relPath: chap.relPath,
        bookRelPath: chap.relPath,
        volumeTitle,
        title: chap.title,
        wordCount: chap.wordCount,
        hasLeadingH1: Boolean(chap.hasLeadingH1)
      });
    }
  }

  return {
    volumeCount: volumes.length,
    chapterCount: chapters.length,
    wordCount,
    chapters
  };
}

function writeAtomicBuffer(targetPath: string, data: Buffer | string): void {
  const abs = resolve(targetPath);
  mkdirSync(dirname(abs), { recursive: true });
  const tmp = `${abs}.${randomUUID()}.tmp`;
  try {
    if (typeof data === "string") {
      writeFileSync(tmp, data, { encoding: "utf8", flag: "wx" });
    } else {
      writeFileSync(tmp, data, { flag: "wx" });
    }
    renameSync(tmp, abs);
  } finally {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // ignore cleanup error
    }
  }
}

export async function exportBook(request: BookExportRequest): Promise<BookExportResult> {
  if (!request.outputPath?.trim()) {
    throw new SandboxError("OUTPUT_PATH_REQUIRED", "请指定导出文件保存路径");
  }
  const bookTitle = request.bookTitle.trim() || basename(request.bookRoot) || "未命名作品";
  const author = request.author?.trim() ?? "";
  const titleMode = request.titleMode ?? "smart_dedupe";
  const volumes = collectExportVolumes(request.bookRoot, request.volumeNames, titleMode);

  const chapterCount = volumes.reduce((acc, v) => acc + v.chapters.length, 0);
  if (chapterCount === 0) {
    throw new SandboxError("EMPTY_EXPORT", "所选分卷或 正文/ 下暂无可导出的章节");
  }
  const wordCount = volumes.reduce(
    (acc, v) => acc + v.chapters.reduce((s, c) => s + c.wordCount, 0),
    0
  );

  if (request.format === "txt") {
    writeAtomicBuffer(request.outputPath, buildTxtExport(bookTitle, author, volumes));
  } else if (request.format === "epub") {
    writeAtomicBuffer(request.outputPath, await buildEpubExport(bookTitle, author, volumes));
  } else if (request.format === "docx") {
    writeAtomicBuffer(request.outputPath, await buildDocxExport(bookTitle, author, volumes));
  } else {
    throw new SandboxError("UNSUPPORTED_FORMAT", `不支持的导出格式: ${String(request.format)}`);
  }

  return {
    outputPath: resolve(request.outputPath),
    format: request.format,
    volumeCount: volumes.length,
    chapterCount,
    wordCount
  };
}

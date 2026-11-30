import { randomUUID } from "node:crypto";
import {
  existsSync,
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
import { cleanMarkdownForPureCopy, countNovelNetWords } from "../../shared/markdown-clean";
import type {
  BookExportRequest,
  BookExportResult,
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
  const stem = basename(filename, ".md").trim();
  return stem.replace(/^(第\d+章)_+/u, "$1 ");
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
  if (!existsSync(manuscriptCandidate) || !statSync(manuscriptCandidate).isDirectory()) {
    throw new SandboxError("MANUSCRIPT_MISSING", "当前作品缺少 正文/ 目录，无法导出");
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
  realBook: string,
  dirAbs: string,
  dirKey: string,
  orderConfig: BookOrderConfig
): Array<DirEntrySortable & { realPath: string }> {
  const raw = readdirSync(dirAbs, { withFileTypes: true });
  const items: Array<DirEntrySortable & { realPath: string }> = [];
  for (const entry of raw) {
    if (entry.name.startsWith(".")) continue;
    const full = join(dirAbs, entry.name);
    let realPath: string;
    try {
      realPath = realpathSync(full);
    } catch {
      continue;
    }
    if (!isStrictlyInside(realBook, realPath)) continue;
    const st = statSync(realPath);
    if (st.isDirectory()) {
      items.push({ name: entry.name, isDir: true, realPath });
    } else if (st.isFile() && entry.name.toLowerCase().endsWith(".md")) {
      items.push({ name: entry.name, isDir: false, realPath });
    }
  }
  return sortEntriesWithOrder(items, orderConfig.orderByDir[dirKey]);
}

function collectChaptersInDir(
  realBook: string,
  dirAbs: string,
  dirKey: string,
  orderConfig: BookOrderConfig,
  recursive: boolean
): CollectedChapter[] {
  const sorted = readSortedDirEntries(realBook, dirAbs, dirKey, orderConfig);
  const chapters: CollectedChapter[] = [];
  for (const item of sorted) {
    const itemKey = `${dirKey}/${item.name}`;
    if (item.isDir) {
      if (recursive) {
        chapters.push(...collectChaptersInDir(realBook, item.realPath, itemKey, orderConfig, true));
      }
      continue;
    }
    const raw = readFileSync(item.realPath, "utf8");
    const cleaned = cleanMarkdownForPureCopy(raw);
    const paragraphs = cleaned
      .split(/\n+/)
      .map((line) => line.trim())
      .filter(Boolean);
    chapters.push({
      relPath: itemKey,
      title: formatChapterDisplayTitle(item.name),
      paragraphs,
      wordCount: countNovelNetWords(raw)
    });
  }
  return chapters;
}

export function listExportVolumes(bookRoot: string): BookVolumeChoice[] {
  const { realBook, manuscriptDir, orderConfig } = resolveRealBookAndManuscript(bookRoot);
  const topItems = readSortedDirEntries(realBook, manuscriptDir, MANUSCRIPT_DIR_NAME, orderConfig);

  const choices: BookVolumeChoice[] = [];
  let rootMdCount = 0;

  for (const item of topItems) {
    if (item.isDir) {
      const chaps = collectChaptersInDir(
        realBook,
        item.realPath,
        `${MANUSCRIPT_DIR_NAME}/${item.name}`,
        orderConfig,
        true
      );
      choices.push({
        name: item.name,
        relPath: `${MANUSCRIPT_DIR_NAME}/${item.name}`,
        chapterCount: chaps.length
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

function collectOrderedVolumes(
  bookRoot: string,
  selectedVolumeNames?: string[]
): CollectedVolume[] {
  const { realBook, manuscriptDir, orderConfig } = resolveRealBookAndManuscript(bookRoot);
  const topItems = readSortedDirEntries(realBook, manuscriptDir, MANUSCRIPT_DIR_NAME, orderConfig);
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
      const cleaned = cleanMarkdownForPureCopy(raw);
      pendingRootChapters.push({
        relPath: `${MANUSCRIPT_DIR_NAME}/${item.name}`,
        title: formatChapterDisplayTitle(item.name),
        paragraphs: cleaned
          .split(/\n+/)
          .map((l) => l.trim())
          .filter(Boolean),
        wordCount: countNovelNetWords(raw)
      });
      continue;
    }

    flushRootChapters();
    if (selectedSet && !selectedSet.has(item.name)) {
      continue;
    }
    const volRel = `${MANUSCRIPT_DIR_NAME}/${item.name}`;
    const chapters = collectChaptersInDir(realBook, item.realPath, volRel, orderConfig, true);
    if (chapters.length > 0) {
      volumes.push({ name: item.name, relPath: volRel, chapters });
    }
  }
  flushRootChapters();
  return volumes;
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
  const volumes = collectOrderedVolumes(request.bookRoot, request.volumeNames);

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

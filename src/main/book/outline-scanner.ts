import {
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync
} from "node:fs";
import { basename, isAbsolute, join, relative } from "node:path";
import { MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import {
  cleanMarkdownForPrompt,
  countNovelNetWords,
  parseSimpleFrontmatter
} from "../../shared/markdown-clean";
import {
  MAX_STORY_GROUP_DEPTH,
  type AutoOutlineItem,
  type OutlinePresetData,
  type OutlinePresetTreeItem,
  type WorkspaceMode
} from "../../shared/types";
import { validateLinkedRelPath } from "./book-config-schema";
import { isSameOrInside, isStrictlyInside, SandboxError } from "./book-sandbox-fs";
import { readBookOrderSafe, sortEntriesWithOrder, type DirEntrySortable } from "./workspace-order";
import { resolveExistingDir } from "./workspace-scope";

const OUTLINE_DIR_NAME = "大纲";
const MAX_SYNOPSIS_CHARS = 120;
const MAX_PREVIEW_LINES = 3;
const MAX_BATCH_REL_PATHS = 200;
const MAX_PRESET_SCAN_FILES = 300;
const MAX_PRESET_PREVIEW_READ_BYTES = 8 * 1024;

function hasHiddenPathSegment(relPosix: string): boolean {
  return relPosix.split("/").some((seg) => seg.startsWith("."));
}

function readPreviewPrefixUtf8(realFilePath: string, maxBytes = MAX_PRESET_PREVIEW_READ_BYTES): string {
  const fd = openSync(realFilePath, "r");
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size <= 0) return "";
    const toRead = Math.min(st.size, maxBytes);
    const buf = Buffer.alloc(toRead);
    const bytesRead = readSync(fd, buf, 0, toRead, 0);
    return buf.subarray(0, bytesRead).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

function toPosixRel(fromDir: string, targetFile: string): string {
  return relative(fromDir, targetFile).split(/[\\/]+/).join("/");
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let end = maxChars - 1;
  if (end > 0 && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) {
    end--;
  }
  return `${text.slice(0, Math.max(0, end)).trimEnd()}…`;
}

/**
 * Extracts the first non-heading prose paragraph (<= 120 chars) from Markdown,
 * falling back to the first heading line if the file has no prose paragraphs.
 */
export function extractFirstParagraphSynopsis(raw: string, maxChars = MAX_SYNOPSIS_CHARS): string {
  const cleaned = cleanMarkdownForPrompt(raw, { stripFrontmatter: true });
  if (!cleaned) return "";

  const lines = cleaned.split("\n");
  const paragraphLines: string[] = [];
  let fallbackHeading = "";

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      if (paragraphLines.length > 0) break;
      continue;
    }
    if (/^#{1,6}\s+/.test(trimmed)) {
      if (paragraphLines.length > 0) break;
      if (!fallbackHeading) {
        fallbackHeading = trimmed.replace(/^#{1,6}\s+/, "").trim();
      }
      continue;
    }
    if (/^(?:[-*_]\s*){3,}$/.test(trimmed) || /^```/.test(trimmed)) {
      if (paragraphLines.length > 0) break;
      continue;
    }
    const plain = trimmed
      .replace(/^[-*+]\s+/, "")
      .replace(/^\d+\.\s+/, "")
      .replace(/^>\s?/, "")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/\*([^*]+)\*/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .trim();
    if (plain) {
      paragraphLines.push(plain);
    }
  }

  const joined = (paragraphLines.join(" ") || fallbackHeading).replace(/\s+/g, " ").trim();
  if (!joined) return "";
  return truncateText(joined, maxChars);
}

/**
 * Extracts a clean 2~3 line plain-text preview (<= 120 chars) for board cards:
 * strips YAML frontmatter, `#` headings, inline color tags, comments, and Markdown syntax.
 */
export function extractBoardCleanPreview(raw: string, maxChars = MAX_SYNOPSIS_CHARS): string {
  const cleaned = cleanMarkdownForPrompt(raw, { stripFrontmatter: true });
  if (!cleaned) return "";

  const previewLines: string[] = [];
  let fallbackHeading = "";

  for (const rawLine of cleaned.split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (/^#{1,6}\s+/.test(trimmed)) {
      if (!fallbackHeading) {
        fallbackHeading = trimmed.replace(/^#{1,6}\s+/, "").trim();
      }
      continue;
    }
    if (/^(?:[-*_]\s*){3,}$/.test(trimmed) || /^```/.test(trimmed)) {
      continue;
    }
    const plain = trimmed
      .replace(/^[-*+]\s+/, "")
      .replace(/^\d+\.\s+/, "")
      .replace(/^>\s?/, "")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/\*([^*]+)\*/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
    if (plain) {
      previewLines.push(plain);
      if (previewLines.length >= MAX_PREVIEW_LINES) break;
    }
  }

  const joined = (previewLines.join("\n") || fallbackHeading).trim();
  if (!joined) return "";
  return truncateText(joined, maxChars);
}

/**
 * Scans 大纲/ and 正文/ following `.novel-studio/order.json` to build a hierarchical outline tree
 * with first-paragraph synopses and net novel word counts.
 */
export function scanBookAutoOutline(
  workspaceRoot: string,
  bookRoot: string,
  _mode: WorkspaceMode,
  _bookId: string
): AutoOutlineItem[] {
  const realWorkspaceRoot = resolveExistingDir(workspaceRoot, "工作区根目录");
  const realBookRoot = resolveExistingDir(bookRoot, "作品根目录");
  if (!isSameOrInside(realWorkspaceRoot, realBookRoot)) {
    throw new SandboxError("PATH_TRAVERSAL", "作品目录越界，不在当前工作区内");
  }

  const orderConfig = readBookOrderSafe(realBookRoot);
  const items: AutoOutlineItem[] = [];

  const scanSubtree = (
    dirReal: string,
    parentId: string,
    bookDirRel: string,
    fileKind: "outline" | "chapter"
  ): number => {
    const rawEntries = readdirSync(dirReal, { withFileTypes: true });
    const sortable: Array<DirEntrySortable & { realPath: string }> = [];

    for (const entry of rawEntries) {
      if (entry.name.startsWith(".")) continue;
      const fullPath = join(dirReal, entry.name);
      let realEntry: string;
      let st;
      try {
        realEntry = realpathSync(fullPath);
        st = statSync(realEntry);
      } catch {
        continue;
      }
      if (!isStrictlyInside(realBookRoot, realEntry)) continue;
      if (st.isDirectory()) {
        sortable.push({ name: entry.name, isDir: true, realPath: realEntry });
      } else if (st.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        sortable.push({ name: entry.name, isDir: false, realPath: realEntry });
      }
    }

    const ordered = sortEntriesWithOrder(sortable, orderConfig.orderByDir[bookDirRel]);
    let subtreeWords = 0;

    ordered.forEach((entry, index) => {
      const bookRelPath = `${bookDirRel}/${entry.name}`;
      if (entry.isDir) {
        const folderId = `folder:${bookRelPath}`;
        const folderItem: AutoOutlineItem = {
          id: folderId,
          parentId,
          title: entry.name,
          kind: "folder",
          bookRelPath,
          order: index
        };
        items.push(folderItem);
        const childWords = scanSubtree(entry.realPath, folderId, bookRelPath, fileKind);
        folderItem.wordCount = childWords;
        subtreeWords += childWords;
        return;
      }

      let raw = "";
      try {
        raw = readFileSync(entry.realPath, "utf8");
      } catch {
        return;
      }
      const { frontmatter } = parseSimpleFrontmatter(raw);
      const baseTitle = basename(entry.name, ".md");
      const title =
        typeof frontmatter.title === "string" && frontmatter.title.trim()
          ? frontmatter.title.trim()
          : baseTitle;
      const synopsis = extractFirstParagraphSynopsis(raw, MAX_SYNOPSIS_CHARS);
      const wordCount = countNovelNetWords(raw);
      subtreeWords += wordCount;

      items.push({
        id: `file:${bookRelPath}`,
        parentId,
        title,
        kind: fileKind,
        bookRelPath,
        workspaceRelPath: toPosixRel(realWorkspaceRoot, entry.realPath),
        ...(synopsis ? { synopsis } : {}),
        wordCount,
        order: index
      });
    });

    return subtreeWords;
  };

  const sections: Array<{ dirName: string; sectionId: string; title: string; kind: "outline" | "chapter" }> = [
    { dirName: OUTLINE_DIR_NAME, sectionId: "section:outline", title: "大纲", kind: "outline" },
    { dirName: MANUSCRIPT_DIR_NAME, sectionId: "section:manuscript", title: "正文", kind: "chapter" }
  ];

  sections.forEach((sec, secIdx) => {
    const dirAbs = join(realBookRoot, sec.dirName);
    if (!existsSync(dirAbs) || !statSync(dirAbs).isDirectory()) return;
    let realDir: string;
    try {
      realDir = realpathSync(dirAbs);
    } catch {
      return;
    }
    if (!isStrictlyInside(realBookRoot, realDir)) return;

    const sectionItem: AutoOutlineItem = {
      id: sec.sectionId,
      parentId: null,
      title: sec.title,
      kind: "section",
      bookRelPath: sec.dirName,
      order: secIdx
    };
    items.push(sectionItem);
    sectionItem.wordCount = scanSubtree(realDir, sec.sectionId, sec.dirName, sec.kind);
  });

  return items;
}

function normalizeSourceDir(rawDir?: string): string {
  const trimmed = typeof rawDir === "string" ? rawDir.trim() : "";
  if (!trimmed) return OUTLINE_DIR_NAME;
  if (trimmed.includes("\0") || isAbsolute(trimmed) || trimmed.startsWith("/") || trimmed.startsWith("\\")) {
    throw new SandboxError("INVALID_PATH", "预设目录路径不合法");
  }
  const parts = trimmed.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0 || parts.includes(".") || parts.includes("..") || parts.some((p) => p.startsWith("."))) {
    throw new SandboxError("PATH_TRAVERSAL", "预设目录路径包含非法片段");
  }
  return parts.join("/");
}

/**
 * Scans the book's outline directory (up to 3 nested folder levels, ordered by `.novel-studio/order.json`)
 * and resolves clean plain-text previews for both scanned outline files and requested `relPaths`.
 * Never modifies any `.md` file on disk.
 */
export function scanOutlinePresetData(
  workspaceRoot: string,
  bookRoot: string,
  options?: { sourceDir?: string; relPaths?: ReadonlyArray<string> }
): OutlinePresetData {
  const realWorkspaceRoot = resolveExistingDir(workspaceRoot, "工作区根目录");
  const realBookRoot = resolveExistingDir(bookRoot, "作品根目录");
  if (!isSameOrInside(realWorkspaceRoot, realBookRoot)) {
    throw new SandboxError("PATH_TRAVERSAL", "作品目录越界，不在当前工作区内");
  }

  const sourceDir = normalizeSourceDir(options?.sourceDir);
  const orderConfig = readBookOrderSafe(realBookRoot);
  const summariesByRelPath: Record<string, string> = {};

  let scannedFiles = 0;
  const visitedDirs = new Set<string>();

  const scanDir = (dirReal: string, bookDirRel: string, folderDepth: number): OutlinePresetTreeItem[] => {
    if (scannedFiles >= MAX_PRESET_SCAN_FILES || visitedDirs.has(dirReal)) {
      return [];
    }
    visitedDirs.add(dirReal);

    const rawEntries = readdirSync(dirReal, { withFileTypes: true });
    const sortable: Array<DirEntrySortable & { realPath: string }> = [];

    for (const entry of rawEntries) {
      if (entry.name.startsWith(".")) continue;
      const fullPath = join(dirReal, entry.name);
      let realEntry: string;
      let st;
      try {
        if (lstatSync(fullPath).isSymbolicLink()) continue;
        realEntry = realpathSync(fullPath);
        st = statSync(realEntry);
      } catch {
        continue;
      }
      if (!isStrictlyInside(realBookRoot, realEntry)) continue;
      if (hasHiddenPathSegment(toPosixRel(realBookRoot, realEntry))) continue;
      if (st.isDirectory()) {
        if (folderDepth < MAX_STORY_GROUP_DEPTH) {
          sortable.push({ name: entry.name, isDir: true, realPath: realEntry });
        }
      } else if (st.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        sortable.push({ name: entry.name, isDir: false, realPath: realEntry });
      }
    }

    const ordered = sortEntriesWithOrder(sortable, orderConfig.orderByDir[bookDirRel]);
    const children: OutlinePresetTreeItem[] = [];

    ordered.forEach((entry, index) => {
      if (scannedFiles >= MAX_PRESET_SCAN_FILES) return;
      const bookRelPath = `${bookDirRel}/${entry.name}`;
      if (entry.isDir) {
        children.push({
          kind: "dir",
          name: entry.name,
          bookRelPath,
          order: index,
          children: scanDir(entry.realPath, bookRelPath, folderDepth + 1)
        });
        return;
      }

      scannedFiles += 1;
      let raw = "";
      try {
        raw = readPreviewPrefixUtf8(entry.realPath);
      } catch {
        return;
      }
      const { frontmatter } = parseSimpleFrontmatter(raw);
      const baseTitle = basename(entry.name, ".md");
      const title =
        typeof frontmatter.title === "string" && frontmatter.title.trim()
          ? frontmatter.title.trim()
          : baseTitle;
      const synopsis = extractBoardCleanPreview(raw, MAX_SYNOPSIS_CHARS);
      summariesByRelPath[bookRelPath] = synopsis;

      children.push({
        kind: "file",
        title,
        bookRelPath,
        workspaceRelPath: toPosixRel(realWorkspaceRoot, entry.realPath),
        synopsis,
        order: index
      });
    });

    return children;
  };

  let tree: OutlinePresetTreeItem[] = [];
  const sourceAbs = join(realBookRoot, ...sourceDir.split("/"));
  if (existsSync(sourceAbs)) {
    try {
      if (!lstatSync(sourceAbs).isSymbolicLink() && statSync(sourceAbs).isDirectory()) {
        const realSource = realpathSync(sourceAbs);
        if (
          isStrictlyInside(realBookRoot, realSource) &&
          !hasHiddenPathSegment(toPosixRel(realBookRoot, realSource))
        ) {
          tree = scanDir(realSource, sourceDir, 0);
        }
      }
    } catch {
      tree = [];
    }
  }

  const requestedPaths = Array.isArray(options?.relPaths)
    ? options.relPaths.slice(0, MAX_BATCH_REL_PATHS)
    : [];
  for (const rawRel of requestedPaths) {
    let cleanRel: string;
    try {
      cleanRel = validateLinkedRelPath(rawRel);
    } catch {
      continue;
    }
    if (hasHiddenPathSegment(cleanRel)) continue;
    if (Object.prototype.hasOwnProperty.call(summariesByRelPath, cleanRel)) {
      continue;
    }
    const candidate = join(realBookRoot, ...cleanRel.split("/"));
    if (!existsSync(candidate)) continue;
    try {
      if (lstatSync(candidate).isSymbolicLink()) continue;
      const realTarget = realpathSync(candidate);
      if (
        !isStrictlyInside(realBookRoot, realTarget) ||
        hasHiddenPathSegment(toPosixRel(realBookRoot, realTarget)) ||
        !statSync(realTarget).isFile()
      ) {
        continue;
      }
      const raw = readPreviewPrefixUtf8(realTarget);
      summariesByRelPath[cleanRel] = extractBoardCleanPreview(raw, MAX_SYNOPSIS_CHARS);
    } catch {
      continue;
    }
  }

  return {
    sourceDir,
    tree,
    summariesByRelPath
  };
}

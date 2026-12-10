import { existsSync, mkdirSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import {
  AGENTS_FILENAME,
  BOOK_CONFIG_DIR,
  BOOK_PREFS_FILENAME,
  CREATION_LOG_FILENAME,
  DEFAULT_LOG_TEMPLATE,
  DEFAULT_MEMORY_TEMPLATE,
  MANUSCRIPT_DIR_NAME
} from "../../shared/brand";
import { compareNaturalZhNames } from "../../shared/natural-zh-sort";
import type { BookContextInfo, WorkspaceMode } from "../../shared/types";
import { createDefaultBookPrefs } from "./book-config-schema";
import { seedStarterWhiteboardIfEmpty } from "./board-starter-template";
import {
  assertSafePathInput,
  atomicWriteInsideRoot,
  isStrictlyInside,
  SandboxError
} from "./book-sandbox-fs";

const BOOK_SCAFFOLD_FOLDERS = [MANUSCRIPT_DIR_NAME, "大纲", "人物", "设定"] as const;
export const NEW_BOOK_PRESET_SUBFOLDERS = [
  "大纲/卷纲一",
  "人物/主要人物",
  "人物/次要人物",
  "设定/世界观",
  "设定/势力与设定",
  `${MANUSCRIPT_DIR_NAME}/第一卷`,
  `${MANUSCRIPT_DIR_NAME}/第二卷`
] as const;
export const NEW_BOOK_STARTER_CHAPTER_REL = `${MANUSCRIPT_DIR_NAME}/第一卷/第1章 新章节.md`;
const TEMPLATE_DIR_NAMES = new Set(["模板", "templates"]);
const INVALID_TITLE_CHARS_RE = /[<>:"/\\|?*\x00-\x1f]/;
const PLACEHOLDER_ZH_RE = /^未命名(?:\s*\d+)?$/;
const PLACEHOLDER_EN_RE = /^untitled(?:\s*\d+)?$/i;

export function isPlaceholderBookName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return true;
  return PLACEHOLDER_ZH_RE.test(trimmed) || PLACEHOLDER_EN_RE.test(trimmed);
}

export function isIgnoredVaultFolder(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith(".") || trimmed.startsWith("_")) return true;
  if (TEMPLATE_DIR_NAMES.has(trimmed.toLowerCase())) return true;
  if (isPlaceholderBookName(trimmed)) return true;
  return false;
}

export function resolveExistingDir(dirPath: string, label: string): string {
  assertSafePathInput(dirPath, label);
  if (!isAbsolute(dirPath)) {
    throw new SandboxError("INVALID_PATH", `${label}必须是绝对路径`);
  }
  const resolved = resolve(dirPath);
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
    throw new SandboxError("DIR_NOT_FOUND", `${label}不存在或不是目录: ${dirPath}`);
  }
  return realpathSync(resolved);
}

/**
 * Detects whether a workspace root is a single-book folder or a multi-book vault.
 * Single-book indicators: direct 正文/ folder, AGENTS.md, or .novel-studio/book.json.
 */
export function detectWorkspaceMode(workspaceRoot: string): WorkspaceMode {
  const realRoot = resolveExistingDir(workspaceRoot, "工作区根目录");
  const manuscriptDir = join(realRoot, MANUSCRIPT_DIR_NAME);
  if (existsSync(manuscriptDir) && statSync(manuscriptDir).isDirectory()) {
    return "single-book";
  }
  const agentsPath = join(realRoot, AGENTS_FILENAME);
  if (existsSync(agentsPath) && statSync(agentsPath).isFile()) {
    return "single-book";
  }
  const bookPrefsPath = join(realRoot, BOOK_CONFIG_DIR, BOOK_PREFS_FILENAME);
  if (existsSync(bookPrefsPath) && statSync(bookPrefsPath).isFile()) {
    return "single-book";
  }
  return "vault";
}

export function listWorkspaceBooks(workspaceRoot: string): {
  mode: WorkspaceMode;
  books: BookContextInfo[];
} {
  const realRoot = resolveExistingDir(workspaceRoot, "工作区根目录");
  const mode = detectWorkspaceMode(realRoot);

  if (mode === "single-book") {
    return {
      mode,
      books: [
        {
          id: ".",
          title: basename(realRoot) || "当前作品",
          bookRoot: realRoot,
          workspaceMode: "single-book"
        }
      ]
    };
  }

  const entries = readdirSync(realRoot, { withFileTypes: true }).sort((a, b) =>
    compareNaturalZhNames(a.name, b.name)
  );
  const books: BookContextInfo[] = [];

  for (const entry of entries) {
    if (isIgnoredVaultFolder(entry.name)) continue;
    if (entry.isSymbolicLink()) continue;
    const candidate = join(realRoot, entry.name);
    let realBook: string;
    try {
      if (!statSync(candidate).isDirectory()) continue;
      realBook = realpathSync(candidate);
    } catch {
      continue;
    }
    if (!isStrictlyInside(realRoot, realBook)) continue;

    books.push({
      id: entry.name,
      title: entry.name,
      bookRoot: realBook,
      workspaceMode: "vault"
    });
  }

  return { mode, books };
}

/**
 * Idempotently initializes a standard book folder structure without overwriting existing files.
 * Skips placeholder names such as 未命名 / Untitled and hidden/template names.
 */
export function scaffoldBookFolder(
  bookDir: string,
  bookTitle?: string,
  options?: { includePresetSubfolders?: boolean }
): { scaffolded: boolean; bookRoot: string } {
  assertSafePathInput(bookDir, "作品目录");
  if (!isAbsolute(bookDir)) {
    throw new SandboxError("INVALID_PATH", "作品目录必须是绝对路径");
  }
  const resolved = resolve(bookDir);
  if (!existsSync(resolved)) {
    mkdirSync(resolved, { recursive: true });
  }
  if (!statSync(resolved).isDirectory()) {
    throw new SandboxError("NOT_A_DIRECTORY", `作品路径不是目录: ${bookDir}`);
  }
  const realBook = realpathSync(resolved);
  const effectiveTitle = (bookTitle ?? basename(realBook)).trim();
  if (isIgnoredVaultFolder(effectiveTitle)) {
    return { scaffolded: false, bookRoot: realBook };
  }

  for (const folder of BOOK_SCAFFOLD_FOLDERS) {
    mkdirSync(join(realBook, folder), { recursive: true });
  }

  if (options?.includePresetSubfolders) {
    for (const sub of NEW_BOOK_PRESET_SUBFOLDERS) {
      mkdirSync(join(realBook, sub), { recursive: true });
    }
    const starterChapterAbs = join(realBook, NEW_BOOK_STARTER_CHAPTER_REL);
    if (!existsSync(starterChapterAbs)) {
      atomicWriteInsideRoot(realBook, starterChapterAbs, "");
    }
  }

  const agentsPath = join(realBook, AGENTS_FILENAME);
  if (!existsSync(agentsPath)) {
    atomicWriteInsideRoot(realBook, agentsPath, DEFAULT_MEMORY_TEMPLATE);
  }

  const logPath = join(realBook, CREATION_LOG_FILENAME);
  if (!existsSync(logPath)) {
    atomicWriteInsideRoot(realBook, logPath, DEFAULT_LOG_TEMPLATE);
  }

  const bookPrefsPath = join(realBook, BOOK_CONFIG_DIR, BOOK_PREFS_FILENAME);
  if (!existsSync(bookPrefsPath)) {
    const prefsJson = `${JSON.stringify(createDefaultBookPrefs(), null, 2)}\n`;
    atomicWriteInsideRoot(realBook, bookPrefsPath, prefsJson);
  }

  return { scaffolded: true, bookRoot: realBook };
}

const RESERVED_BOOK_TITLES = new Set([
  MANUSCRIPT_DIR_NAME.toLowerCase(),
  BOOK_CONFIG_DIR.toLowerCase(),
  "con",
  "prn",
  "aux",
  "nul"
]);

export function validateNewBookTitle(rawTitle: string): string {
  if (typeof rawTitle !== "string" || !rawTitle.trim() || rawTitle.includes("\0")) {
    throw new SandboxError("INVALID_BOOK_TITLE", "作品名称不能为空");
  }
  const clean = rawTitle.trim();
  if (clean === "." || clean === ".." || INVALID_TITLE_CHARS_RE.test(clean)) {
    throw new SandboxError("INVALID_BOOK_TITLE", "作品名称包含非法字符或路径分隔符");
  }
  if (
    isIgnoredVaultFolder(clean) ||
    RESERVED_BOOK_TITLES.has(clean.toLowerCase()) ||
    /^(?:com|lpt)[1-9]$/i.test(clean)
  ) {
    throw new SandboxError("INVALID_BOOK_TITLE", `作品名称不能使用保留或占位名: ${clean}`);
  }
  return clean;
}

export function createNewBook(workspaceRoot: string, rawTitle: string): BookContextInfo {
  const realRoot = resolveExistingDir(workspaceRoot, "工作区根目录");
  const mode = detectWorkspaceMode(realRoot);
  if (mode === "single-book") {
    throw new SandboxError("SINGLE_BOOK_MODE", "当前处于单书专享模式，无法在单书内部新建作品目录");
  }
  const title = validateNewBookTitle(rawTitle);
  const bookDir = resolve(realRoot, title);
  if (!isStrictlyInside(realRoot, dirnameOrSelf(bookDir, realRoot)) && dirnameCheck(bookDir, realRoot)) {
    throw new SandboxError("PATH_TRAVERSAL", "作品路径越界");
  }
  if (existsSync(bookDir)) {
    throw new SandboxError("BOOK_ALREADY_EXISTS", `作品目录已存在: ${title}`);
  }

  mkdirSync(bookDir, { recursive: false });
  const realBook = realpathSync(bookDir);
  if (!isStrictlyInside(realRoot, realBook)) {
    throw new SandboxError("PATH_TRAVERSAL", "新建作品目录越界");
  }
  scaffoldBookFolder(realBook, title, { includePresetSubfolders: true });
  seedStarterWhiteboardIfEmpty(realBook);
  return {
    id: title,
    title,
    bookRoot: realBook,
    workspaceMode: "vault"
  };
}

function dirnameOrSelf(target: string, fallback: string): string {
  const idx = Math.max(target.lastIndexOf("/"), target.lastIndexOf("\\"));
  return idx > 0 ? target.slice(0, idx) : fallback;
}

function dirnameCheck(target: string, realRoot: string): boolean {
  const parent = dirnameOrSelf(target, realRoot);
  return realpathSync(parent) !== realRoot;
}

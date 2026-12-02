import { randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { BOOK_CONFIG_DIR, MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import { countNovelNetWords } from "../../shared/markdown-clean";
import type {
  AppSettings,
  BookshelfBookEntry,
  BookshelfCatalogState
} from "../../shared/types";
import {
  assertNoSymlinkInChain,
  assertSafePathInput,
  atomicWriteInsideRoot,
  isStrictlyInside,
  SandboxError,
  walkMarkdownFiles
} from "../book/book-sandbox-fs";
import {
  detectWorkspaceMode,
  listWorkspaceBooks,
  resolveExistingDir,
  scaffoldBookFolder,
  validateNewBookTitle
} from "../book/workspace-scope";
import type { AppSettingsStore } from "./app-settings-store";

const MAX_COVER_BYTES = 5 * 1024 * 1024;
const COVER_EXTENSIONS = ["png", "jpg", "jpeg", "webp"] as const;

interface DetectedImageFormat {
  ext: "png" | "jpg" | "webp";
  mime: string;
}

function normalizeCompareKey(targetPath: string): string {
  return process.platform === "win32" ? targetPath.toLowerCase() : targetPath;
}

function sameCanonicalPath(a: string, b: string): boolean {
  return normalizeCompareKey(a) === normalizeCompareKey(b);
}

function tryCanonicalizeExistingDir(rawPath: string | null | undefined): string | null {
  if (!rawPath || !rawPath.trim()) return null;
  try {
    return resolveExistingDir(rawPath.trim(), "目录");
  } catch {
    return null;
  }
}

function tryCanonicalizeAnyPath(rawPath: string): string {
  const resolved = resolve(rawPath);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

export function computeCoverColorIndex(title: string): number {
  let hash = 2166136261;
  for (let i = 0; i < title.length; i++) {
    hash ^= title.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash % 6;
}

export function detectCoverImageFormat(buf: Buffer): DetectedImageFormat | null {
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { ext: "png", mime: "image/png" };
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: "jpg", mime: "image/jpeg" };
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return { ext: "webp", mime: "image/webp" };
  }
  return null;
}

function readBookCoverDataUrl(realBookRoot: string): string | undefined {
  const candidates: string[] = [];
  for (const ext of COVER_EXTENSIONS) {
    candidates.push(join(realBookRoot, BOOK_CONFIG_DIR, `cover.${ext}`));
  }
  for (const ext of COVER_EXTENSIONS) {
    candidates.push(join(realBookRoot, `cover.${ext}`));
  }

  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    try {
      const lst = lstatSync(candidate);
      if (lst.isSymbolicLink() || !lst.isFile()) continue;
      assertNoSymlinkInChain(realBookRoot, candidate);
      const realTarget = realpathSync(candidate);
      if (!isStrictlyInside(realBookRoot, realTarget)) continue;
      const st = statSync(realTarget);
      if (!st.isFile() || st.size <= 0 || st.size > MAX_COVER_BYTES) continue;
      const buf = readFileSync(realTarget);
      const fmt = detectCoverImageFormat(buf);
      if (!fmt) continue;
      return `data:${fmt.mime};base64,${buf.toString("base64")}`;
    } catch {
      continue;
    }
  }
  return undefined;
}

function collectBookStats(realBookRoot: string): {
  wordCount: number;
  chapterCount: number;
  updatedAt: string;
} {
  let wordCount = 0;
  let chapterCount = 0;
  let maxMtimeMs = 0;
  try {
    maxMtimeMs = statSync(realBookRoot).mtimeMs;
  } catch {
    maxMtimeMs = Date.now();
  }

  const manuscriptDir = join(realBookRoot, MANUSCRIPT_DIR_NAME);
  if (existsSync(manuscriptDir) && !lstatSync(manuscriptDir).isSymbolicLink()) {
    try {
      const realManuscript = realpathSync(manuscriptDir);
      if (isStrictlyInside(realBookRoot, realManuscript) && statSync(realManuscript).isDirectory()) {
        walkMarkdownFiles(realBookRoot, realManuscript, MANUSCRIPT_DIR_NAME, new Set(), (realFile) => {
          chapterCount += 1;
          try {
            const raw = readFileSync(realFile, "utf8");
            wordCount += countNovelNetWords(raw);
            const st = statSync(realFile);
            if (st.mtimeMs > maxMtimeMs) {
              maxMtimeMs = st.mtimeMs;
            }
          } catch {
            // ignore unreadable chapter
          }
        });
      }
    } catch {
      // ignore invalid manuscript dir
    }
  }

  return {
    wordCount,
    chapterCount,
    updatedAt: new Date(maxMtimeMs || Date.now()).toISOString()
  };
}

function resolvePrimaryVaultPath(settings: AppSettings): string | null {
  const lastReal = tryCanonicalizeExistingDir(settings.lastWorkspacePath);
  if (lastReal && detectWorkspaceMode(lastReal) === "vault") {
    return lastReal;
  }
  for (const recent of settings.recentWorkspaces) {
    if (recent.mode !== "vault") continue;
    const realRecent = tryCanonicalizeExistingDir(recent.path);
    if (realRecent && detectWorkspaceMode(realRecent) === "vault") {
      return realRecent;
    }
  }
  return null;
}

function buildBookshelfEntry(params: {
  id: string;
  title: string;
  realBookRoot: string;
  workspaceRoot: string;
  workspaceMode: "vault" | "single-book";
  source: "primary-vault" | "standalone";
}): BookshelfBookEntry {
  const stats = collectBookStats(params.realBookRoot);
  const coverDataUrl = readBookCoverDataUrl(params.realBookRoot);
  return {
    id: params.id,
    title: params.title,
    bookRoot: params.realBookRoot,
    workspaceRoot: params.workspaceRoot,
    workspaceMode: params.workspaceMode,
    source: params.source,
    wordCount: stats.wordCount,
    chapterCount: stats.chapterCount,
    updatedAt: stats.updatedAt,
    ...(coverDataUrl ? { coverDataUrl } : {}),
    coverColorIndex: computeCoverColorIndex(params.title)
  };
}

export function listBookshelfCatalog(settingsStore: AppSettingsStore): BookshelfCatalogState {
  const settings = settingsStore.load();
  const primaryVaultPath = resolvePrimaryVaultPath(settings);
  const primaryVaultName = primaryVaultPath ? basename(primaryVaultPath) || primaryVaultPath : null;

  const byKey = new Map<string, BookshelfBookEntry>();

  if (primaryVaultPath) {
    const { books } = listWorkspaceBooks(primaryVaultPath);
    for (const book of books) {
      const key = normalizeCompareKey(book.bookRoot);
      if (byKey.has(key)) continue;
      byKey.set(
        key,
        buildBookshelfEntry({
          id: book.id,
          title: book.title,
          realBookRoot: book.bookRoot,
          workspaceRoot: primaryVaultPath,
          workspaceMode: "vault",
          source: "primary-vault"
        })
      );
    }
  }

  const standaloneCandidates = [
    ...(settings.standaloneBookPaths ?? []),
    ...settings.recentWorkspaces
      .filter((r) => r.mode === "single-book")
      .map((r) => r.path)
  ];

  for (const rawPath of standaloneCandidates) {
    const realBook = tryCanonicalizeExistingDir(rawPath);
    if (!realBook) continue;
    if (detectWorkspaceMode(realBook) !== "single-book") continue;
    const key = normalizeCompareKey(realBook);
    if (byKey.has(key)) continue;
    const title = basename(realBook) || realBook;
    byKey.set(
      key,
      buildBookshelfEntry({
        id: ".",
        title,
        realBookRoot: realBook,
        workspaceRoot: realBook,
        workspaceMode: "single-book",
        source: "standalone"
      })
    );
  }

  const books = Array.from(byKey.values()).sort((a, b) => {
    const cmp = b.updatedAt.localeCompare(a.updatedAt);
    return cmp !== 0 ? cmp : a.title.localeCompare(b.title, "zh-CN");
  });

  return {
    primaryVaultPath,
    primaryVaultName,
    books
  };
}

export function setBookCoverFromFile(
  bookRoot: string,
  sourceImagePath: string
): { coverPath: string; coverDataUrl: string } {
  const realBookRoot = resolveExistingDir(bookRoot, "作品根目录");
  assertSafePathInput(sourceImagePath, "封面图片");
  if (!isAbsolute(sourceImagePath)) {
    throw new SandboxError("INVALID_PATH", "封面图片路径必须是绝对路径");
  }
  const resolvedSource = resolve(sourceImagePath);
  if (!existsSync(resolvedSource)) {
    throw new SandboxError("FILE_NOT_FOUND", `找不到封面图片: ${sourceImagePath}`);
  }
  const srcLst = lstatSync(resolvedSource);
  if (srcLst.isSymbolicLink() || !srcLst.isFile()) {
    throw new SandboxError("SYMLINK_FORBIDDEN", "封面图片必须为常规文件（禁止符号链接）");
  }
  const realSource = realpathSync(resolvedSource);
  const st = statSync(realSource);
  if (!st.isFile() || st.size <= 0) {
    throw new SandboxError("INVALID_IMAGE", "封面图片文件为空");
  }
  if (st.size > MAX_COVER_BYTES) {
    throw new SandboxError("FILE_TOO_LARGE", "封面图片大小不能超过 5MB");
  }

  const buf = readFileSync(realSource);
  const fmt = detectCoverImageFormat(buf);
  if (!fmt) {
    throw new SandboxError(
      "INVALID_IMAGE",
      "封面图片格式无效，仅支持有效的 PNG / JPEG / WEBP 图片"
    );
  }

  const configDir = join(realBookRoot, BOOK_CONFIG_DIR);
  assertNoSymlinkInChain(realBookRoot, configDir);
  mkdirSync(configDir, { recursive: true });
  assertNoSymlinkInChain(realBookRoot, configDir);
  const realConfigDir = realpathSync(configDir);
  if (!isStrictlyInside(realBookRoot, realConfigDir)) {
    throw new SandboxError("PATH_TRAVERSAL", "随书配置目录越界");
  }

  const targetAbs = join(realConfigDir, `cover.${fmt.ext}`);
  assertNoSymlinkInChain(realBookRoot, targetAbs);
  if (existsSync(targetAbs) && lstatSync(targetAbs).isSymbolicLink()) {
    throw new SandboxError("SYMLINK_FORBIDDEN", "禁止覆写符号链接封面文件");
  }
  const tmpAbs = `${targetAbs}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmpAbs, buf, { flag: "wx" });
    renameSync(tmpAbs, targetAbs);
  } finally {
    try {
      rmSync(tmpAbs, { force: true });
    } catch {
      // ignore cleanup failure
    }
  }

  for (const ext of COVER_EXTENSIONS) {
    if (ext === fmt.ext) continue;
    const staleCandidate = join(realConfigDir, `cover.${ext}`);
    if (!existsSync(staleCandidate)) continue;
    try {
      const staleLst = lstatSync(staleCandidate);
      if (staleLst.isSymbolicLink()) continue;
      assertNoSymlinkInChain(realBookRoot, staleCandidate);
      const staleReal = realpathSync(staleCandidate);
      if (isStrictlyInside(realBookRoot, staleReal)) {
        rmSync(staleReal, { force: true });
      }
    } catch {
      // ignore stale cover cleanup error after new cover is safely in place
    }
  }

  return {
    coverPath: targetAbs,
    coverDataUrl: `data:${fmt.mime};base64,${buf.toString("base64")}`
  };
}

export function clearBookCover(bookRoot: string): { cleared: boolean } {
  const realBookRoot = resolveExistingDir(bookRoot, "作品根目录");
  let cleared = false;
  for (const ext of COVER_EXTENSIONS) {
    const candidate = join(realBookRoot, BOOK_CONFIG_DIR, `cover.${ext}`);
    if (!existsSync(candidate)) continue;
    const lst = lstatSync(candidate);
    if (lst.isSymbolicLink()) {
      throw new SandboxError("SYMLINK_FORBIDDEN", "禁止操作符号链接封面文件");
    }
    assertNoSymlinkInChain(realBookRoot, candidate);
    const realTarget = realpathSync(candidate);
    if (!isStrictlyInside(realBookRoot, realTarget)) {
      throw new SandboxError("PATH_TRAVERSAL", "封面文件路径越界");
    }
    rmSync(realTarget, { force: true });
    cleared = true;
  }
  return { cleared };
}

export function setPrimaryVaultFolder(
  settingsStore: AppSettingsStore,
  vaultPath: string
): BookshelfCatalogState {
  const realVault = resolveExistingDir(vaultPath, "主书库目录");
  if (detectWorkspaceMode(realVault) === "single-book") {
    throw new SandboxError(
      "SINGLE_BOOK_MODE",
      "所选目录为单部作品目录，请使用「导入本地作品」或选择包含多部作品的总书库目录"
    );
  }
  settingsStore.recordRecentWorkspace({
    path: realVault,
    name: basename(realVault) || realVault,
    mode: "vault"
  });
  return listBookshelfCatalog(settingsStore);
}

export function createBookshelfBook(
  settingsStore: AppSettingsStore,
  payload: { title: string; parentDir?: string; coverImagePath?: string }
): {
  bookRoot: string;
  workspaceRoot: string;
  bookId: string;
  catalog: BookshelfCatalogState;
} {
  const title = validateNewBookTitle(payload.title);
  const settings = settingsStore.load();
  const primaryVaultPath = resolvePrimaryVaultPath(settings);

  const targetParent = payload.parentDir?.trim()
    ? resolveExistingDir(payload.parentDir.trim(), "目标存放目录")
    : primaryVaultPath;
  if (!targetParent) {
    throw new SandboxError("NO_PRIMARY_VAULT", "尚未设置主书库目录，请先选择存放目录或绑定主书库");
  }
  if (detectWorkspaceMode(targetParent) === "single-book") {
    throw new SandboxError("SINGLE_BOOK_MODE", "当前目录为单部作品，无法在其内部新建作品");
  }

  const bookDir = resolve(targetParent, title);
  if (existsSync(bookDir)) {
    throw new SandboxError("BOOK_ALREADY_EXISTS", `作品目录已存在: ${title}`);
  }

  mkdirSync(bookDir, { recursive: false });
  const realBook = realpathSync(bookDir);
  if (!isStrictlyInside(targetParent, realBook)) {
    throw new SandboxError("PATH_TRAVERSAL", "新建作品目录越界");
  }

  scaffoldBookFolder(realBook, title);
  const firstChapterAbs = join(realBook, MANUSCRIPT_DIR_NAME, "第一章.md");
  if (!existsSync(firstChapterAbs)) {
    atomicWriteInsideRoot(realBook, firstChapterAbs, "");
  }

  if (payload.coverImagePath?.trim()) {
    setBookCoverFromFile(realBook, payload.coverImagePath.trim());
  }

  const inPrimaryVault = Boolean(primaryVaultPath && sameCanonicalPath(targetParent, primaryVaultPath));
  if (!inPrimaryVault) {
    settingsStore.addStandaloneBookPath(realBook);
  }

  return {
    bookRoot: realBook,
    workspaceRoot: inPrimaryVault ? primaryVaultPath! : realBook,
    bookId: inPrimaryVault ? title : ".",
    catalog: listBookshelfCatalog(settingsStore)
  };
}

export function importLocalBookFolder(
  settingsStore: AppSettingsStore,
  folderPath: string
): BookshelfCatalogState {
  const realFolder = resolveExistingDir(folderPath, "本地作品目录");
  const mode = detectWorkspaceMode(realFolder);
  if (mode === "vault") {
    settingsStore.recordRecentWorkspace({
      path: realFolder,
      name: basename(realFolder) || realFolder,
      mode: "vault"
    });
  } else {
    settingsStore.addStandaloneBookPath(realFolder);
  }
  return listBookshelfCatalog(settingsStore);
}

export function removeBookFromBookshelf(
  settingsStore: AppSettingsStore,
  bookRoot: string
): BookshelfCatalogState {
  assertSafePathInput(bookRoot, "作品目录");
  const canonicalTarget = tryCanonicalizeAnyPath(bookRoot);
  const current = settingsStore.load();

  const nextStandalone = (current.standaloneBookPaths ?? []).filter((p) => {
    const canon = tryCanonicalizeAnyPath(p);
    return !sameCanonicalPath(canon, canonicalTarget) && !sameCanonicalPath(p, bookRoot);
  });

  const nextRecent = current.recentWorkspaces.filter((r) => {
    const canon = tryCanonicalizeAnyPath(r.path);
    return !sameCanonicalPath(canon, canonicalTarget) && !sameCanonicalPath(r.path, bookRoot);
  });

  const nextLast =
    current.lastWorkspacePath &&
    (sameCanonicalPath(tryCanonicalizeAnyPath(current.lastWorkspacePath), canonicalTarget) ||
      sameCanonicalPath(current.lastWorkspacePath, bookRoot))
      ? null
      : current.lastWorkspacePath;

  settingsStore.save({
    ...current,
    lastWorkspacePath: nextLast,
    recentWorkspaces: nextRecent,
    standaloneBookPaths: nextStandalone
  });

  return listBookshelfCatalog(settingsStore);
}

export function assertRegisteredBookshelfBook(
  settingsStore: AppSettingsStore,
  bookRoot: string
): string {
  const realBook = resolveExistingDir(bookRoot, "作品目录");
  const catalog = listBookshelfCatalog(settingsStore);
  const found = catalog.books.some((b) => sameCanonicalPath(b.bookRoot, realBook));
  if (!found) {
    throw new SandboxError("BOOK_NOT_FOUND", "目标目录未在当前书架中注册");
  }
  return realBook;
}

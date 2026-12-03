import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import {
  BOOK_CONFIG_DIR,
  BOOK_PREFS_FILENAME,
  MANUSCRIPT_DIR_NAME
} from "../../shared/brand";
import { countNovelNetWords } from "../../shared/markdown-clean";
import {
  DEFAULT_COVER_PRESET_IDS,
  type AppSettings,
  type BookPreferences,
  type BookshelfBookEntry,
  type BookshelfCatalogState,
  type DeleteBookshelfBookResult
} from "../../shared/types";
import { createDefaultBookPrefs, validateBookPrefs } from "../book/book-config-schema";
import { seedStarterWhiteboardIfEmpty } from "../book/board-starter-template";
import {
  assertNoSymlinkInChain,
  assertSafePathInput,
  atomicWriteInsideRoot,
  isSameOrInside,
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
const MAX_BOOK_PREFS_BYTES = 256 * 1024;
const COVER_EXTENSIONS = ["png", "jpg", "jpeg", "webp"] as const;
const VALID_COVER_PRESET_SET = new Set<string>(DEFAULT_COVER_PRESET_IDS);

function validateCoverPresetId(presetId: unknown): string {
  if (typeof presetId !== "string") {
    throw new SandboxError("INVALID_COVER_PRESET", "封面预设 ID 格式无效");
  }
  const trimmed = presetId.trim();
  if (!VALID_COVER_PRESET_SET.has(trimmed)) {
    throw new SandboxError("INVALID_COVER_PRESET", "封面预设 ID 格式无效");
  }
  return trimmed;
}

function readBookCoverPresetId(realBookRoot: string): string | undefined {
  const prefsPath = join(realBookRoot, BOOK_CONFIG_DIR, BOOK_PREFS_FILENAME);
  if (!existsSync(prefsPath)) return undefined;
  try {
    const lst = lstatSync(prefsPath);
    if (lst.isSymbolicLink() || !lst.isFile()) return undefined;
    assertNoSymlinkInChain(realBookRoot, prefsPath);
    const realTarget = realpathSync(prefsPath);
    if (!isStrictlyInside(realBookRoot, realTarget)) return undefined;
    const st = statSync(realTarget);
    if (!st.isFile() || st.size <= 0 || st.size > MAX_BOOK_PREFS_BYTES) return undefined;
    const parsed = JSON.parse(readFileSync(realTarget, "utf8")) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    if (typeof parsed.coverPresetId !== "string") return undefined;
    const trimmed = parsed.coverPresetId.trim();
    return VALID_COVER_PRESET_SET.has(trimmed) ? trimmed : undefined;
  } catch {
    return undefined;
  }
}

function writeBookCoverPreset(realBookRoot: string, presetId: string): void {
  const validPresetId = validateCoverPresetId(presetId);
  const prefsPath = join(realBookRoot, BOOK_CONFIG_DIR, BOOK_PREFS_FILENAME);
  assertNoSymlinkInChain(realBookRoot, prefsPath);

  let basePrefs: BookPreferences = createDefaultBookPrefs();
  if (existsSync(prefsPath)) {
    const lst = lstatSync(prefsPath);
    if (lst.isSymbolicLink() || !lst.isFile()) {
      throw new SandboxError("SYMLINK_FORBIDDEN", "禁止操作符号链接配置文件");
    }
    const realTarget = realpathSync(prefsPath);
    if (!isStrictlyInside(realBookRoot, realTarget)) {
      throw new SandboxError("PATH_TRAVERSAL", "book.json 路径越界");
    }
    try {
      const parsed = JSON.parse(readFileSync(realTarget, "utf8")) as unknown;
      basePrefs = validateBookPrefs(parsed);
    } catch {
      basePrefs = createDefaultBookPrefs();
    }
  }

  const nextPrefs = validateBookPrefs({
    ...basePrefs,
    version: 1,
    coverPresetId: validPresetId
  });
  atomicWriteInsideRoot(realBookRoot, prefsPath, `${JSON.stringify(nextPrefs, null, 2)}\n`);
}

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
    buf.length >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a &&
    buf.subarray(12, 16).toString("ascii") === "IHDR"
  ) {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width > 0 && height > 0 && width <= 16_384 && height <= 16_384) {
      return { ext: "png", mime: "image/png" };
    }
    return null;
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    // Verify JPEG contains a valid SOF frame marker with positive dimensions
    let offset = 2;
    while (offset + 4 < buf.length) {
      if (buf[offset] !== 0xff) break;
      while (offset < buf.length && buf[offset] === 0xff) offset += 1;
      if (offset >= buf.length) break;
      const marker = buf[offset];
      offset += 1;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue;
      }
      if (marker === 0xd9 || marker === 0xda) break;
      if (offset + 2 > buf.length) break;
      const segLen = buf.readUInt16BE(offset);
      if (segLen < 2 || offset + segLen > buf.length) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && segLen >= 7 && offset + 7 <= buf.length) {
        const height = buf.readUInt16BE(offset + 3);
        const width = buf.readUInt16BE(offset + 5);
        if (width > 0 && height > 0 && width <= 16_384 && height <= 16_384) {
          return { ext: "jpg", mime: "image/jpeg" };
        }
        return null;
      }
      offset += segLen;
    }
    return null;
  }
  if (
    buf.length >= 20 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    const chunk = buf.subarray(12, 16).toString("ascii");
    if (chunk === "VP8 " && buf.length >= 30) {
      const width = buf.readUInt16LE(26) & 0x3fff;
      const height = buf.readUInt16LE(28) & 0x3fff;
      if (width > 0 && height > 0) return { ext: "webp", mime: "image/webp" };
      return null;
    }
    if (chunk === "VP8L" && buf.length >= 25 && buf[20] === 0x2f) {
      const bits = buf.readUInt32LE(21);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      if (width > 0 && height > 0) return { ext: "webp", mime: "image/webp" };
      return null;
    }
    if (chunk === "VP8X" && buf.length >= 30) {
      const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
      if (width > 0 && height > 0) return { ext: "webp", mime: "image/webp" };
      return null;
    }
    return null;
  }
  return null;
}

function readBoundedFile(filePath: string, maxBytes: number): Buffer {
  const fd = openSync(filePath, "r");
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size <= 0) {
      throw new SandboxError("INVALID_IMAGE", "封面图片文件为空");
    }
    if (st.size > maxBytes) {
      throw new SandboxError("FILE_TOO_LARGE", "封面图片大小不能超过 5MB");
    }
    const chunks: Buffer[] = [];
    let total = 0;
    const chunkBuf = Buffer.allocUnsafe(64 * 1024);
    while (true) {
      const bytesRead = readSync(fd, chunkBuf, 0, chunkBuf.length, null);
      if (bytesRead <= 0) break;
      total += bytesRead;
      if (total > maxBytes) {
        throw new SandboxError("FILE_TOO_LARGE", "封面图片大小不能超过 5MB");
      }
      chunks.push(Buffer.from(chunkBuf.subarray(0, bytesRead)));
    }
    if (total <= 0) {
      throw new SandboxError("INVALID_IMAGE", "封面图片文件为空");
    }
    return Buffer.concat(chunks, total);
  } finally {
    closeSync(fd);
  }
}

function readAndValidateCoverImage(sourceImagePath: string): {
  buf: Buffer;
  fmt: DetectedImageFormat;
} {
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
  const realParent = realpathSync(dirname(resolvedSource));
  const realSource = realpathSync(resolvedSource);
  if (dirname(realSource) !== realParent) {
    throw new SandboxError("SYMLINK_FORBIDDEN", "封面图片路径包含非法符号链接");
  }
  const buf = readBoundedFile(realSource, MAX_COVER_BYTES);
  const fmt = detectCoverImageFormat(buf);
  if (!fmt) {
    throw new SandboxError(
      "INVALID_IMAGE",
      "封面图片格式无效或已损坏，仅支持有效的 PNG / JPEG / WEBP 图片"
    );
  }
  return { buf, fmt };
}

function assertNotInsideProtectedBookTree(realTargetParent: string): void {
  let cursor = realTargetParent;
  for (let depth = 0; depth < 64; depth++) {
    const seg = basename(cursor);
    if (
      seg.toLowerCase() === MANUSCRIPT_DIR_NAME.toLowerCase() ||
      seg.toLowerCase() === BOOK_CONFIG_DIR.toLowerCase()
    ) {
      throw new SandboxError(
        "FORBIDDEN_BOOK_PARENT",
        "不能在正文目录或作品内部配置目录中新建作品"
      );
    }
    if (detectWorkspaceMode(cursor) === "single-book") {
      throw new SandboxError(
        "SINGLE_BOOK_MODE",
        "目标目录位于已有作品内部，无法在单部作品内部嵌套新建作品"
      );
    }
    const parent = dirname(cursor);
    if (!parent || parent === cursor) break;
    cursor = parent;
  }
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
  const explicitReal = tryCanonicalizeExistingDir(settings.primaryVaultPath);
  if (explicitReal && detectWorkspaceMode(explicitReal) === "vault") {
    return explicitReal;
  }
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
  const coverPresetId = readBookCoverPresetId(params.realBookRoot);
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
    ...(coverPresetId ? { coverPresetId } : {}),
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

function writeValidatedCoverToBook(
  realBookRoot: string,
  cover: { buf: Buffer; fmt: DetectedImageFormat }
): { coverPath: string; coverDataUrl: string } {
  const { buf, fmt } = cover;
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

export function setBookCoverFromFile(
  bookRoot: string,
  sourceImagePath: string
): { coverPath: string; coverDataUrl: string } {
  const realBookRoot = resolveExistingDir(bookRoot, "作品根目录");
  const cover = readAndValidateCoverImage(sourceImagePath);
  return writeValidatedCoverToBook(realBookRoot, cover);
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

export function setBookCoverPreset(bookRoot: string, presetId: string): void {
  const validPresetId = validateCoverPresetId(presetId);
  const realBookRoot = resolveExistingDir(bookRoot, "作品根目录");
  // Commit authoritative preset selection in book.json BEFORE deleting any custom cover file
  // so a write error or read-only config never destroys the user's existing custom cover.
  writeBookCoverPreset(realBookRoot, validPresetId);
  clearBookCover(realBookRoot);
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
  settingsStore.update({ primaryVaultPath: realVault });
  settingsStore.recordRecentWorkspace({
    path: realVault,
    name: basename(realVault) || realVault,
    mode: "vault"
  });
  return listBookshelfCatalog(settingsStore);
}

export function createBookshelfBook(
  settingsStore: AppSettingsStore,
  payload: {
    title: string;
    parentDir?: string;
    coverImagePath?: string;
    coverPresetId?: string;
  }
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
  assertNotInsideProtectedBookTree(targetParent);

  // Pre-validate cover image and preset ID before creating any files on disk
  const validatedCover = payload.coverImagePath?.trim()
    ? readAndValidateCoverImage(payload.coverImagePath.trim())
    : null;
  const validatedPresetId =
    payload.coverPresetId !== undefined && payload.coverPresetId.trim() !== ""
      ? validateCoverPresetId(payload.coverPresetId)
      : undefined;

  const bookDir = resolve(targetParent, title);
  if (existsSync(bookDir)) {
    throw new SandboxError("BOOK_ALREADY_EXISTS", `作品目录已存在: ${title}`);
  }

  mkdirSync(bookDir, { recursive: false });
  let realBook: string;
  try {
    realBook = realpathSync(bookDir);
    if (!isStrictlyInside(targetParent, realBook)) {
      throw new SandboxError("PATH_TRAVERSAL", "新建作品目录越界");
    }

    scaffoldBookFolder(realBook, title, { includePresetSubfolders: true });
    seedStarterWhiteboardIfEmpty(realBook);

    if (validatedPresetId) {
      writeBookCoverPreset(realBook, validatedPresetId);
    }
    if (validatedCover) {
      writeValidatedCoverToBook(realBook, validatedCover);
    }
  } catch (err) {
    try {
      rmSync(bookDir, { recursive: true, force: true });
    } catch {
      // ignore rollback cleanup failure
    }
    throw err;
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

  const matchesTarget = (raw: string) => {
    const canon = tryCanonicalizeAnyPath(raw);
    return sameCanonicalPath(canon, canonicalTarget) || sameCanonicalPath(raw, bookRoot);
  };

  const wasListed =
    (current.standaloneBookPaths ?? []).some(matchesTarget) ||
    current.recentWorkspaces.some((r) => matchesTarget(r.path)) ||
    Boolean(current.lastWorkspacePath && matchesTarget(current.lastWorkspacePath));
  if (!wasListed) {
    throw new SandboxError("BOOK_NOT_FOUND", "目标目录未在书架记录中，无法移除");
  }

  const nextStandalone = (current.standaloneBookPaths ?? []).filter((p) => !matchesTarget(p));
  const nextRecent = current.recentWorkspaces.filter((r) => !matchesTarget(r.path));
  const nextLast =
    current.lastWorkspacePath && matchesTarget(current.lastWorkspacePath)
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

export interface DeleteBookValidationOptions {
  expectedTitle?: string;
  requireTitleConfirmation?: boolean;
  protectedPaths?: readonly string[];
}

function assertNotProtectedDeleteTarget(
  realBookRoot: string,
  settingsStore: AppSettingsStore,
  primaryVaultPath: string | null,
  extraProtectedPaths?: readonly string[]
): void {
  if (dirname(realBookRoot) === realBookRoot) {
    throw new SandboxError("FORBIDDEN_BOOK_DELETE", "严禁删除系统根目录");
  }

  // Protected anchors: deleting the anchor itself OR any ancestor containing it is forbidden.
  const ancestorProtected: Array<{ path: string; label: string }> = [
    { path: homedir(), label: "用户主目录" },
    { path: tmpdir(), label: "系统临时根目录" },
    { path: dirname(settingsStore.settingsPath), label: "应用配置数据目录" }
  ];
  if (primaryVaultPath) {
    ancestorProtected.push({ path: primaryVaultPath, label: "主书库根目录" });
  }
  for (const extra of extraProtectedPaths ?? []) {
    if (typeof extra === "string" && extra.trim()) {
      ancestorProtected.push({ path: extra.trim(), label: "受保护应用目录" });
    }
  }
  for (const item of ancestorProtected) {
    const canon = tryCanonicalizeExistingDir(item.path) ?? tryCanonicalizeAnyPath(item.path);
    if (canon && isSameOrInside(realBookRoot, canon)) {
      throw new SandboxError("FORBIDDEN_BOOK_DELETE", `严禁删除${item.label}或其父目录`);
    }
  }

  // Protected OS/system trees: deleting the root itself or any path inside core OS dirs is forbidden.
  const strictOsRoots =
    process.platform === "win32"
      ? [
          process.env["SystemRoot"] || "C:\\Windows",
          process.env["ProgramFiles"] || "C:\\Program Files",
          process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
          process.env["ProgramData"] || "C:\\ProgramData"
        ]
      : [
          "/usr",
          "/etc",
          "/bin",
          "/sbin",
          "/lib",
          "/lib64",
          "/boot",
          "/dev",
          "/proc",
          "/sys",
          "/System",
          "/Library",
          "/Applications"
        ];
  for (const osRoot of strictOsRoots) {
    const canon = tryCanonicalizeExistingDir(osRoot) ?? resolve(osRoot);
    if (isSameOrInside(canon, realBookRoot) || isSameOrInside(realBookRoot, canon)) {
      throw new SandboxError("FORBIDDEN_BOOK_DELETE", "严禁删除操作系统受保护目录");
    }
  }

  if (process.platform !== "win32") {
    const exactOnlySystemDirs = ["/var", "/opt", "/tmp", "/home", "/Users", "/Volumes", "/mnt", "/media"];
    for (const sysDir of exactOnlySystemDirs) {
      const canon = tryCanonicalizeExistingDir(sysDir) ?? resolve(sysDir);
      if (sameCanonicalPath(realBookRoot, canon)) {
        throw new SandboxError("FORBIDDEN_BOOK_DELETE", "严禁删除系统顶层目录");
      }
    }
  }
}

export function validateDeletableBookshelfBook(
  settingsStore: AppSettingsStore,
  bookRoot: string,
  options?: DeleteBookValidationOptions
): {
  realBookRoot: string;
  resolvedInputPath: string;
  dirIdentity: string;
  matchedEntry: BookshelfBookEntry;
  catalog: BookshelfCatalogState;
} {
  assertSafePathInput(bookRoot, "作品目录");
  if (!isAbsolute(bookRoot)) {
    throw new SandboxError("INVALID_PATH", "作品目录必须是绝对路径");
  }
  const resolved = resolve(bookRoot);
  if (!existsSync(resolved)) {
    throw new SandboxError("DIR_NOT_FOUND", `作品目录不存在: ${bookRoot}`);
  }
  const lst = lstatSync(resolved);
  if (lst.isSymbolicLink()) {
    throw new SandboxError("SYMLINK_FORBIDDEN", "禁止通过符号链接删除作品目录");
  }
  if (!lst.isDirectory()) {
    throw new SandboxError("NOT_A_DIRECTORY", `作品路径不是目录: ${bookRoot}`);
  }

  const realBookRoot = realpathSync(resolved);
  const catalog = listBookshelfCatalog(settingsStore);
  assertNotProtectedDeleteTarget(
    realBookRoot,
    settingsStore,
    catalog.primaryVaultPath,
    options?.protectedPaths
  );

  const matchedEntry = catalog.books.find((b) => sameCanonicalPath(b.bookRoot, realBookRoot));
  if (!matchedEntry) {
    throw new SandboxError("BOOK_NOT_FOUND", "目标目录未在当前书架中注册，已拒绝删除");
  }

  if (matchedEntry.source === "primary-vault") {
    if (
      !catalog.primaryVaultPath ||
      !isStrictlyInside(catalog.primaryVaultPath, realBookRoot) ||
      !sameCanonicalPath(dirname(realBookRoot), catalog.primaryVaultPath)
    ) {
      throw new SandboxError("PATH_TRAVERSAL", "目标作品路径超出主书库一级子目录边界");
    }
  } else if (detectWorkspaceMode(realBookRoot) !== "single-book") {
    throw new SandboxError("FORBIDDEN_BOOK_DELETE", "目标目录不是有效的独立作品目录");
  }

  if (
    matchedEntry.wordCount > 0 &&
    (options?.requireTitleConfirmation || options?.expectedTitle !== undefined)
  ) {
    const provided = typeof options?.expectedTitle === "string" ? options.expectedTitle.trim() : "";
    if (!provided || provided !== matchedEntry.title) {
      throw new SandboxError(
        "TITLE_CONFIRMATION_MISMATCH",
        `作品包含 ${matchedEntry.wordCount} 字正文，必须输入完整书名「${matchedEntry.title}」确认后才能移入回收站`
      );
    }
  }

  const dirIdentity = `${lst.dev}:${lst.ino}`;
  return {
    realBookRoot,
    resolvedInputPath: resolved,
    dirIdentity,
    matchedEntry,
    catalog
  };
}

async function defaultTrashItem(targetPath: string): Promise<void> {
  const electron = await import("electron");
  if (!electron?.shell?.trashItem) {
    throw new SandboxError("TRASH_UNAVAILABLE", "系统回收站接口不可用");
  }
  await electron.shell.trashItem(targetPath);
}

export async function deleteBook(
  settingsStore: AppSettingsStore,
  bookRoot: string,
  trashItemImpl?: (targetPath: string) => Promise<void>,
  options?: DeleteBookValidationOptions
): Promise<DeleteBookshelfBookResult> {
  const { realBookRoot, resolvedInputPath, dirIdentity } = validateDeletableBookshelfBook(
    settingsStore,
    bookRoot,
    options
  );
  const trashFn = trashItemImpl ?? defaultTrashItem;

  // Re-verify target directory identity right before invoking OS trash (TOCTOU symlink/swap guard).
  const reStat = lstatSync(resolvedInputPath);
  if (reStat.isSymbolicLink() || !reStat.isDirectory()) {
    throw new SandboxError("SYMLINK_FORBIDDEN", "目标目录在删除前发生变更，已中止操作");
  }
  const reReal = realpathSync(resolvedInputPath);
  if (!sameCanonicalPath(reReal, realBookRoot) || `${reStat.dev}:${reStat.ino}` !== dirIdentity) {
    throw new SandboxError("DIR_IDENTITY_CHANGED", "目标目录身份在删除前发生变化，已中止操作");
  }

  // Move to OS trash/recycle bin only; never silently fall back to irreversible rmSync.
  await trashFn(realBookRoot);

  const current = settingsStore.load();
  const matchesTarget = (raw: string) => {
    const canon = tryCanonicalizeAnyPath(raw);
    return sameCanonicalPath(canon, realBookRoot) || sameCanonicalPath(raw, bookRoot);
  };

  const nextStandalone = (current.standaloneBookPaths ?? []).filter((p) => !matchesTarget(p));
  const nextRecent = current.recentWorkspaces.filter((r) => !matchesTarget(r.path));
  const nextLast =
    current.lastWorkspacePath && matchesTarget(current.lastWorkspacePath)
      ? null
      : current.lastWorkspacePath;

  if (
    nextStandalone.length !== (current.standaloneBookPaths ?? []).length ||
    nextRecent.length !== current.recentWorkspaces.length ||
    nextLast !== current.lastWorkspacePath
  ) {
    settingsStore.save({
      ...current,
      lastWorkspacePath: nextLast,
      recentWorkspaces: nextRecent,
      standaloneBookPaths: nextStandalone
    });
  }

  return {
    deleted: true,
    trashedPath: realBookRoot,
    catalog: listBookshelfCatalog(settingsStore)
  };
}

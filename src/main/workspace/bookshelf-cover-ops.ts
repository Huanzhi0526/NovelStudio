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
import { dirname, isAbsolute, join, resolve } from "node:path";
import { BOOK_CONFIG_DIR, BOOK_PREFS_FILENAME } from "../../shared/brand";
import { DEFAULT_COVER_PRESET_IDS, type BookPreferences } from "../../shared/types";
import { createDefaultBookPrefs, validateBookPrefs } from "../book/book-config-schema";
import {
  assertNoSymlinkInChain,
  assertSafePathInput,
  atomicWriteInsideRoot,
  isStrictlyInside,
  SandboxError
} from "../book/book-sandbox-fs";
import { resolveExistingDir } from "../book/workspace-scope";

const MAX_COVER_BYTES = 5 * 1024 * 1024;
const MAX_BOOK_PREFS_BYTES = 256 * 1024;
const COVER_EXTENSIONS = ["png", "jpg", "jpeg", "webp"] as const;
const VALID_COVER_PRESET_SET = new Set<string>(DEFAULT_COVER_PRESET_IDS);

export interface DetectedImageFormat {
  ext: "png" | "jpg" | "webp";
  mime: string;
}

export function validateCoverPresetId(presetId: unknown): string {
  if (typeof presetId !== "string") {
    throw new SandboxError("INVALID_COVER_PRESET", "封面预设 ID 格式无效");
  }
  const trimmed = presetId.trim();
  if (!VALID_COVER_PRESET_SET.has(trimmed)) {
    throw new SandboxError("INVALID_COVER_PRESET", "封面预设 ID 格式无效");
  }
  return trimmed;
}

export function readBookCoverPresetId(realBookRoot: string): string | undefined {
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

export function writeBookCoverPreset(realBookRoot: string, presetId: string): void {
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
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new SandboxError(
        "INVALID_BOOK_CONFIG",
        `作品配置文件 book.json 解析失败，已阻止覆盖以保护原有偏好设置：${detail}`
      );
    }
  }

  const nextPrefs = validateBookPrefs({
    ...basePrefs,
    version: 1,
    coverPresetId: validPresetId
  });
  atomicWriteInsideRoot(realBookRoot, prefsPath, `${JSON.stringify(nextPrefs, null, 2)}\n`);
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

export function readAndValidateCoverImage(sourceImagePath: string): {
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

export function readBookCoverDataUrl(realBookRoot: string): string | undefined {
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

export function writeValidatedCoverToBook(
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
  writeBookCoverPreset(realBookRoot, validPresetId);
  clearBookCover(realBookRoot);
}

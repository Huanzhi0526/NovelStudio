import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  copyFileSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  writeFileSync
} from "node:fs";
import { isAbsolute, join } from "node:path";
import { gunzipSync, gzipSync, inflateRawSync } from "node:zlib";
import { MAX_UPDATE_INSTALLER_BYTES } from "./update-url-security";

export const MAX_BLOCKMAP_COMPRESSED_BYTES = 16 * 1024 * 1024;
export const MAX_BLOCKMAP_DECOMPRESSED_BYTES = 32 * 1024 * 1024;
export const MAX_SINGLE_RANGE_CHUNK_BYTES = 4 * 1024 * 1024;
const MAX_BLOCKMAP_BLOCKS = 200_000;

export interface BlockMapFileEntry {
  name: string;
  offset: number;
  checksums: string[];
  sizes: number[];
}

export interface ParsedBlockMapV2 {
  version: "2";
  files: BlockMapFileEntry[];
}

export type BlockCopyOrDownloadOp =
  | { kind: "copy"; oldStart: number; length: number }
  | { kind: "download"; newStart: number; length: number };

export interface CachedBaseArtifact {
  oldFilePath: string;
  oldBlockMap: ParsedBlockMapV2;
}

export function verifyBlockmapSha256(buf: Buffer, expectedHex: string, expectedSize: number): void {
  if (buf.byteLength !== expectedSize) {
    throw new Error(`blockmap 体积不匹配（期望 ${expectedSize}，实际 ${buf.byteLength}）`);
  }
  const actual = createHash("sha256").update(buf).digest();
  const expected = Buffer.from(expectedHex.trim().toLowerCase(), "hex");
  if (expected.length !== 32 || !timingSafeEqual(actual, expected)) {
    throw new Error("blockmap SHA-256 校验失败");
  }
}

function validateParsedBlockMapJson(rawText: string): ParsedBlockMapV2 {
  const parsed = JSON.parse(rawText) as Partial<ParsedBlockMapV2>;
  if (!parsed || parsed.version !== "2" || !Array.isArray(parsed.files) || parsed.files.length === 0) {
    throw new Error("blockmap 格式不受支持（仅支持 version 2）");
  }
  const files: BlockMapFileEntry[] = [];
  for (const rawFile of parsed.files) {
    if (!rawFile || typeof rawFile !== "object") throw new Error("blockmap files 项无效");
    const { name, offset, checksums, sizes } = rawFile as Partial<BlockMapFileEntry>;
    if (
      typeof name !== "string" ||
      !name ||
      typeof offset !== "number" ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Array.isArray(checksums) ||
      !Array.isArray(sizes) ||
      checksums.length === 0 ||
      checksums.length !== sizes.length ||
      checksums.length > MAX_BLOCKMAP_BLOCKS
    ) {
      throw new Error("blockmap 块元数据无效");
    }
    for (let i = 0; i < sizes.length; i++) {
      if (typeof checksums[i] !== "string" || !checksums[i] || !Number.isSafeInteger(sizes[i]) || sizes[i] <= 0) {
        throw new Error("blockmap 存在非法块大小或校验值");
      }
    }
    files.push({ name, offset, checksums, sizes });
  }
  return { version: "2", files };
}

export function parseCompressedBlockMap(compressed: Buffer): ParsedBlockMapV2 {
  if (compressed.byteLength === 0 || compressed.byteLength > MAX_BLOCKMAP_COMPRESSED_BYTES) {
    throw new Error("blockmap 压缩体积非法或超出安全上限");
  }
  const decompressed = gunzipSync(compressed, { maxOutputLength: MAX_BLOCKMAP_DECOMPRESSED_BYTES });
  return validateParsedBlockMapJson(decompressed.toString("utf8"));
}

export function parseRawDeflateBlockMap(rawDeflate: Buffer): ParsedBlockMapV2 {
  if (rawDeflate.byteLength === 0 || rawDeflate.byteLength > MAX_BLOCKMAP_COMPRESSED_BYTES) {
    throw new Error("内嵌 blockmap 压缩体积非法或超出安全上限");
  }
  const decompressed = inflateRawSync(rawDeflate, { maxOutputLength: MAX_BLOCKMAP_DECOMPRESSED_BYTES });
  return validateParsedBlockMapJson(decompressed.toString("utf8"));
}

/**
 * Extracts and validates the trailing raw-deflate embedded blockmap from an AppImage binary
 * (electron-builder format: `<rawDeflateBlockmap><4-byte uint32BE size>` at EOF).
 */
export function readEmbeddedAppImageBlockMap(filePath: string): {
  blockMap: ParsedBlockMapV2;
  gzippedBytes: Buffer;
} | null {
  const openFlags = fsConstants.O_RDONLY | (typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0);
  let fd: number | null = null;
  try {
    fd = openSync(filePath, openFlags);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size <= 8 || st.size > MAX_UPDATE_INSTALLER_BYTES) return null;
    const lenBuf = Buffer.allocUnsafe(4);
    if (readSync(fd, lenBuf, 0, 4, st.size - 4) !== 4) return null;
    const bmSize = lenBuf.readUInt32BE(0);
    if (bmSize <= 0 || bmSize > MAX_BLOCKMAP_COMPRESSED_BYTES || bmSize + 4 >= st.size) return null;
    const rawBm = Buffer.allocUnsafe(bmSize);
    if (readSync(fd, rawBm, 0, bmSize, st.size - 4 - bmSize) !== bmSize) return null;
    const decompressed = inflateRawSync(rawBm, { maxOutputLength: MAX_BLOCKMAP_DECOMPRESSED_BYTES });
    const blockMap = validateParsedBlockMapJson(decompressed.toString("utf8"));
    return { blockMap, gzippedBytes: gzipSync(decompressed) };
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}

/**
 * Computes contiguous COPY (from old artifact) and DOWNLOAD (HTTP Range) operations
 * covering every byte `[0, targetPayloadSize)` of the target installer.
 */
export function computeBlockMapOperations(
  oldMap: ParsedBlockMapV2,
  newMap: ParsedBlockMapV2,
  oldFileSize: number,
  targetPayloadSize: number
): { operations: BlockCopyOrDownloadOp[]; downloadBytes: number; copyBytes: number } {
  if (targetPayloadSize <= 0 || targetPayloadSize > MAX_UPDATE_INSTALLER_BYTES) {
    throw new Error("目标安装包体积超出安全上限");
  }
  const newEntry = newMap.files[0];
  const oldEntry = oldMap.files.find((f) => f.name === newEntry.name) ?? oldMap.files[0];
  if (!oldEntry) throw new Error("旧版 blockmap 缺少文件条目");

  const oldIndex = new Map<string, { offset: number; size: number }>();
  let oldCursor = oldEntry.offset;
  for (let i = 0; i < oldEntry.checksums.length; i++) {
    const size = oldEntry.sizes[i];
    if (oldCursor + size <= oldFileSize && !oldIndex.has(oldEntry.checksums[i])) {
      oldIndex.set(oldEntry.checksums[i], { offset: oldCursor, size });
    }
    oldCursor += size;
  }

  const rawOps: BlockCopyOrDownloadOp[] = [];
  const pushOp = (op: BlockCopyOrDownloadOp) => {
    const prev = rawOps[rawOps.length - 1];
    if (op.kind === "copy") {
      if (prev && prev.kind === "copy" && prev.oldStart + prev.length === op.oldStart) {
        prev.length += op.length;
        return;
      }
      rawOps.push({ ...op });
      return;
    }
    if (
      prev &&
      prev.kind === "download" &&
      prev.newStart + prev.length === op.newStart &&
      prev.length + op.length <= MAX_SINGLE_RANGE_CHUNK_BYTES
    ) {
      prev.length += op.length;
      return;
    }
    let rem = op.length;
    let curStart = op.newStart;
    while (rem > 0) {
      const slice = Math.min(rem, MAX_SINGLE_RANGE_CHUNK_BYTES);
      rawOps.push({ kind: "download", newStart: curStart, length: slice });
      curStart += slice;
      rem -= slice;
    }
  };

  if (newEntry.offset > 0) {
    pushOp({ kind: "download", newStart: 0, length: newEntry.offset });
  }

  let newCursor = newEntry.offset;
  for (let i = 0; i < newEntry.checksums.length; i++) {
    const size = newEntry.sizes[i];
    const match = oldIndex.get(newEntry.checksums[i]);
    if (match && match.size === size) {
      pushOp({ kind: "copy", oldStart: match.offset, length: size });
    } else {
      pushOp({ kind: "download", newStart: newCursor, length: size });
    }
    newCursor += size;
  }

  if (newCursor > targetPayloadSize) {
    throw new Error("新 blockmap 映射总长度超过目标安装包体积");
  }
  if (newCursor < targetPayloadSize) {
    pushOp({ kind: "download", newStart: newCursor, length: targetPayloadSize - newCursor });
  }

  let downloadBytes = 0;
  let copyBytes = 0;
  for (const op of rawOps) {
    if (op.kind === "download") downloadBytes += op.length;
    else copyBytes += op.length;
  }
  if (downloadBytes + copyBytes !== targetPayloadSize) {
    throw new Error("blockmap 差分计划总字节数校验不一致");
  }
  return { operations: rawOps, downloadBytes, copyBytes };
}

function readRegularBoundedFile(filePath: string, maxBytes: number): Buffer | null {
  if (!existsSync(filePath)) return null;
  const lst = lstatSync(filePath);
  if (lst.isSymbolicLink() || !lst.isFile() || lst.size <= 0 || lst.size > maxBytes) return null;
  return readFileSync(realpathSync(filePath));
}

export function persistDifferentialBaseCache(
  pendingDir: string,
  platform: NodeJS.Platform,
  verifiedInstallerPath: string,
  gzippedBlockmapBytes: Buffer
): void {
  try {
    mkdirSync(pendingDir, { recursive: true });
    const bmTmp = join(pendingDir, `current.blockmap.${randomUUID()}.tmp`);
    writeFileSync(bmTmp, gzippedBlockmapBytes, { flag: "wx" });
    renameSync(bmTmp, join(pendingDir, "current.blockmap"));
    if (platform === "win32") {
      const binTmp = join(pendingDir, `current-installer.bin.${randomUUID()}.tmp`);
      copyFileSync(verifiedInstallerPath, binTmp, fsConstants.COPYFILE_EXCL);
      renameSync(binTmp, join(pendingDir, "current-installer.bin"));
    }
  } catch {
    // Non-fatal: cache miss on next upgrade cleanly falls back to full verified download
  }
}

/**
 * Resolves a local non-symlink base installer and its matching `.blockmap` from
 * `<userData>/pending-updates/` or (on Linux) directly from the running `$APPIMAGE` embedded footer.
 */
export function resolveLocalDifferentialBase(params: {
  userDataDir: string;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
}): CachedBaseArtifact | null {
  const pendingDir = join(params.userDataDir, "pending-updates");
  let candidateOldFile: string | null = null;
  if (params.platform === "linux" && params.env["APPIMAGE"] && isAbsolute(params.env["APPIMAGE"])) {
    candidateOldFile = params.env["APPIMAGE"];
  } else {
    candidateOldFile = join(pendingDir, "current-installer.bin");
  }

  if (!candidateOldFile || !existsSync(candidateOldFile)) return null;
  const lst = lstatSync(candidateOldFile);
  if (lst.isSymbolicLink() || !lst.isFile() || lst.size <= 0 || lst.size > MAX_UPDATE_INSTALLER_BYTES) {
    return null;
  }
  const realOldFile = realpathSync(candidateOldFile);

  const blockmapPath = join(pendingDir, "current.blockmap");
  const bmBuf = readRegularBoundedFile(blockmapPath, MAX_BLOCKMAP_COMPRESSED_BYTES);
  if (bmBuf) {
    try {
      return { oldFilePath: realOldFile, oldBlockMap: parseCompressedBlockMap(bmBuf) };
    } catch {
      // fall through to embedded check on Linux
    }
  }

  if (params.platform === "linux") {
    const embedded = readEmbeddedAppImageBlockMap(realOldFile);
    if (embedded) {
      return { oldFilePath: realOldFile, oldBlockMap: embedded.blockMap };
    }
  }

  return null;
}

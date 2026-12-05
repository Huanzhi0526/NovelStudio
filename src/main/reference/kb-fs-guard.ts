import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  statSync
} from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import type { KbConnectorConfig } from "../../shared/types";
import { assertNoSymlinkInChain, isSameOrInside, isStrictlyInside } from "../book/book-sandbox-fs";
import { MAX_REFERENCE_FILE_BYTES } from "./txt-epub-importer";

export const SQLITE_FILE_EXTS = new Set([".sqlite", ".db", ".sqlite3"]);

export const SKIP_DIR_NAMES = new Set([
  "node_modules",
  "__macosx",
  ".git",
  ".obsidian",
  ".trash"
]);

export function sameResolvedPath(a: string, b: string): boolean {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export function resolveCanonicalPath(rawPath: string): string {
  try {
    return realpathSync(resolve(rawPath));
  } catch {
    return resolve(rawPath);
  }
}

export function hasHiddenOrSkippedSegment(relPath: string): boolean {
  const parts = relPath.split(/[\\/]+/).filter(Boolean);
  for (const part of parts) {
    if (part === "." || part === ".." || part.startsWith(".")) return true;
    if (SKIP_DIR_NAMES.has(part.toLowerCase())) return true;
  }
  return false;
}

/**
 * Computes a stable `<dev>:<ino>` identity string for a resolved file or directory.
 */
export function computePathIdentity(realPath: string): string {
  try {
    const st = statSync(realPath, { bigint: true });
    if (st.ino !== 0n) {
      return `${st.dev.toString()}:${st.ino.toString()}`;
    }
  } catch {
    // ignore on filesystems without stable inode numbers
  }
  return "";
}

export function computeDirIdentity(realDir: string): string {
  return computePathIdentity(realDir);
}

export function computeFileIdentity(realFilePath: string): string {
  return computePathIdentity(realFilePath);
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
 * Verifies a pinned `local-data` connector root (directory or single SQLite file)
 * has not been swapped with a symlink or replaced on disk.
 */
export function verifyPinnedLocalRoot(connector: KbConnectorConfig): {
  realRoot: string;
  rootType: "directory" | "sqlite-file";
} {
  if (connector.kind !== "local-data" || !connector.rootPath) {
    throw new Error("该连接器不是本地数据/数据库类型");
  }
  const abs = resolve(connector.rootPath);
  if (connector.rootType === "sqlite-file") {
    const lst = lstatSync(abs);
    if (lst.isSymbolicLink()) {
      throw new Error("已挂载的数据库文件已被替换为符号链接，出于安全原因已拒绝访问");
    }
    if (!lst.isFile()) {
      throw new Error(`已挂载的数据库文件不可用: ${abs}`);
    }
    const real = realpathSync(abs);
    if (!sameResolvedPath(real, abs)) {
      throw new Error("已挂载的数据库文件路径边界发生变化，请重新挂载确认");
    }
    if (!SQLITE_FILE_EXTS.has(extname(real).toLowerCase())) {
      throw new Error("已挂载文件不是受支持的 SQLite 数据库后缀");
    }
    if (connector.dirIdentity) {
      const currentId = computeFileIdentity(real);
      if (currentId && currentId !== connector.dirIdentity) {
        throw new Error("已挂载的数据库文件身份已变更，请移除后重新挂载确认");
      }
    }
    return { realRoot: realpathSync.native(real), rootType: "sqlite-file" };
  }

  const realDir = verifyPinnedMountRoot(connector.rootPath, connector.dirIdentity);
  return { realRoot: realDir, rootType: "directory" };
}

export function assertSafeRelSubPath(relPath: string): string {
  if (typeof relPath !== "string" || relPath.includes("\0")) {
    throw new Error("相对路径格式无效");
  }
  const normalized = relPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").trim();
  if (!normalized) return "";
  const parts = normalized.split("/");
  for (const part of parts) {
    if (!part || part === "." || part === ".." || part.startsWith(".")) {
      throw new Error(`非法或受隐藏策略限制的相对路径: ${relPath}`);
    }
    if (SKIP_DIR_NAMES.has(part.toLowerCase())) {
      throw new Error(`禁止访问受忽略目录: ${relPath}`);
    }
  }
  return parts.join("/");
}

export function resolveContainedPath(
  realRoot: string,
  relPath: string,
  expectedKind: "file" | "dir" | "any"
): { realTarget: string; relPosix: string } {
  const cleanRel = assertSafeRelSubPath(relPath);
  if (!cleanRel) {
    if (expectedKind === "file") {
      throw new Error("请提供有效的文件相对路径");
    }
    return { realTarget: realRoot, relPosix: "" };
  }

  const candidate = resolve(realRoot, ...cleanRel.split("/"));
  assertNoSymlinkInChain(realRoot, candidate);
  const lst = lstatSync(candidate);
  if (lst.isSymbolicLink()) {
    throw new Error(`禁止通过符号链接访问外部路径: ${cleanRel}`);
  }
  const realTarget = realpathSync.native(candidate);
  if (!isStrictlyInside(realRoot, realTarget)) {
    throw new Error(`路径越界逃逸挂载边界: ${cleanRel}`);
  }
  const resolvedRel = relative(realRoot, realTarget).replace(/\\/g, "/");
  if (hasHiddenOrSkippedSegment(resolvedRel)) {
    throw new Error(`路径指向隐藏或受忽略目录: ${cleanRel}`);
  }
  const st = statSync(realTarget);
  if (expectedKind === "file" && !st.isFile()) {
    throw new Error(`目标不是普通文件: ${cleanRel}`);
  }
  if (expectedKind === "dir" && !st.isDirectory()) {
    throw new Error(`目标不是文件夹: ${cleanRel}`);
  }
  return { realTarget, relPosix: resolvedRel };
}

export interface BoundedReadOptions {
  rejectEmpty?: boolean;
  emptyErrorMessage?: string;
  notFileErrorMessage?: string;
  sizeLimitErrorMessage?: string;
  readLimitErrorMessage?: string;
}

/**
 * Opens `realFile` with `O_NOFOLLOW` and reads up to `maxBytes` using a bounded 64KB loop.
 */
export function readBoundedFileHandle(
  realFile: string,
  maxBytes: number,
  options: BoundedReadOptions = {}
): { buf: Buffer; size: number; mtimeMs: number } {
  const noFollow = typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0;
  const fd = openSync(realFile, fsConstants.O_RDONLY | noFollow);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) {
      throw new Error(options.notFileErrorMessage ?? "目标不是普通文件");
    }
    if (st.size <= 0) {
      if (options.rejectEmpty) {
        throw new Error(options.emptyErrorMessage ?? "文件为空");
      }
      return { buf: Buffer.alloc(0), size: 0, mtimeMs: st.mtimeMs };
    }
    if (st.size > maxBytes) {
      throw new Error(options.sizeLimitErrorMessage ?? `文件体积超过安全读取上限 (${maxBytes} bytes)`);
    }

    const chunks: Buffer[] = [];
    let totalRead = 0;
    const chunkSize = 64 * 1024;
    const scratch = Buffer.allocUnsafe(chunkSize);
    while (true) {
      const remaining = maxBytes - totalRead + 1;
      const toRead = Math.min(chunkSize, remaining);
      const n = readSync(fd, scratch, 0, toRead, null);
      if (n <= 0) break;
      totalRead += n;
      if (totalRead > maxBytes) {
        throw new Error(options.readLimitErrorMessage ?? `读取体积超过安全上限 (${maxBytes} bytes)`);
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

  return readBoundedFileHandle(resolvedReal, maxBytes, {
    rejectEmpty: true,
    notFileErrorMessage: `目标不是普通文件: ${relPath}`,
    emptyErrorMessage: `文件为空: ${relPath}`,
    sizeLimitErrorMessage: `文件体积超过安全上限 (${maxBytes} bytes): ${relPath}`,
    readLimitErrorMessage: `读取体积超过安全上限 (${maxBytes} bytes): ${relPath}`
  });
}

/**
 * Breadth-first traversal inside a pinned `realRoot` skipping symlinks, hidden entries,
 * and escaped targets. Return `false` from `onEntry` to stop traversal early.
 */
export function walkContainedTree(
  realRoot: string,
  startDirReal: string,
  startRelPosix: string,
  onEntry: (entry: {
    relPath: string;
    name: string;
    realPath: string;
    isDir: boolean;
    size: number;
  }) => boolean
): void {
  const visitedDirs = new Set<string>([startDirReal]);
  const queue: Array<{ dirReal: string; relPrefix: string }> = [
    { dirReal: startDirReal, relPrefix: startRelPosix }
  ];

  while (queue.length > 0) {
    const current = queue.shift()!;
    const dirEntries = readdirSync(current.dirReal, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name, "zh-CN")
    );
    for (const ent of dirEntries) {
      const name = ent.name;
      if (!name || name.startsWith(".") || SKIP_DIR_NAMES.has(name.toLowerCase())) continue;
      const childAbs = join(current.dirReal, name);
      let childReal: string;
      let st;
      try {
        if (lstatSync(childAbs).isSymbolicLink()) continue;
        childReal = realpathSync.native(childAbs);
        if (!isSameOrInside(realRoot, childReal)) continue;
        const relFromRoot = relative(realRoot, childReal).replace(/\\/g, "/");
        if (hasHiddenOrSkippedSegment(relFromRoot)) continue;
        st = statSync(childReal);
      } catch {
        continue;
      }

      const relPath = current.relPrefix ? `${current.relPrefix}/${name}` : name;
      const isDir = st.isDirectory();
      if (!isDir && !st.isFile()) continue;

      if (!onEntry({ relPath, name, realPath: childReal, isDir, size: st.size })) {
        return;
      }
      if (isDir && !visitedDirs.has(childReal)) {
        visitedDirs.add(childReal);
        queue.push({ dirReal: childReal, relPrefix: relPath });
      }
    }
  }
}

/**
 * Lists relative POSIX paths of SQLite database files inside a pinned directory root,
 * respecting symlink containment and hidden/ignored segment rules.
 */
export function listSqliteFilesInDir(realRoot: string, maxEntries = 120): string[] {
  const found: string[] = [];
  let seen = 0;
  walkContainedTree(realRoot, realRoot, "", (entry) => {
    if (seen >= maxEntries) return false;
    seen += 1;
    if (!entry.isDir && SQLITE_FILE_EXTS.has(extname(entry.name).toLowerCase())) {
      found.push(entry.relPath);
    }
    return seen < maxEntries;
  });
  return found;
}

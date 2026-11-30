import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync
} from "node:fs";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import type {
  FileTreeNode,
  ReadWorkspaceFileResult,
  RenameWorkspaceEntryResult,
  WorkspaceMode,
  WorkspaceSnapshot,
  WriteWorkspaceFileResult
} from "../../shared/types";
import {
  assertExistingAncestorsInside,
  assertSafePathInput,
  atomicWriteInsideRoot,
  isStrictlyInside,
  SandboxError
} from "./book-sandbox-fs";
import {
  normalizeChapterPrefixes,
  readBookOrderSafe,
  reorderBookDirectory,
  sortEntriesWithOrder,
  syncOrderOnDelete,
  syncOrderOnRename
} from "./workspace-order";
import {
  detectWorkspaceMode,
  isIgnoredVaultFolder,
  listWorkspaceBooks,
  resolveExistingDir,
  scaffoldBookFolder
} from "./workspace-scope";
import { createDemoVaultWorkspace, searchWorkspaceFiles } from "./workspace-search";

export {
  createDemoVaultWorkspace,
  normalizeChapterPrefixes,
  reorderBookDirectory,
  searchWorkspaceFiles
};

const FORBIDDEN_SYSTEM_SEGMENTS = new Set([".git", ".obsidian", ".trash", ".novel-studio", "node_modules"]);
const ALLOWED_EXTENSIONS = new Set([".md", ".canvas"]);
const MAX_READ_BYTES = 2 * 1024 * 1024;

interface ResolvedWorkspaceTarget {
  realRoot: string;
  parts: string[];
  normalizedRel: string;
  targetAbs: string;
}

function assertValidRelParts(relPath: string): string[] {
  assertSafePathInput(relPath, "工作区文件");
  if (isAbsolute(relPath) || relPath.startsWith("/") || relPath.startsWith("\\") || /^[A-Za-z]:/.test(relPath)) {
    throw new SandboxError("INVALID_PATH", "工作区路径必须为相对路径");
  }
  const parts = relPath.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0 || parts.includes(".") || parts.includes("..")) {
    throw new SandboxError("PATH_TRAVERSAL", "工作区路径包含非法跳转");
  }
  if (parts.some((p) => p.startsWith(".") || FORBIDDEN_SYSTEM_SEGMENTS.has(p))) {
    throw new SandboxError("FORBIDDEN_PATH", "禁止访问隐藏目录或系统目录");
  }
  return parts;
}

function resolveWorkspaceTarget(workspaceRoot: string, relPath: string): ResolvedWorkspaceTarget {
  const realRoot = resolveExistingDir(workspaceRoot, "工作区根目录");
  const parts = assertValidRelParts(relPath);
  const targetAbs = resolve(realRoot, ...parts);
  assertExistingAncestorsInside(realRoot, targetAbs);

  if (existsSync(targetAbs)) {
    const lst = lstatSync(targetAbs);
    if (lst.isSymbolicLink()) {
      const realTarget = realpathSync(targetAbs);
      if (!isStrictlyInside(realRoot, realTarget)) {
        throw new SandboxError("PATH_TRAVERSAL", "符号链接目标越界");
      }
    }
    const realTarget = realpathSync(targetAbs);
    if (!isStrictlyInside(realRoot, realTarget)) {
      throw new SandboxError("PATH_TRAVERSAL", "工作区目标路径越界");
    }
  }

  return {
    realRoot,
    parts,
    normalizedRel: parts.join("/"),
    targetAbs
  };
}

function assertAllowedExtension(filename: string): string {
  const ext = extname(filename).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    throw new SandboxError("INVALID_EXTENSION", "仅支持操作 .md 与 .canvas 文件");
  }
  return ext;
}

function resolveOwningBook(
  realRoot: string,
  mode: WorkspaceMode,
  parts: string[]
): { bookId: string | undefined; realBook: string | null; bookRelDir: string } {
  if (mode === "single-book") {
    const dirParts = parts.slice(0, -1);
    return {
      bookId: ".",
      realBook: realRoot,
      bookRelDir: dirParts.length === 0 ? "." : dirParts.join("/")
    };
  }
  if (parts.length <= 1) {
    return { bookId: undefined, realBook: null, bookRelDir: "." };
  }
  const top = parts[0];
  if (isIgnoredVaultFolder(top)) {
    return { bookId: undefined, realBook: null, bookRelDir: "." };
  }
  const bookAbs = join(realRoot, top);
  if (!existsSync(bookAbs) || !statSync(bookAbs).isDirectory()) {
    return { bookId: undefined, realBook: null, bookRelDir: "." };
  }
  const realBook = realpathSync(bookAbs);
  if (!isStrictlyInside(realRoot, realBook)) {
    return { bookId: undefined, realBook: null, bookRelDir: "." };
  }
  const dirParts = parts.slice(1, -1);
  return {
    bookId: top,
    realBook,
    bookRelDir: dirParts.length === 0 ? "." : dirParts.join("/")
  };
}

export function buildWorkspaceTree(workspaceRoot: string): FileTreeNode[] {
  const realRoot = resolveExistingDir(workspaceRoot, "工作区根目录");
  const mode = detectWorkspaceMode(realRoot);
  const orderCache = new Map<string, Record<string, string[]>>();

  const getOrderList = (bookRoot: string | null, dirKey: string): string[] | undefined => {
    if (!bookRoot) return undefined;
    let map = orderCache.get(bookRoot);
    if (!map) {
      map = readBookOrderSafe(bookRoot).orderByDir;
      orderCache.set(bookRoot, map);
    }
    return map[dirKey];
  };

  const walkDir = (
    dirAbs: string,
    relPrefix: string,
    bookId: string | undefined,
    bookRoot: string | null,
    bookDirPrefix: string
  ): FileTreeNode[] => {
    const rawEntries = readdirSync(dirAbs, { withFileTypes: true });
    const candidates: Array<{ name: string; isDir: boolean; realPath: string; ext: string }> = [];

    for (const entry of rawEntries) {
      if (entry.name.startsWith(".") || FORBIDDEN_SYSTEM_SEGMENTS.has(entry.name)) continue;
      const fullPath = join(dirAbs, entry.name);
      let realEntry: string;
      let st;
      try {
        realEntry = realpathSync(fullPath);
        st = statSync(realEntry);
      } catch {
        continue;
      }
      if (!isStrictlyInside(realRoot, realEntry)) continue;
      if (st.isDirectory()) {
        candidates.push({ name: entry.name, isDir: true, realPath: realEntry, ext: "" });
      } else if (st.isFile()) {
        const ext = extname(entry.name).toLowerCase();
        if (!ALLOWED_EXTENSIONS.has(ext)) continue;
        candidates.push({ name: entry.name, isDir: false, realPath: realEntry, ext });
      }
    }

    const orderList = getOrderList(bookRoot, bookDirPrefix || ".");
    const sorted = sortEntriesWithOrder(candidates, orderList);

    return sorted.map((item): FileTreeNode => {
      const relPath = relPrefix ? `${relPrefix}/${item.name}` : item.name;
      if (item.isDir) {
        let nextBookId = bookId;
        let nextBookRoot = bookRoot;
        let nextBookDir = bookDirPrefix ? `${bookDirPrefix}/${item.name}` : item.name;

        if (!relPrefix && mode === "vault") {
          nextBookId = isIgnoredVaultFolder(item.name) ? undefined : item.name;
          nextBookRoot = nextBookId ? item.realPath : null;
          nextBookDir = "";
        } else if (!relPrefix && mode === "single-book") {
          nextBookId = ".";
          nextBookRoot = realRoot;
          nextBookDir = item.name;
        }

        return {
          id: relPath,
          name: item.name,
          relPath,
          kind: "folder",
          ...(nextBookId ? { bookId: nextBookId } : {}),
          children: walkDir(item.realPath, relPath, nextBookId, nextBookRoot, nextBookDir)
        };
      }

      return {
        id: relPath,
        name: item.name,
        relPath,
        kind: "file",
        extension: item.ext,
        ...(bookId ? { bookId } : {})
      };
    });
  };

  return walkDir(
    realRoot,
    "",
    mode === "single-book" ? "." : undefined,
    mode === "single-book" ? realRoot : null,
    ""
  );
}

export function buildWorkspaceSnapshot(workspaceRoot: string): WorkspaceSnapshot {
  const realRoot = resolveExistingDir(workspaceRoot, "工作区根目录");
  const { mode, books } = listWorkspaceBooks(realRoot);
  const tree = buildWorkspaceTree(realRoot);
  return {
    workspaceRoot: realRoot,
    workspaceName: basename(realRoot) || realRoot,
    mode,
    books,
    tree
  };
}

export function computeContentHash(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

export function readWorkspaceFile(workspaceRoot: string, relPath: string): ReadWorkspaceFileResult {
  const { realRoot, normalizedRel, parts, targetAbs } = resolveWorkspaceTarget(workspaceRoot, relPath);
  const ext = assertAllowedExtension(parts[parts.length - 1]);
  if (!existsSync(targetAbs) || !statSync(targetAbs).isFile()) {
    throw new SandboxError("FILE_NOT_FOUND", `找不到工作区文件: ${normalizedRel}`);
  }
  const st = statSync(targetAbs);
  if (st.size > MAX_READ_BYTES) {
    throw new SandboxError("FILE_TOO_LARGE", `文件过大，超出读取限制: ${normalizedRel}`);
  }
  const content = readFileSync(targetAbs, "utf8");
  return {
    relPath: normalizedRel,
    name: parts[parts.length - 1],
    extension: ext,
    content,
    contentHash: computeContentHash(content),
    workspaceRoot: realRoot,
    mtimeMs: st.mtimeMs,
    size: st.size
  };
}

/**
 * Author-side atomic write for .md and .canvas files inside the workspace.
 * Unlike VaultBookAdapter (for AI tools), authors can freely save edits inside 正文/.
 */
export function writeWorkspaceFile(
  workspaceRoot: string,
  relPath: string,
  content: string,
  options?: { expectedHash?: string }
): WriteWorkspaceFileResult {
  const { realRoot, normalizedRel, parts, targetAbs } = resolveWorkspaceTarget(workspaceRoot, relPath);
  assertAllowedExtension(parts[parts.length - 1]);
  if (typeof content !== "string" || content.includes("\0")) {
    throw new SandboxError("INVALID_CONTENT", "文件内容无效或包含空字节");
  }
  const existsOnDisk = existsSync(targetAbs);
  if (existsOnDisk && !statSync(targetAbs).isFile()) {
    throw new SandboxError("NOT_A_FILE", `目标路径不是文件: ${normalizedRel}`);
  }
  if (typeof options?.expectedHash === "string") {
    if (!existsOnDisk) {
      throw new SandboxError("CONFLICT", "CONFLICT: 文件已在其他窗口或外部被删除或移动，请刷新后再保存");
    }
    const diskContent = readFileSync(realpathSync(targetAbs), "utf8");
    if (computeContentHash(diskContent) !== options.expectedHash) {
      throw new SandboxError("CONFLICT", "CONFLICT: 文件已在其他窗口或外部被修改，请刷新后再保存");
    }
  }
  atomicWriteInsideRoot(realRoot, targetAbs, content);
  const st = statSync(targetAbs);
  return {
    relPath: normalizedRel,
    contentHash: computeContentHash(content),
    mtimeMs: st.mtimeMs,
    size: st.size
  };
}

export function createWorkspaceFile(
  workspaceRoot: string,
  relPath: string,
  initialContent?: string
): { relPath: string } {
  const { realRoot, normalizedRel, parts, targetAbs } = resolveWorkspaceTarget(workspaceRoot, relPath);
  const ext = assertAllowedExtension(parts[parts.length - 1]);
  if (existsSync(targetAbs)) {
    throw new SandboxError("FILE_EXISTS", `文件已存在: ${normalizedRel}`);
  }
  const content =
    typeof initialContent === "string"
      ? initialContent
      : ext === ".canvas"
        ? '{\n  "nodes": [],\n  "edges": []\n}\n'
        : "";
  if (content.includes("\0")) {
    throw new SandboxError("INVALID_CONTENT", "文件内容包含非法空字节");
  }
  atomicWriteInsideRoot(realRoot, targetAbs, content);
  return { relPath: normalizedRel };
}

export function createWorkspaceFolder(
  workspaceRoot: string,
  relPath: string
): { relPath: string; scaffolded: boolean } {
  const { realRoot, normalizedRel, parts, targetAbs } = resolveWorkspaceTarget(workspaceRoot, relPath);
  if (existsSync(targetAbs)) {
    throw new SandboxError("DIR_EXISTS", `目录已存在: ${normalizedRel}`);
  }
  const modeBefore = detectWorkspaceMode(realRoot);
  mkdirSync(targetAbs, { recursive: true });
  const realDir = realpathSync(targetAbs);
  if (!isStrictlyInside(realRoot, realDir)) {
    throw new SandboxError("PATH_TRAVERSAL", "新建目录越界");
  }
  let scaffolded = false;
  if (modeBefore === "vault" && parts.length === 1 && !isIgnoredVaultFolder(parts[0])) {
    scaffolded = scaffoldBookFolder(realDir, parts[0]).scaffolded;
  }
  return { relPath: normalizedRel, scaffolded };
}

export function renameWorkspaceEntry(
  workspaceRoot: string,
  relPath: string,
  newName: string
): RenameWorkspaceEntryResult {
  const { realRoot, normalizedRel, parts, targetAbs } = resolveWorkspaceTarget(workspaceRoot, relPath);
  if (!existsSync(targetAbs)) {
    throw new SandboxError("NOT_FOUND", `找不到待重命名条目: ${normalizedRel}`);
  }
  assertSafePathInput(newName, "新名称");
  const cleanNewName = newName.trim();
  if (
    cleanNewName.includes("/") ||
    cleanNewName.includes("\\") ||
    cleanNewName === "." ||
    cleanNewName === ".." ||
    cleanNewName.startsWith(".")
  ) {
    throw new SandboxError("INVALID_NAME", `新名称非法: ${newName}`);
  }

  const isFile = statSync(targetAbs).isFile();
  if (isFile) {
    assertAllowedExtension(cleanNewName);
  }

  const newParts = [...parts.slice(0, -1), cleanNewName];
  const newRelPath = newParts.join("/");
  if (newRelPath === normalizedRel) {
    return { oldRelPath: normalizedRel, newRelPath, scaffolded: false };
  }

  const newAbs = resolve(realRoot, ...newParts);
  assertExistingAncestorsInside(realRoot, newAbs);

  const mode = detectWorkspaceMode(realRoot);
  const oldName = parts[parts.length - 1];
  const owner = resolveOwningBook(realRoot, mode, parts);

  if (existsSync(newAbs)) {
    const parentEntries = readdirSync(dirname(targetAbs));
    const exactTargetExists = parentEntries.includes(cleanNewName);
    if (exactTargetExists) {
      throw new SandboxError("TARGET_EXISTS", `目标名称已存在: ${newRelPath}`);
    }
    const srcStat = lstatSync(targetAbs);
    const dstStat = lstatSync(newAbs);
    const samePhysicalEntry =
      srcStat.dev === dstStat.dev &&
      srcStat.ino !== 0 &&
      srcStat.ino === dstStat.ino &&
      dirname(targetAbs) === dirname(newAbs) &&
      oldName.toLowerCase() === cleanNewName.toLowerCase();
    if (!samePhysicalEntry) {
      throw new SandboxError("TARGET_EXISTS", `目标名称已存在: ${newRelPath}`);
    }
    const tmpAbs = join(dirname(targetAbs), `.__ns_case_${randomUUID()}.tmp`);
    renameSync(targetAbs, tmpAbs);
    try {
      renameSync(tmpAbs, newAbs);
    } catch (err) {
      try {
        renameSync(tmpAbs, targetAbs);
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  } else {
    renameSync(targetAbs, newAbs);
  }
  const realRenamed = realpathSync(newAbs);
  if (!isStrictlyInside(realRoot, realRenamed)) {
    throw new SandboxError("PATH_TRAVERSAL", "重命名后路径越界");
  }

  if (owner.realBook) {
    syncOrderOnRename(owner.realBook, owner.bookRelDir, oldName, cleanNewName);
  }

  let scaffolded = false;
  if (!isFile && parts.length === 1 && mode === "vault" && !isIgnoredVaultFolder(cleanNewName)) {
    scaffolded = scaffoldBookFolder(realRenamed, cleanNewName).scaffolded;
  }

  return {
    oldRelPath: normalizedRel,
    newRelPath,
    scaffolded
  };
}

export function deleteWorkspaceEntry(workspaceRoot: string, relPath: string): { relPath: string } {
  const { realRoot, normalizedRel, parts, targetAbs } = resolveWorkspaceTarget(workspaceRoot, relPath);
  if (!existsSync(targetAbs)) {
    throw new SandboxError("NOT_FOUND", `找不到待删除条目: ${normalizedRel}`);
  }
  const lst = lstatSync(targetAbs);
  if (lst.isSymbolicLink()) {
    const realTarget = realpathSync(targetAbs);
    if (!isStrictlyInside(realRoot, realTarget)) {
      throw new SandboxError("PATH_TRAVERSAL", "禁止删除越界符号链接");
    }
  }

  const isDir = !lst.isSymbolicLink() && statSync(targetAbs).isDirectory();
  const mode = detectWorkspaceMode(realRoot);
  const owner = resolveOwningBook(realRoot, mode, parts);
  const deletedName = parts[parts.length - 1];

  rmSync(targetAbs, { recursive: true, force: false });

  if (owner.realBook) {
    syncOrderOnDelete(owner.realBook, owner.bookRelDir, deletedName, isDir);
  }

  return { relPath: normalizedRel };
}

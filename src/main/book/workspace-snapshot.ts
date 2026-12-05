import { lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type { FileTreeNode, WorkspaceSnapshot } from "../../shared/types";
import { samePathString } from "../utils/path-utils";
import { isStrictlyInside } from "./book-sandbox-fs";
import { ALLOWED_EXTENSIONS, FORBIDDEN_SYSTEM_SEGMENTS } from "./workspace-file-io";
import { readBookOrderSafe, sortEntriesWithOrder } from "./workspace-order";
import {
  detectWorkspaceMode,
  isIgnoredVaultFolder,
  listWorkspaceBooks,
  resolveExistingDir
} from "./workspace-scope";

export function buildWorkspaceTree(
  workspaceRoot: string,
  options?: { onlyBookRoot?: string }
): FileTreeNode[] {
  const realRoot = resolveExistingDir(workspaceRoot, "工作区根目录");
  const mode = detectWorkspaceMode(realRoot);
  const onlyBookRoot = options?.onlyBookRoot ?? null;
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
      if (bookRoot && !isStrictlyInside(bookRoot, realEntry)) continue;
      if (!relPrefix && mode === "vault" && onlyBookRoot) {
        if (!st.isDirectory() || !samePathString(realEntry, onlyBookRoot)) {
          continue;
        }
      }
      if (st.isDirectory()) {
        candidates.push({ name: entry.name, isDir: true, realPath: realEntry, ext: "" });
      } else if (st.isFile()) {
        const ext = extname(entry.name).toLowerCase();
        if (!ALLOWED_EXTENSIONS.has(ext)) continue;
        candidates.push({ name: entry.name, isDir: false, realPath: realEntry, ext });
      }
    }

    const dirKey = bookRoot ? bookDirPrefix || "." : "__vault_root__";
    const orderList = getOrderList(bookRoot, bookDirPrefix || ".");
    const sorted = sortEntriesWithOrder(candidates, orderList, { dirKey });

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

export function buildScopedWorkspaceSnapshot(
  workspaceRoot: string,
  storedBookRoot: string | null | undefined
): WorkspaceSnapshot {
  const realRoot = resolveExistingDir(workspaceRoot, "工作区根目录");
  const { mode, books } = listWorkspaceBooks(realRoot);
  const empty: WorkspaceSnapshot = {
    workspaceRoot: realRoot,
    workspaceName: basename(realRoot) || realRoot,
    mode,
    books: [],
    tree: []
  };
  if (!storedBookRoot) return empty;
  try {
    const lst = lstatSync(storedBookRoot);
    if (lst.isSymbolicLink() || !lst.isDirectory()) return empty;
    const liveBook = realpathSync(storedBookRoot);
    if (!samePathString(liveBook, storedBookRoot)) return empty;
  } catch {
    return empty;
  }
  const matchedBooks = books.filter((b) => samePathString(b.bookRoot, storedBookRoot));
  if (matchedBooks.length === 0) return empty;
  const tree = buildWorkspaceTree(realRoot, { onlyBookRoot: storedBookRoot });
  return {
    workspaceRoot: realRoot,
    workspaceName: basename(realRoot) || realRoot,
    mode,
    books: matchedBooks,
    tree
  };
}

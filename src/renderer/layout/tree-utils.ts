import { AGENTS_FILENAME, CREATION_LOG_FILENAME } from "../../shared/brand";
import { stripDocExtension } from "../../shared/doc-templates";
import type { FileTreeNode, WorkspaceMode } from "../../shared/types";

/**
 * Sorts root-level entries in a book tree so standard creative folders stay on top
 * while book system notes (`创作日志.md`, `AGENTS.md`) stay cleanly grouped at the bottom.
 * Note: In v0.6.0, `AGENTS.md` is intentionally visible so writers have a direct entry
 * to inspect and edit per-book AI memory.
 */
export function filterHiddenBookMemoryFiles(
  nodes: readonly FileTreeNode[],
  mode: WorkspaceMode,
  depth = 0
): FileTreeNode[] {
  const bookRootDepth = mode === "single-book" ? 0 : 1;
  const mapped: FileTreeNode[] = nodes.map((node) =>
    node.kind === "folder" && node.children
      ? {
          ...node,
          children: filterHiddenBookMemoryFiles(node.children, mode, depth + 1)
        }
      : node
  );

  if (depth !== bookRootDepth) {
    return mapped;
  }

  const regular: FileTreeNode[] = [];
  const systemTail: FileTreeNode[] = [];
  for (const node of mapped) {
    if (
      node.kind === "file" &&
      (node.name === AGENTS_FILENAME || node.name === CREATION_LOG_FILENAME)
    ) {
      systemTail.push(node);
    } else {
      regular.push(node);
    }
  }
  systemTail.sort((a, b) => {
    const rank = (name: string) =>
      name === CREATION_LOG_FILENAME ? 0 : name === AGENTS_FILENAME ? 1 : 2;
    return rank(a.name) - rank(b.name);
  });
  return [...regular, ...systemTail];
}

/**
 * Resolves an extension-hidden inline rename input back to the on-disk filename.
 * Returns null if unchanged or empty so the caller resets editing.
 */
export function resolveInlineRenameSubmitName(
  rawInput: string,
  data: Pick<FileTreeNode, "kind" | "name" | "extension">
): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  if (data.kind === "folder") {
    return trimmed !== data.name ? trimmed : null;
  }

  const initialStem = stripDocExtension(data.name);
  if (trimmed === initialStem) return null;

  const originalExt = data.extension;
  const nextName =
    originalExt && !trimmed.toLowerCase().endsWith(originalExt.toLowerCase())
      ? `${trimmed}${originalExt}`
      : trimmed;

  return nextName !== data.name ? nextName : null;
}

const descendantDocCountCache = new WeakMap<FileTreeNode, number>();

/**
 * Recursively counts descendant documents (`kind === "file"` only, excluding folders).
 * Memoized per `FileTreeNode` reference via WeakMap.
 */
export function countDescendantDocuments(node: FileTreeNode): number {
  if (node.kind === "file") return 1;
  const cached = descendantDocCountCache.get(node);
  if (cached !== undefined) return cached;
  let count = 0;
  for (const child of node.children ?? []) {
    count += countDescendantDocuments(child);
  }
  descendantDocCountCache.set(node, count);
  return count;
}

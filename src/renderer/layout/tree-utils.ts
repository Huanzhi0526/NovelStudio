import { AGENTS_FILENAME } from "../../shared/brand";
import { stripDocExtension } from "../../shared/doc-templates";
import type { FileTreeNode, WorkspaceMode } from "../../shared/types";

/**
 * Recursively filters out each book's root `AGENTS.md` from the writer-facing file tree
 * without deleting it on disk (users access it via the assistant's "本书记忆" button).
 */
export function filterHiddenBookMemoryFiles(
  nodes: readonly FileTreeNode[],
  mode: WorkspaceMode,
  depth = 0
): FileTreeNode[] {
  const bookRootDepth = mode === "single-book" ? 0 : 1;
  const filtered: FileTreeNode[] = [];

  for (const node of nodes) {
    if (depth === bookRootDepth && node.kind === "file" && node.name === AGENTS_FILENAME) {
      continue;
    }
    if (node.kind === "folder" && node.children) {
      filtered.push({
        ...node,
        children: filterHiddenBookMemoryFiles(node.children, mode, depth + 1)
      });
    } else {
      filtered.push(node);
    }
  }

  return filtered;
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

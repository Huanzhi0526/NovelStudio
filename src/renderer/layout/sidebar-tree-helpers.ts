import type { NodeApi, TreeApi } from "react-arborist";
import { MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import { stripDocExtension } from "../../shared/doc-templates";
import { cleanMarkdownForPureCopy } from "../../shared/markdown-clean";
import type { BookContextInfo, FileTreeNode, WorkspaceMode, WorkspaceSnapshot } from "../../shared/types";
import { toBookRelPath } from "../stores/board-store";
import { useCardStore } from "../stores/card-store";
import { countDescendantDocuments } from "./tree-utils";

export { countDescendantDocuments };

export function closeOtherOpenFolders(
  nodes: readonly NodeApi<FileTreeNode>[] | null | undefined,
  keepId?: string
): void {
  for (const child of nodes ?? []) {
    if (child.id !== keepId && child.data.kind === "folder" && child.isOpen) child.close();
  }
}

export function findNodeWithAncestors(
  nodes: readonly FileTreeNode[],
  targetId: string,
  ancestors: string[] = []
): { node: FileTreeNode; ancestorIds: string[] } | null {
  for (const node of nodes) {
    if (node.id === targetId) return { node, ancestorIds: ancestors };
    if (node.children?.length) {
      const found = findNodeWithAncestors(node.children, targetId, [...ancestors, node.id]);
      if (found) return found;
    }
  }
  return null;
}

export function openDefaultManuscriptTree(options: {
  tree: TreeApi<FileTreeNode>;
  mode: WorkspaceMode;
  activeBookId: string | null;
  visibleTree: readonly FileTreeNode[];
  activeRelPath: string | null;
}): void {
  const { tree, mode, activeBookId, visibleTree, activeRelPath } = options;
  if (mode === "vault" && activeBookId) {
    closeOtherOpenFolders(tree.root.children, activeBookId);
    tree.open(activeBookId);
  }
  const manuscriptId =
    mode === "vault" && activeBookId ? `${activeBookId}/${MANUSCRIPT_DIR_NAME}` : MANUSCRIPT_DIR_NAME;
  const manuscriptEntry = findNodeWithAncestors(visibleTree, manuscriptId);
  if (manuscriptEntry) {
    const manuscriptNode = tree.get(manuscriptId);
    closeOtherOpenFolders(manuscriptNode?.parent?.children ?? tree.root.children, manuscriptId);
    tree.open(manuscriptId);
  }
  const activeMatch =
    activeRelPath && activeRelPath.startsWith(`${manuscriptId}/`)
      ? findNodeWithAncestors(visibleTree, activeRelPath)
      : null;
  if (activeMatch) {
    for (const ancId of activeMatch.ancestorIds) tree.open(ancId);
  } else {
    const firstVol = manuscriptEntry?.node.children?.find((c) => c.kind === "folder");
    if (firstVol) tree.open(firstVol.id);
  }
}

export function revealTreeNodeByPath(options: {
  tree: TreeApi<FileTreeNode>;
  mode: WorkspaceMode | undefined;
  visibleTree: readonly FileTreeNode[];
  targetPath: string;
}): boolean {
  const { tree, mode, visibleTree, targetPath } = options;
  const found = findNodeWithAncestors(visibleTree, targetPath);
  if (!found) return false;
  if (mode === "vault") {
    const targetBookId = found.node.bookId ?? found.ancestorIds[0];
    if (targetBookId) {
      closeOtherOpenFolders(tree.root.children, targetBookId);
      closeOtherOpenFolders(tree.get(targetBookId)?.children, found.ancestorIds[1]);
    }
  } else {
    closeOtherOpenFolders(tree.root.children, found.ancestorIds[0]);
  }
  for (const ancId of found.ancestorIds) tree.open(ancId);
  tree.openParents(targetPath);
  return true;
}

export function getTargetBookForNode(
  node: FileTreeNode | null,
  books: readonly BookContextInfo[],
  mode: "vault" | "single-book",
  activeBookId: string | null
): BookContextInfo | null {
  if (books.length === 0) return null;
  if (mode === "single-book") return books[0];
  if (node?.bookId) {
    return books.find((b) => b.id === node.bookId) ?? null;
  }
  if (activeBookId) {
    return books.find((b) => b.id === activeBookId) ?? null;
  }
  return books[0];
}

export function toBookRelativeDirPath(
  folderRelPath: string,
  book: BookContextInfo,
  mode: "vault" | "single-book"
): string {
  if (mode === "single-book") {
    return folderRelPath || ".";
  }
  if (folderRelPath === book.id) return ".";
  const prefix = `${book.id}/`;
  return folderRelPath.startsWith(prefix) ? folderRelPath.slice(prefix.length) : ".";
}

export function computeReorderedNames(
  siblings: readonly string[],
  dragIds: readonly string[],
  insertIndex: number
): string[] {
  const dragNameSet = new Set(dragIds.map((id) => id.split("/").pop() ?? id));
  const before = siblings.slice(0, insertIndex).filter((name) => !dragNameSet.has(name));
  const moved = siblings.filter((name) => dragNameSet.has(name));
  const after = siblings.slice(insertIndex).filter((name) => !dragNameSet.has(name));
  return [...before, ...moved, ...after];
}

export async function createCardFromFileNode(options: {
  snapshot: WorkspaceSnapshot;
  activeBookId: string | null;
  node: FileTreeNode;
  flashStatus: (msg: string) => void;
}): Promise<void> {
  const { snapshot, activeBookId, node, flashStatus } = options;
  const targetBook = getTargetBookForNode(node, snapshot.books, snapshot.mode, activeBookId);
  if (!targetBook) {
    flashStatus("未找到所属作品，无法生成卡片");
    return;
  }
  const api = window.novelApi;
  if (!api) return;
  const readRes = await api.file.read(node.relPath, snapshot.workspaceRoot);
  if (!readRes.ok) {
    flashStatus(`读取文档失败：${readRes.error}`);
    return;
  }
  const cleanText = cleanMarkdownForPureCopy(readRes.data.content).trim();
  const cardTitle = stripDocExtension(node.name);
  const bookRelPath = toBookRelPath(targetBook, snapshot.mode, node.relPath);
  const res = await useCardStore.getState().upsertCardForBook(targetBook.id, targetBook.bookRoot, {
    title: cardTitle,
    content: cleanText || readRes.data.content.trim(),
    origin: {
      kind: "doc-whole",
      relPath: bookRelPath
    }
  });
  if (!res.ok) {
    flashStatus(`生成卡片失败：${res.error}`);
    return;
  }
  flashStatus(`已从「${cardTitle}」生成卡片`);
}

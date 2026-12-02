import {
  ArrowsClockwise,
  BookBookmark,
  FilePlus,
  FolderPlus,
  SquaresFour
} from "@phosphor-icons/react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent
} from "react";
import { Tree, type NodeApi, type TreeApi } from "react-arborist";
import { MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import { stripDocExtension } from "../../shared/doc-templates";
import { cleanMarkdownForPureCopy } from "../../shared/markdown-clean";
import type { BookContextInfo, FileTreeNode } from "../../shared/types";
import { toBookRelPath } from "../stores/board-store";
import { useCardStore } from "../stores/card-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import {
  syncDeletedWorkspaceTabs,
  syncRenamedWorkspaceTabs
} from "./dockview-bridge";
import { FileTreeContextMenu } from "./FileTreeContextMenu";
import { FileTreeRow } from "./FileTreeRow";
import { filterHiddenBookMemoryFiles } from "./tree-utils";

interface ContextMenuState {
  x: number;
  y: number;
  node: FileTreeNode | null;
}

function getTargetBookForNode(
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

function toBookRelativeDirPath(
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

export function SidebarFilesTree() {
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const lastCreatedBookId = useWorkspaceStore((s) => s.lastCreatedBookId);
  const refreshWorkspace = useWorkspaceStore((s) => s.refreshWorkspace);
  const createFolder = useWorkspaceStore((s) => s.createFolder);
  const createBook = useWorkspaceStore((s) => s.createBook);
  const renameEntry = useWorkspaceStore((s) => s.renameEntry);
  const deleteEntry = useWorkspaceStore((s) => s.deleteEntry);
  const reorderDirectory = useWorkspaceStore((s) => s.reorderDirectory);
  const normalizeChapters = useWorkspaceStore((s) => s.normalizeChapters);
  const setPromptDialog = useWorkspaceStore((s) => s.setPromptDialog);
  const openCreateDocModal = useWorkspaceStore((s) => s.openCreateDocModal);
  const openEntityDocModal = useWorkspaceStore((s) => s.openEntityDocModal);
  const clearLastCreatedBookId = useWorkspaceStore((s) => s.clearLastCreatedBookId);
  const flashStatus = useWorkspaceStore((s) => s.flashStatus);

  const treeRef = useRef<TreeApi<FileTreeNode> | undefined>(undefined);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 250, height: 420 });
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setSize({ width: Math.floor(rect.width), height: Math.floor(rect.height) });
      }
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [snapshot]);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    window.addEventListener("click", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("blur", close);
    };
  }, [ctxMenu]);

  const activeBook = useMemo(() => {
    if (!snapshot || snapshot.books.length === 0) return null;
    return snapshot.books.find((b) => b.id === activeBookId) ?? snapshot.books[0];
  }, [snapshot, activeBookId]);

  const visibleTree = useMemo(
    () => (snapshot ? filterHiddenBookMemoryFiles(snapshot.tree, snapshot.mode) : []),
    [snapshot]
  );

  useEffect(() => {
    if (!snapshot || snapshot.mode !== "vault" || !activeBookId) return;
    const rafId = requestAnimationFrame(() => {
      const tree = treeRef.current;
      if (!tree) return;
      if (!tree.isOpen(activeBookId)) {
        for (const rootChild of tree.root.children ?? []) {
          if (rootChild.id !== activeBookId && rootChild.isOpen) {
            rootChild.close();
          }
        }
        tree.open(activeBookId);
      }
    });
    return () => cancelAnimationFrame(rafId);
  }, [snapshot?.mode, snapshot?.workspaceRoot, activeBookId]);

  useEffect(() => {
    if (!lastCreatedBookId || !snapshot) return;
    if (!snapshot.books.some((b) => b.id === lastCreatedBookId)) return;
    const rafId = requestAnimationFrame(() => {
      const tree = treeRef.current;
      if (tree) {
        if (snapshot.mode === "vault") {
          for (const rootChild of tree.root.children ?? []) {
            if (rootChild.id !== lastCreatedBookId && rootChild.isOpen) {
              rootChild.close();
            }
          }
        }
        tree.open(lastCreatedBookId);
        tree.open(`${lastCreatedBookId}/${MANUSCRIPT_DIR_NAME}`);
      }
      clearLastCreatedBookId();
    });
    return () => cancelAnimationFrame(rafId);
  }, [lastCreatedBookId, snapshot, clearLastCreatedBookId]);

  const promptCreateFolder = (baseDirRelPath: string) => {
    setPromptDialog({
      kind: "input",
      title: "新建文件夹",
      placeholder: "输入文件夹名称",
      defaultValue: "新文件夹",
      confirmLabel: "创建",
      onSubmit: async (name) => {
        const relPath = baseDirRelPath ? `${baseDirRelPath}/${name}` : name;
        await createFolder(relPath);
      }
    });
  };

  const handleCreateCardFromFile = async (node: FileTreeNode) => {
    if (!snapshot) return;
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
    const cardStore = useCardStore.getState();
    if (cardStore.bookRoot !== targetBook.bookRoot) {
      await cardStore.loadCards(targetBook.id, targetBook.bookRoot);
    }
    await useCardStore.getState().upsertCard({
      title: cardTitle,
      content: cleanText || readRes.data.content.trim(),
      origin: {
        kind: "doc-whole",
        relPath: bookRelPath
      }
    });
    flashStatus(`已从「${cardTitle}」生成卡片`);
  };

  const promptCreateBook = () => {
    setPromptDialog({
      kind: "input",
      title: "新建作品",
      placeholder: "输入作品名称",
      defaultValue: "",
      confirmLabel: "创建作品",
      onSubmit: async (title) => {
        await createBook(title);
      }
    });
  };

  const handleContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const tree = treeRef.current;
    const targetNode =
      tree && tree.selectedNodes.length > 0 ? tree.selectedNodes[0].data : null;
    setCtxMenu({
      x: Math.min(e.clientX, window.innerWidth - 220),
      y: Math.min(e.clientY, window.innerHeight - 260),
      node: targetNode
    });
  };

  if (!snapshot) {
    return (
      <div className="ns-sidebar-empty">
        打开小说目录后，这里会显示作品结构与章节拖拽树。
      </div>
    );
  }

  const contextFolderRel = ctxMenu?.node
    ? ctxMenu.node.kind === "folder"
      ? ctxMenu.node.relPath
      : ctxMenu.node.relPath.includes("/")
        ? ctxMenu.node.relPath.slice(0, ctxMenu.node.relPath.lastIndexOf("/"))
        : ""
    : activeBook && snapshot.mode === "vault"
      ? activeBook.id
      : "";

  const contextBook = getTargetBookForNode(
    ctxMenu?.node ?? null,
    snapshot.books,
    snapshot.mode,
    activeBookId
  );

  return (
    <div className="ns-files-tree-wrap">
      <div className="ns-files-toolbar">
        <button
          type="button"
          className="ns-icon-btn"
          title="新建章节 / 分类文档"
          disabled={snapshot.books.length === 0}
          onClick={() => openCreateDocModal({ category: "chapter" })}
        >
          <FilePlus size={15} />
        </button>
        <button
          type="button"
          className="ns-icon-btn"
          title="新建设定 / 人物 / 大纲卡"
          disabled={snapshot.books.length === 0}
          onClick={() => openCreateDocModal({ category: "setting" })}
        >
          <FolderPlus size={15} />
        </button>
        <button
          type="button"
          className="ns-icon-btn"
          title="新建自由白板"
          disabled={snapshot.books.length === 0}
          onClick={() => openCreateDocModal({ category: "canvas" })}
        >
          <SquaresFour size={15} />
        </button>
        {snapshot.mode === "vault" && (
          <button
            type="button"
            className="ns-icon-btn"
            title="新建作品"
            onClick={promptCreateBook}
          >
            <BookBookmark size={15} />
          </button>
        )}
        <div className="ns-flex-spacer" />
        <button
          type="button"
          className="ns-icon-btn"
          title="刷新目录树"
          onClick={() => void refreshWorkspace()}
        >
          <ArrowsClockwise size={14} />
        </button>
      </div>

      <div ref={containerRef} className="ns-arborist-host" onContextMenu={handleContextMenu}>
        {snapshot.books.length === 0 && (
          <div className="ns-sidebar-empty-guide">
            <p>当前书库暂无小说作品</p>
            <button
              type="button"
              className="ns-btn ns-btn-compact ns-btn-primary"
              onClick={promptCreateBook}
            >
              <BookBookmark size={14} />
              <span>新建第一部作品</span>
            </button>
          </div>
        )}
        <Tree<FileTreeNode>
          ref={treeRef}
          data={visibleTree}
          idAccessor="id"
          childrenAccessor="children"
          width={size.width}
          height={size.height}
          rowHeight={(node) => {
            if (snapshot.mode === "vault" && node.level === 0 && node.data.kind === "folder") {
              const isFirst = node.tree.root.children?.[0]?.id === node.id;
              return isFirst ? 32 : 40;
            }
            return 28;
          }}
          indent={16}
          openByDefault={snapshot.mode === "single-book"}
          disableMultiSelection
          disableDrag={(data) => snapshot.mode === "vault" && !data.relPath.includes("/")}
          disableDrop={({ parentNode, dragNodes }) => {
            if (!dragNodes.length) return true;
            const dragParentKey = dragNodes[0].parent?.isRoot ? "__root__" : dragNodes[0].parent?.id;
            const dropParentKey = !parentNode || parentNode.isRoot ? "__root__" : parentNode.id;
            if (dragParentKey !== dropParentKey) return true;
            if (snapshot.mode === "vault" && (!parentNode || parentNode.isRoot)) return true;
            return false;
          }}
          onMove={({ dragIds, parentNode, index }) => {
            const siblings = (parentNode?.children ?? treeRef.current?.root.children ?? []).map(
              (n) => n.data.name
            );
            const dragNameSet = new Set(dragIds.map((id) => id.split("/").pop() ?? id));
            const before = siblings.slice(0, index).filter((name) => !dragNameSet.has(name));
            const moved = siblings.filter((name) => dragNameSet.has(name));
            const after = siblings.slice(index).filter((name) => !dragNameSet.has(name));
            const nextOrder = [...before, ...moved, ...after];

            const sampleNode =
              !parentNode || parentNode.isRoot
                ? treeRef.current?.root.children?.[0]?.data
                : parentNode.data;
            const ownerBook = getTargetBookForNode(
              sampleNode ?? null,
              snapshot.books,
              snapshot.mode,
              activeBookId
            );
            if (!ownerBook) {
              flashStatus("请先在有效作品目录内排序");
              return;
            }
            const dirRelPath =
              !parentNode || parentNode.isRoot
                ? "."
                : toBookRelativeDirPath(parentNode.data.relPath, ownerBook, snapshot.mode);
            void reorderDirectory(ownerBook.bookRoot, dirRelPath, nextOrder);
          }}
          onRename={async ({ id, name }) => {
            const nextRel = await renameEntry(id, name);
            if (nextRel) {
              syncRenamedWorkspaceTabs(id, nextRel);
            }
          }}
          renderRow={({ node, innerRef, attrs, children }) => {
            const isBookRoot =
              snapshot.mode === "vault" && node.level === 0 && node.data.kind === "folder";
            const isFirstBook = isBookRoot && node.tree.root.children?.[0]?.id === node.id;
            const isBookChild = snapshot.mode === "vault" && node.level > 0;
            return (
              <div
                ref={innerRef}
                {...attrs}
                className={[
                  "ns-tree-row-outer",
                  isBookRoot ? "is-book-root" : "",
                  isFirstBook ? "is-first-book" : "",
                  isBookChild ? "is-book-child" : ""
                ]
                  .filter(Boolean)
                  .join(" ")}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  node.select();
                  setCtxMenu({
                    x: Math.min(e.clientX, window.innerWidth - 220),
                    y: Math.min(e.clientY, window.innerHeight - 260),
                    node: node.data
                  });
                }}
              >
                {children}
              </div>
            );
          }}
        >
          {FileTreeRow}
        </Tree>
      </div>

      {ctxMenu && (
        <FileTreeContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          node={ctxMenu.node}
          mode={snapshot.mode}
          contextFolderRel={contextFolderRel}
          contextBook={contextBook}
          onClose={() => setCtxMenu(null)}
          onCreateBook={promptCreateBook}
          onOpenCreateDoc={(category, targetDirRelPath, targetBook) =>
            openCreateDocModal({
              category,
              targetDirRelPath,
              targetBookId: targetBook?.id,
              targetBookRoot: targetBook?.bookRoot
            })
          }
          onCreateFolder={promptCreateFolder}
          onNormalizeChapters={(book, folderRel) => {
            const dirRel = toBookRelativeDirPath(folderRel, book, snapshot.mode);
            void normalizeChapters(book.bookRoot, dirRel);
          }}
          onCreateCardFromFile={(targetNode) => void handleCreateCardFromFile(targetNode)}
          onOpenEntityModal={(targetNode) => openEntityDocModal(targetNode.relPath)}
          onRenameNode={(nodeId) => {
            const apiNode: NodeApi<FileTreeNode> | null = treeRef.current?.get(nodeId) ?? null;
            void apiNode?.edit();
          }}
          onDeleteNode={(target) => {
            setPromptDialog({
              kind: "confirm",
              title: "确认删除",
              message: `确定要删除「${target.relPath}」吗？此操作会从磁盘移除该${target.kind === "folder" ? "目录及所有内容" : "文件"}。`,
              confirmLabel: "删除",
              danger: true,
              onConfirm: async () => {
                const ok = await deleteEntry(target.relPath);
                if (ok) {
                  syncDeletedWorkspaceTabs(target.relPath);
                }
              }
            });
          }}
        />
      )}
    </div>
  );
}

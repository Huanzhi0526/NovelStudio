import { BookBookmark } from "@phosphor-icons/react";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent
} from "react";
import { Tree, type TreeApi } from "react-arborist";
import { MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import {
  getDefaultDocContent,
  suggestNextDocName,
  type DocCreateCategory
} from "../../shared/doc-templates";
import type { FileTreeNode } from "../../shared/types";
import { useWorkspaceStore } from "../stores/workspace-store";
import {
  openWorkspaceTab,
  syncDeletedWorkspaceTabs,
  syncRenamedWorkspaceTabs
} from "./dockview-bridge";
import { FileTreeContextMenu } from "./FileTreeContextMenu";
import { FileTreeActionsContext, FileTreeRow, type FileTreeRowActions } from "./FileTreeRow";
import {
  closeOtherOpenFolders,
  computeReorderedNames,
  createCardFromFileNode,
  getTargetBookForNode,
  openDefaultManuscriptTree,
  revealTreeNodeByPath,
  toBookRelativeDirPath
} from "./sidebar-tree-helpers";
import { filterHiddenBookMemoryFiles } from "./tree-utils";

interface ContextMenuState {
  x: number;
  y: number;
  node: FileTreeNode | null;
}

export interface SidebarFilesTreeHandle {
  revealActiveFile: () => void;
  collapseAll: () => void;
}

export const SidebarFilesTree = forwardRef<SidebarFilesTreeHandle>(function SidebarFilesTree(
  _props,
  ref
) {
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const lastCreatedBookId = useWorkspaceStore((s) => s.lastCreatedBookId);
  const createFile = useWorkspaceStore((s) => s.createFile);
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
  const defaultOpenedScopeRef = useRef<string | null>(null);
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
    if (!snapshot) return;
    const scopeKey = `${snapshot.workspaceRoot}::${snapshot.mode}::${activeBookId ?? ""}`;
    if (defaultOpenedScopeRef.current === scopeKey) return;
    const rafId = requestAnimationFrame(() => {
      const tree = treeRef.current;
      if (!tree) return;
      defaultOpenedScopeRef.current = scopeKey;
      openDefaultManuscriptTree({
        tree,
        mode: snapshot.mode,
        activeBookId,
        visibleTree,
        activeRelPath: useWorkspaceStore.getState().activeRelPath
      });
    });
    return () => cancelAnimationFrame(rafId);
  }, [snapshot?.mode, snapshot?.workspaceRoot, activeBookId, visibleTree]);

  const revealActiveFile = useCallback(() => {
    const targetPath = useWorkspaceStore.getState().activeRelPath;
    const tree = treeRef.current;
    if (!targetPath || !tree) {
      if (!targetPath) flashStatus("当前没有打开的文档");
      return;
    }
    if (!revealTreeNodeByPath({ tree, mode: snapshot?.mode, visibleTree, targetPath })) {
      flashStatus("未在当前目录树中找到该文档");
      return;
    }
    requestAnimationFrame(() => {
      treeRef.current?.select(targetPath);
      void treeRef.current?.scrollTo(targetPath, "smart");
    });
  }, [flashStatus, snapshot?.mode, visibleTree]);

  const collapseAll = useCallback(() => {
    treeRef.current?.closeAll();
  }, []);

  useImperativeHandle(ref, () => ({ revealActiveFile, collapseAll }), [revealActiveFile, collapseAll]);

  useEffect(() => {
    if (!lastCreatedBookId || !snapshot) return;
    if (!snapshot.books.some((b) => b.id === lastCreatedBookId)) return;
    const rafId = requestAnimationFrame(() => {
      const tree = treeRef.current;
      if (tree) {
        if (snapshot.mode === "vault") closeOtherOpenFolders(tree.root.children, lastCreatedBookId);
        tree.open(lastCreatedBookId);
        tree.open(`${lastCreatedBookId}/${MANUSCRIPT_DIR_NAME}`);
      }
      clearLastCreatedBookId();
    });
    return () => cancelAnimationFrame(rafId);
  }, [lastCreatedBookId, snapshot, clearLastCreatedBookId]);

  const promptCreateFolder = useCallback(
    (baseDirRelPath: string) => {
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
    },
    [createFolder, setPromptDialog]
  );

  const handleQuickCreateDocInFolder = useCallback(
    async (folderNode: FileTreeNode, category: DocCreateCategory) => {
      const existingNames = (folderNode.children ?? []).map((child) => child.name);
      const nextName = suggestNextDocName(category, existingNames);
      const targetRelPath = folderNode.relPath ? `${folderNode.relPath}/${nextName}` : nextName;
      const ok = await createFile(targetRelPath, getDefaultDocContent(category));
      if (ok) await openWorkspaceTab(targetRelPath);
    },
    [createFile]
  );

  const rowActions = useMemo<FileTreeRowActions>(
    () => ({
      onQuickCreateDocInFolder: (folderNode, category) => {
        void handleQuickCreateDocInFolder(folderNode, category);
      },
      onPromptCreateSubfolder: (folderNode) => {
        promptCreateFolder(folderNode.relPath);
      },
      onOpenRowMenu: (targetNode, x, y) => {
        setCtxMenu({ x, y, node: targetNode });
      }
    }),
    [handleQuickCreateDocInFolder, promptCreateFolder]
  );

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
        <FileTreeActionsContext.Provider value={rowActions}>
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
            openByDefault={false}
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
              const nextOrder = computeReorderedNames(siblings, dragIds, index);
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
              if (nextRel) syncRenamedWorkspaceTabs(id, nextRel);
            }}
            renderRow={({ node, innerRef, attrs, children }) => {
              const isBookRoot =
                snapshot.mode === "vault" && node.level === 0 && node.data.kind === "folder";
              const isFirstBook = isBookRoot && node.tree.root.children?.[0]?.id === node.id;
              const isBookChild = !isBookRoot && node.level > 0;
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
        </FileTreeActionsContext.Provider>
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
          onCreateCardFromFile={(targetNode) =>
            void createCardFromFileNode({
              snapshot,
              activeBookId,
              node: targetNode,
              flashStatus
            })
          }
          onOpenEntityModal={(targetNode) => openEntityDocModal(targetNode.relPath)}
          onRenameNode={(nodeId) => {
            void treeRef.current?.get(nodeId)?.edit();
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
                if (ok) syncDeletedWorkspaceTabs(target.relPath);
              }
            });
          }}
        />
      )}
    </div>
  );
});

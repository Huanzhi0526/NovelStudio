import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent
} from "react";
import { Tree, type NodeApi, type TreeApi } from "react-arborist";
import {
  BookPlus,
  FilePlus2,
  FolderPlus,
  LayoutGrid,
  RefreshCw
} from "lucide-react";
import { MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import type { BookContextInfo, FileTreeNode } from "../../shared/types";
import { useWorkspaceStore } from "../stores/workspace-store";
import {
  openWorkspaceTab,
  syncDeletedWorkspaceTabs,
  syncRenamedWorkspaceTabs
} from "./dockview-bridge";
import { FileTreeContextMenu } from "./FileTreeContextMenu";
import { FileTreeRow } from "./FileTreeRow";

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
  const refreshWorkspace = useWorkspaceStore((s) => s.refreshWorkspace);
  const createFile = useWorkspaceStore((s) => s.createFile);
  const createFolder = useWorkspaceStore((s) => s.createFolder);
  const createBook = useWorkspaceStore((s) => s.createBook);
  const renameEntry = useWorkspaceStore((s) => s.renameEntry);
  const deleteEntry = useWorkspaceStore((s) => s.deleteEntry);
  const reorderDirectory = useWorkspaceStore((s) => s.reorderDirectory);
  const normalizeChapters = useWorkspaceStore((s) => s.normalizeChapters);
  const setPromptDialog = useWorkspaceStore((s) => s.setPromptDialog);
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

  const buildScopedPath = (book: BookContextInfo | null, subPath: string): string => {
    if (!snapshot) return subPath;
    if (snapshot.mode === "single-book" || !book || book.id === ".") return subPath;
    return `${book.id}/${subPath}`;
  };

  const promptCreateFile = (baseDirRelPath: string, defaultExt: ".md" | ".canvas", label: string) => {
    setPromptDialog({
      kind: "input",
      title: `新建${label}`,
      placeholder: `输入文件名（自动补全 ${defaultExt}）`,
      defaultValue: defaultExt === ".canvas" ? `白板${defaultExt}` : `新${label}${defaultExt}`,
      confirmLabel: "创建",
      onSubmit: async (rawName) => {
        const clean =
          rawName.endsWith(".md") || rawName.endsWith(".canvas") ? rawName : `${rawName}${defaultExt}`;
        const relPath = baseDirRelPath ? `${baseDirRelPath}/${clean}` : clean;
        const ok = await createFile(relPath);
        if (ok) {
          await openWorkspaceTab(relPath);
        }
      }
    });
  };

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

  const promptCreateBook = () => {
    setPromptDialog({
      kind: "input",
      title: "新建作品",
      placeholder: "输入作品名称（自动初始化正文/大纲/人物/设定）",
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
          title="新建章节"
          onClick={() =>
            promptCreateFile(buildScopedPath(activeBook, MANUSCRIPT_DIR_NAME), ".md", "章节")
          }
        >
          <FilePlus2 size={14} />
        </button>
        <button
          type="button"
          className="ns-icon-btn"
          title="新建设定卡"
          onClick={() => promptCreateFile(buildScopedPath(activeBook, "设定"), ".md", "设定")}
        >
          <FolderPlus size={14} />
        </button>
        <button
          type="button"
          className="ns-icon-btn"
          title="新建自由白板 (.canvas)"
          onClick={() => promptCreateFile(buildScopedPath(activeBook, "白板"), ".canvas", "白板")}
        >
          <LayoutGrid size={14} />
        </button>
        {snapshot.mode === "vault" && (
          <button
            type="button"
            className="ns-icon-btn"
            title="新建作品"
            onClick={promptCreateBook}
          >
            <BookPlus size={14} />
          </button>
        )}
        <div className="ns-flex-spacer" />
        <button
          type="button"
          className="ns-icon-btn"
          title="刷新目录树"
          onClick={() => void refreshWorkspace()}
        >
          <RefreshCw size={13} />
        </button>
      </div>

      <div ref={containerRef} className="ns-arborist-host" onContextMenu={handleContextMenu}>
        <Tree<FileTreeNode>
          ref={treeRef}
          data={snapshot.tree}
          idAccessor="id"
          childrenAccessor="children"
          width={size.width}
          height={size.height}
          rowHeight={28}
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
          renderRow={({ node, innerRef, attrs, children }) => (
            <div
              ref={innerRef}
              {...attrs}
              className="ns-tree-row-outer"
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
          )}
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
          onCreateFile={promptCreateFile}
          onCreateFolder={promptCreateFolder}
          onNormalizeChapters={(book, folderRel) => {
            const dirRel = toBookRelativeDirPath(folderRel, book, snapshot.mode);
            void normalizeChapters(book.bookRoot, dirRel);
          }}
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

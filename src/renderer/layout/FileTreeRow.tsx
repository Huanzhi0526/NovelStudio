import {
  BookBookmark,
  BookOpenText,
  CaretDown,
  CaretRight,
  ClockCounterClockwise,
  DotsSixVertical,
  DotsThree,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  GlobeHemisphereWest,
  Graph,
  Plus,
  TreeStructure,
  Users
} from "@phosphor-icons/react";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent as ReactMouseEvent
} from "react";
import { createPortal } from "react-dom";
import type { NodeRendererProps } from "react-arborist";
import {
  AGENTS_FILENAME,
  CREATION_LOG_FILENAME,
  MANUSCRIPT_DIR_NAME
} from "../../shared/brand";
import {
  stripDocExtension,
  type DocCreateCategory
} from "../../shared/doc-templates";
import type { FileTreeNode, WorkspaceMode } from "../../shared/types";
import { FILE_DND_MIME, type DraggedBookFilePayload } from "../board/board-utils";
import { toBookRelPath } from "../stores/board-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import { openWorkspaceTab } from "./dockview-bridge";
import { countDescendantDocuments } from "./sidebar-tree-helpers";
import { resolveInlineRenameSubmitName } from "./tree-utils";

export interface FileTreeRowActions {
  onQuickCreateDocInFolder: (folderNode: FileTreeNode, category: DocCreateCategory) => void;
  onPromptCreateSubfolder: (folderNode: FileTreeNode) => void;
  onOpenRowMenu: (node: FileTreeNode, x: number, y: number) => void;
}

export const FileTreeActionsContext = createContext<FileTreeRowActions | null>(null);

export function inferFolderDocCategory(
  relPath: string,
  mode: WorkspaceMode
): { category: DocCreateCategory; createLabel: string } {
  const parts = relPath.split("/").filter(Boolean);
  const top = mode === "vault" ? (parts[1] ?? parts[0] ?? "") : (parts[0] ?? "");
  if (top === MANUSCRIPT_DIR_NAME) return { category: "chapter", createLabel: "新增章节" };
  if (top === "大纲") return { category: "outline", createLabel: "新增大纲" };
  if (top === "人物" || top === "人设" || top === "角色") {
    return { category: "character", createLabel: "新增人物" };
  }
  if (top === "设定" || top === "世界观" || top === "资料") {
    return { category: "setting", createLabel: "新建设定" };
  }
  return { category: "chapter", createLabel: "新增文档" };
}

function renderTopCategoryIcon(name: string, isOpen: boolean) {
  if (name === MANUSCRIPT_DIR_NAME) {
    return <BookBookmark size={14} weight="duotone" style={{ color: "var(--accent-primary)" }} />;
  }
  if (name === "大纲") {
    return <TreeStructure size={14} weight="duotone" style={{ color: "var(--entity-outline)" }} />;
  }
  if (name === "人物" || name === "人设" || name === "角色") {
    return <Users size={14} weight="duotone" style={{ color: "var(--entity-character)" }} />;
  }
  if (name === "设定" || name === "世界观" || name === "资料") {
    return <GlobeHemisphereWest size={14} weight="duotone" style={{ color: "var(--entity-setting)" }} />;
  }
  return isOpen ? (
    <FolderOpen size={14} weight="duotone" style={{ color: "var(--text-secondary)" }} />
  ) : (
    <Folder size={14} weight="duotone" style={{ color: "var(--text-secondary)" }} />
  );
}

export function FileTreeRow({ node, style, dragHandle }: NodeRendererProps<FileTreeNode>) {
  const data = node.data;
  const isFolder = data.kind === "folder";
  const isActive = useWorkspaceStore((s) => !isFolder && s.activeRelPath === data.relPath);
  const isDirty = useWorkspaceStore((s) => !isFolder && Boolean(s.openFiles[data.relPath]?.dirty));
  const mode: WorkspaceMode = useWorkspaceStore((s) => s.snapshot?.mode ?? "single-book");
  const bookLocked = useWorkspaceStore((s) => s.bookLocked);
  const setActiveBook = useWorkspaceStore((s) => s.setActiveBook);
  const setBottomDrawerOpen = useWorkspaceStore((s) => s.setBottomDrawerOpen);
  const rowActions = useContext(FileTreeActionsContext);

  const [plusMenuPos, setPlusMenuPos] = useState<{ top: number; left: number } | null>(null);
  const plusBtnRef = useRef<HTMLButtonElement | null>(null);
  const plusMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!plusMenuPos) return;
    const onPointerDown = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (t && !plusBtnRef.current?.contains(t) && !plusMenuRef.current?.contains(t)) {
        setPlusMenuPos(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setPlusMenuPos(null);
      }
    };
    document.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [plusMenuPos]);

  const isVault = mode === "vault";
  const isBookRoot = isVault && node.level === 0 && isFolder;
  const isBookChild = isVault && node.level > 0;
  const isTopCategoryFolder = isFolder && !isBookRoot && node.level === (isVault ? 1 : 0);
  const isCanvas = !isFolder && data.extension === ".canvas";
  const isAgentsMemory = !isFolder && data.name === AGENTS_FILENAME;
  const isCreationLog = !isFolder && data.name === CREATION_LOG_FILENAME;
  const isMarkdown = !isFolder && data.extension === ".md";
  const displayName = isFolder ? data.name : isAgentsMemory ? AGENTS_FILENAME : stripDocExtension(data.name);
  const displayTitle = isFolder ? data.relPath : stripDocExtension(data.relPath);
  const folderCat = isFolder ? inferFolderDocCategory(data.relPath, mode) : null;
  const docCount = isFolder && !isBookRoot ? countDescendantDocuments(data) : 0;

  const basePadLeft = isVault ? 6 : 4;
  const rowStyle = isBookRoot
    ? { ...style, paddingLeft: 6 }
    : {
        ...style,
        paddingLeft:
          (typeof style.paddingLeft === "number" ? style.paddingLeft : node.level * 16) +
          basePadLeft
      };

  const handleBoardDragStart = (e: DragEvent<HTMLSpanElement>) => {
    const ownerBook = data.bookId ? { id: data.bookId } : null;
    const payload: DraggedBookFilePayload = {
      relPath: data.relPath,
      bookRelPath: toBookRelPath(ownerBook, mode, data.relPath),
      name: data.name
    };
    e.dataTransfer.setData(FILE_DND_MIME, JSON.stringify(payload));
    e.dataTransfer.setData("text/plain", data.name);
    e.dataTransfer.effectAllowed = "copy";
  };

  const commitRename = (rawInput: string) => {
    const nextName = resolveInlineRenameSubmitName(rawInput, data);
    if (nextName) {
      node.submit(nextName);
    } else {
      node.reset();
    }
  };

  const handleFolderPlusClick = (e: ReactMouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (!rowActions || !folderCat) return;
    if (!isTopCategoryFolder) {
      // Second-level and deeper folders (e.g. 第一卷, 卷纲一, 主角): direct 1-click document creation
      node.open();
      rowActions.onQuickCreateDocInFolder(data, folderCat.category);
      return;
    }
    if (plusMenuPos) {
      setPlusMenuPos(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const menuWidth = 148;
    const menuHeight = 76;
    const left = Math.max(8, Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 8));
    const top =
      rect.bottom + menuHeight + 8 > window.innerHeight
        ? Math.max(8, rect.top - menuHeight - 4)
        : rect.bottom + 4;
    setPlusMenuPos({ top, left });
  };

  const handleFolderMoreClick = (e: ReactMouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    setPlusMenuPos(null);
    if (!rowActions) return;
    const rect = e.currentTarget.getBoundingClientRect();
    rowActions.onOpenRowMenu(
      data,
      Math.min(rect.left, window.innerWidth - 220),
      Math.min(rect.bottom + 4, window.innerHeight - 260)
    );
  };

  const openFileItem = () => {
    if (isCanvas) {
      // Unified Whiteboard: clicking legacy .canvas opens the bottom Whiteboard drawer
      setBottomDrawerOpen(true);
      return;
    }
    void openWorkspaceTab(data.relPath);
  };

  const handleRowClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    node.handleClick(e);
    if (!isFolder) {
      openFileItem();
      return;
    }
    if (!isBookRoot && !isTopCategoryFolder) {
      node.toggle();
      return;
    }
    if (node.isOpen) {
      node.close();
      return;
    }
    if (!(e.ctrlKey || e.metaKey)) {
      const siblings = node.parent?.children ?? node.tree.root.children ?? [];
      for (const sibling of siblings) {
        if (sibling.id !== node.id && sibling.data.kind === "folder" && sibling.isOpen) sibling.close();
      }
      if (isBookRoot) {
        const targetBookId = data.bookId || data.id;
        const currentSnap = useWorkspaceStore.getState().snapshot;
        if (!bookLocked && currentSnap?.books.some((b) => b.id === targetBookId)) {
          setActiveBook(targetBookId);
        }
      }
    }
    node.open();
  };

  return (
    <div
      ref={dragHandle}
      style={rowStyle}
      className={[
        "ns-tree-row",
        isBookRoot ? "is-book-root" : "",
        isBookRoot && node.isOpen ? "is-book-open" : "",
        isBookChild ? "is-book-child" : "",
        isTopCategoryFolder ? "is-top-category" : "",
        isAgentsMemory || isCreationLog ? "is-system-doc" : "",
        isActive ? "is-active" : "",
        node.isSelected ? "is-selected" : "",
        node.isDragging ? "is-dragging" : "",
        node.willReceiveDrop ? "is-drop-target" : ""
      ]
        .filter(Boolean)
        .join(" ")}
      onClick={handleRowClick}
      onDoubleClick={(e) => {
        e.stopPropagation();
        if (!isFolder) openFileItem();
      }}
    >
      {node.level > 0 &&
        Array.from({ length: node.level }, (_, idx) => (
          <span
            key={idx}
            className="ns-tree-indent-guide"
            style={{ left: `${basePadLeft + idx * 16 + 8}px` }}
            aria-hidden="true"
          />
        ))}

      <span className="ns-tree-chevron">
        {isFolder ? (
          node.isOpen ? <CaretDown size={12} /> : <CaretRight size={12} />
        ) : (
          <span style={{ width: 12 }} />
        )}
      </span>

      <span className="ns-tree-icon">
        {isBookRoot ? (
          <BookOpenText
            size={16}
            weight="duotone"
            style={{ color: node.isOpen ? "var(--accent-primary)" : "var(--text-secondary)" }}
          />
        ) : isTopCategoryFolder ? (
          renderTopCategoryIcon(data.name, node.isOpen)
        ) : isFolder ? (
          node.isOpen ? (
            <FolderOpen size={14} style={{ color: "var(--text-secondary)" }} />
          ) : (
            <Folder size={14} style={{ color: "var(--text-muted)" }} />
          )
        ) : isAgentsMemory ? (
          <BookOpenText size={14} weight="duotone" style={{ color: "var(--accent-primary)" }} />
        ) : isCreationLog ? (
          <ClockCounterClockwise size={14} style={{ color: "var(--text-secondary)" }} />
        ) : isCanvas ? (
          <Graph size={14} style={{ color: "var(--color-info)" }} />
        ) : (
          <FileText size={14} style={{ color: "var(--text-secondary)" }} />
        )}
      </span>

      {node.isEditing ? (
        <input
          type="text"
          className="ns-tree-rename-input"
          defaultValue={displayName}
          autoFocus
          onFocus={(e) => {
            e.currentTarget.select();
          }}
          onBlur={(e) => commitRename(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") {
              e.preventDefault();
              commitRename(e.currentTarget.value);
            } else if (e.key === "Escape") {
              e.preventDefault();
              node.reset();
            }
          }}
          onClick={(e) => e.stopPropagation()}
        />
      ) : (
        <span className="ns-tree-label" title={displayTitle}>
          <span>{displayName}</span>
          {isAgentsMemory && <span className="ns-tree-system-tag">本书记忆</span>}
        </span>
      )}

      {isDirty && <span className="ns-dirty-dot" title="未保存修改" />}

      {docCount > 0 && (
        <span className="ns-tree-folder-count" aria-label={`${docCount} 篇文档`}>
          {docCount}
        </span>
      )}

      {isFolder && !isBookRoot && !node.isEditing && rowActions && folderCat && (
        <div
          className={`ns-tree-folder-actions ${plusMenuPos ? "is-open" : ""}`}
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            ref={plusBtnRef}
            type="button"
            className="ns-tree-row-action-btn"
            title={
              isTopCategoryFolder
                ? `在「${data.name}」中新增内容或子文件夹`
                : `在「${data.name}」中${folderCat.createLabel}`
            }
            aria-label={
              isTopCategoryFolder
                ? `在「${data.name}」中新增内容或子文件夹`
                : `在「${data.name}」中${folderCat.createLabel}`
            }
            aria-haspopup={isTopCategoryFolder ? "menu" : undefined}
            aria-expanded={isTopCategoryFolder ? Boolean(plusMenuPos) : undefined}
            onClick={handleFolderPlusClick}
          >
            <Plus size={13} weight="bold" />
          </button>
          <button
            type="button"
            className="ns-tree-row-action-btn"
            title={`「${data.name}」更多操作`}
            aria-label={`「${data.name}」更多操作`}
            onClick={handleFolderMoreClick}
          >
            <DotsThree size={14} weight="bold" />
          </button>
        </div>
      )}

      {isMarkdown && !isAgentsMemory && !node.isEditing && (
        <span
          className="ns-tree-board-drag"
          draggable
          title="拖拽到白板生成绑定卡片"
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onDragStart={handleBoardDragStart}
        >
          <DotsSixVertical size={12} />
        </span>
      )}

      {plusMenuPos &&
        folderCat &&
        rowActions &&
        createPortal(
          <div
            ref={plusMenuRef}
            role="menu"
            aria-label={`${data.name} 新增选项`}
            className="ns-tree-plus-popover"
            style={{ top: plusMenuPos.top, left: plusMenuPos.left }}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              role="menuitem"
              className="ns-tree-plus-item"
              onClick={() => {
                setPlusMenuPos(null);
                node.open();
                rowActions.onQuickCreateDocInFolder(data, folderCat.category);
              }}
            >
              <FilePlus size={14} />
              <span>{folderCat.createLabel}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="ns-tree-plus-item"
              onClick={() => {
                setPlusMenuPos(null);
                node.open();
                rowActions.onPromptCreateSubfolder(data);
              }}
            >
              <FolderPlus size={14} />
              <span>新增子文件夹</span>
            </button>
          </div>,
          document.body
        )}
    </div>
  );
}

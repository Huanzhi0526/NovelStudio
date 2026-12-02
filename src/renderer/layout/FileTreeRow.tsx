import {
  BookBookmark,
  BookOpenText,
  CaretDown,
  CaretRight,
  DotsSixVertical,
  FileText,
  Folder,
  FolderOpen,
  Graph
} from "@phosphor-icons/react";
import type { DragEvent } from "react";
import type { NodeRendererProps } from "react-arborist";
import { MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import { stripDocExtension } from "../../shared/doc-templates";
import type { FileTreeNode } from "../../shared/types";
import { FILE_DND_MIME, type DraggedBookFilePayload } from "../board/board-utils";
import { toBookRelPath } from "../stores/board-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import { openWorkspaceTab } from "./dockview-bridge";
import { resolveInlineRenameSubmitName } from "./tree-utils";

export function FileTreeRow({ node, style, dragHandle }: NodeRendererProps<FileTreeNode>) {
  const activeRelPath = useWorkspaceStore((s) => s.activeRelPath);
  const openFiles = useWorkspaceStore((s) => s.openFiles);
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const bookLocked = useWorkspaceStore((s) => s.bookLocked);
  const setActiveBook = useWorkspaceStore((s) => s.setActiveBook);

  const data = node.data;
  const isFolder = data.kind === "folder";
  const isVault = snapshot?.mode === "vault";
  const isBookRoot = isVault && node.level === 0 && isFolder;
  const isBookChild = isVault && node.level > 0;
  const isCanvas = data.extension === ".canvas";
  const isMarkdown = !isFolder && data.extension === ".md";
  const isActive = !isFolder && activeRelPath === data.relPath;
  const isDirty = !isFolder && Boolean(openFiles[data.relPath]?.dirty);

  const displayName = isFolder ? data.name : stripDocExtension(data.name);
  const displayTitle = isFolder ? data.relPath : stripDocExtension(data.relPath);
  const rowStyle = isBookRoot
    ? { ...style, paddingLeft: 6 }
    : isBookChild
      ? {
          ...style,
          paddingLeft:
            (typeof style.paddingLeft === "number" ? style.paddingLeft : node.level * 16) + 6
        }
      : style;

  const handleBoardDragStart = (e: DragEvent<HTMLSpanElement>) => {
    const mode = snapshot?.mode ?? "single-book";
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

  return (
    <div
      ref={dragHandle}
      style={rowStyle}
      className={[
        "ns-tree-row",
        isBookRoot ? "is-book-root" : "",
        isBookRoot && node.isOpen ? "is-book-open" : "",
        isBookChild ? "is-book-child" : "",
        isActive ? "is-active" : "",
        node.isSelected ? "is-selected" : "",
        node.isDragging ? "is-dragging" : "",
        node.willReceiveDrop ? "is-drop-target" : ""
      ]
        .filter(Boolean)
        .join(" ")}
      onClick={(e) => {
        node.handleClick(e);
        if (isBookRoot) {
          if (node.isOpen) {
            node.close();
          } else {
            if (!(e.ctrlKey || e.metaKey)) {
              for (const sibling of node.tree.root.children ?? []) {
                if (sibling.id !== node.id && sibling.isOpen) {
                  sibling.close();
                }
              }
              const targetBookId = data.bookId || data.id;
              if (!bookLocked && snapshot?.books.some((b) => b.id === targetBookId)) {
                setActiveBook(targetBookId);
              }
            }
            node.open();
          }
        } else if (isFolder) {
          node.toggle();
        } else {
          void openWorkspaceTab(data.relPath);
        }
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        if (!isFolder) {
          void openWorkspaceTab(data.relPath);
        }
      }}
    >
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
        ) : isFolder ? (
          data.name === MANUSCRIPT_DIR_NAME ? (
            <BookBookmark
              size={14}
              weight="duotone"
              style={{ color: "var(--accent-primary)" }}
            />
          ) : node.isOpen ? (
            <FolderOpen
              size={14}
              weight="duotone"
              style={{ color: "var(--accent-primary)" }}
            />
          ) : (
            <Folder size={14} style={{ color: "var(--text-secondary)" }} />
          )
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
          {displayName}
        </span>
      )}

      {isDirty && <span className="ns-dirty-dot" title="未保存修改" />}

      {isMarkdown && !node.isEditing && (
        <span
          className="ns-tree-board-drag"
          draggable
          title="拖拽到故事看板生成绑定卡片"
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onDragStart={handleBoardDragStart}
        >
          <DotsSixVertical size={12} />
        </span>
      )}
    </div>
  );
}

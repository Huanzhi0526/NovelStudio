import type { DragEvent } from "react";
import type { NodeRendererProps } from "react-arborist";
import {
  BookMarked,
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  FolderOpen,
  GripVertical,
  LayoutGrid
} from "lucide-react";
import { MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import type { FileTreeNode } from "../../shared/types";
import { FILE_DND_MIME, type DraggedBookFilePayload } from "../board/board-utils";
import { toBookRelPath } from "../stores/board-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import { openWorkspaceTab } from "./dockview-bridge";

export function FileTreeRow({ node, style, dragHandle }: NodeRendererProps<FileTreeNode>) {
  const activeRelPath = useWorkspaceStore((s) => s.activeRelPath);
  const openFiles = useWorkspaceStore((s) => s.openFiles);
  const snapshot = useWorkspaceStore((s) => s.snapshot);

  const data = node.data;
  const isFolder = data.kind === "folder";
  const isCanvas = data.extension === ".canvas";
  const isMarkdown = !isFolder && data.extension === ".md";
  const isActive = !isFolder && activeRelPath === data.relPath;
  const isDirty = !isFolder && Boolean(openFiles[data.relPath]?.dirty);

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

  return (
    <div
      ref={dragHandle}
      style={style}
      className={[
        "ns-tree-row",
        isActive ? "is-active" : "",
        node.isSelected ? "is-selected" : "",
        node.isDragging ? "is-dragging" : "",
        node.willReceiveDrop ? "is-drop-target" : ""
      ]
        .filter(Boolean)
        .join(" ")}
      onClick={(e) => {
        node.handleClick(e);
        if (isFolder) {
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
          node.isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />
        ) : (
          <span style={{ width: 13 }} />
        )}
      </span>

      <span className="ns-tree-icon">
        {isFolder ? (
          data.name === MANUSCRIPT_DIR_NAME ? (
            <BookMarked size={14} style={{ color: "var(--accent-primary)" }} />
          ) : node.isOpen ? (
            <FolderOpen size={14} style={{ color: "var(--accent-primary)" }} />
          ) : (
            <Folder size={14} style={{ color: "var(--text-secondary)" }} />
          )
        ) : isCanvas ? (
          <LayoutGrid size={14} style={{ color: "var(--color-info)" }} />
        ) : (
          <FileText size={14} style={{ color: "var(--text-secondary)" }} />
        )}
      </span>

      {node.isEditing ? (
        <input
          type="text"
          className="ns-tree-rename-input"
          defaultValue={data.name}
          autoFocus
          onFocus={(e) => {
            const val = e.currentTarget.value;
            const dot = val.lastIndexOf(".");
            if (!isFolder && dot > 0) {
              e.currentTarget.setSelectionRange(0, dot);
            } else {
              e.currentTarget.select();
            }
          }}
          onBlur={(e) => {
            const val = e.currentTarget.value.trim();
            if (val && val !== data.name) {
              node.submit(val);
            } else {
              node.reset();
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              const val = e.currentTarget.value.trim();
              if (val && val !== data.name) {
                node.submit(val);
              } else {
                node.reset();
              }
            } else if (e.key === "Escape") {
              e.preventDefault();
              node.reset();
            }
          }}
          onClick={(e) => e.stopPropagation()}
        />
      ) : (
        <span className="ns-tree-label" title={data.relPath}>
          {data.name}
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
          <GripVertical size={12} />
        </span>
      )}
    </div>
  );
}

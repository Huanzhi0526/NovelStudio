import type { NodeRendererProps } from "react-arborist";
import {
  BookMarked,
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  FolderOpen,
  LayoutGrid
} from "lucide-react";
import { MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import type { FileTreeNode } from "../../shared/types";
import { useWorkspaceStore } from "../stores/workspace-store";
import { openWorkspaceTab } from "./dockview-bridge";

export function FileTreeRow({ node, style, dragHandle }: NodeRendererProps<FileTreeNode>) {
  const activeRelPath = useWorkspaceStore((s) => s.activeRelPath);
  const openFiles = useWorkspaceStore((s) => s.openFiles);

  const data = node.data;
  const isFolder = data.kind === "folder";
  const isCanvas = data.extension === ".canvas";
  const isActive = !isFolder && activeRelPath === data.relPath;
  const isDirty = !isFolder && Boolean(openFiles[data.relPath]?.dirty);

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
    </div>
  );
}

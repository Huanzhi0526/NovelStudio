import {
  BookPlus,
  FilePlus2,
  FolderPlus,
  LayoutGrid,
  ListOrdered,
  Pencil,
  Trash2
} from "lucide-react";
import { MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import type { BookContextInfo, FileTreeNode, WorkspaceMode } from "../../shared/types";

export interface FileTreeContextMenuProps {
  x: number;
  y: number;
  node: FileTreeNode | null;
  mode: WorkspaceMode;
  contextFolderRel: string;
  contextBook: BookContextInfo | null;
  onClose: () => void;
  onCreateBook: () => void;
  onCreateFile: (baseDirRelPath: string, ext: ".md" | ".canvas", label: string) => void;
  onCreateFolder: (baseDirRelPath: string) => void;
  onNormalizeChapters: (book: BookContextInfo, folderRelPath: string) => void;
  onRenameNode: (nodeId: string) => void;
  onDeleteNode: (node: FileTreeNode) => void;
}

function isManuscriptFolderNode(node: FileTreeNode, mode: WorkspaceMode): boolean {
  if (node.kind !== "folder") return false;
  const parts = node.relPath.split("/");
  if (mode === "single-book") {
    return parts[0] === MANUSCRIPT_DIR_NAME;
  }
  return parts.length >= 2 && parts[1] === MANUSCRIPT_DIR_NAME;
}

export function FileTreeContextMenu({
  x,
  y,
  node,
  mode,
  contextFolderRel,
  contextBook,
  onClose,
  onCreateBook,
  onCreateFile,
  onCreateFolder,
  onNormalizeChapters,
  onRenameNode,
  onDeleteNode
}: FileTreeContextMenuProps) {
  return (
    <div
      className="ns-context-menu"
      style={{ left: x, top: y }}
      onClick={(e) => e.stopPropagation()}
    >
      {mode === "vault" && (
        <button
          type="button"
          className="ns-ctx-item"
          onClick={() => {
            onClose();
            onCreateBook();
          }}
        >
          <BookPlus size={13} />
          <span>新建作品</span>
        </button>
      )}

      <button
        type="button"
        className="ns-ctx-item"
        onClick={() => {
          onClose();
          onCreateFile(contextFolderRel, ".md", "笔记");
        }}
      >
        <FilePlus2 size={13} />
        <span>新建 Markdown (.md)</span>
      </button>

      <button
        type="button"
        className="ns-ctx-item"
        onClick={() => {
          onClose();
          onCreateFile(contextFolderRel, ".canvas", "白板");
        }}
      >
        <LayoutGrid size={13} />
        <span>新建白板 (.canvas)</span>
      </button>

      <button
        type="button"
        className="ns-ctx-item"
        onClick={() => {
          onClose();
          onCreateFolder(contextFolderRel);
        }}
      >
        <FolderPlus size={13} />
        <span>新建文件夹</span>
      </button>

      {node && contextBook && isManuscriptFolderNode(node, mode) && (
        <>
          <div className="ns-ctx-sep" />
          <button
            type="button"
            className="ns-ctx-item"
            onClick={() => {
              onClose();
              onNormalizeChapters(contextBook, node.relPath);
            }}
          >
            <ListOrdered size={13} />
            <span>按当前排列顺序批量规范化章节前缀编号</span>
          </button>
        </>
      )}

      {node && (
        <>
          <div className="ns-ctx-sep" />
          <button
            type="button"
            className="ns-ctx-item"
            onClick={() => {
              onClose();
              onRenameNode(node.id);
            }}
          >
            <Pencil size={13} />
            <span>重命名</span>
          </button>
          <button
            type="button"
            className="ns-ctx-item is-danger"
            onClick={() => {
              onClose();
              onDeleteNode(node);
            }}
          >
            <Trash2 size={13} />
            <span>删除</span>
          </button>
        </>
      )}
    </div>
  );
}

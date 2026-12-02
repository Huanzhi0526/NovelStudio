import {
  ArrowSquareOut,
  BookBookmark,
  Cards,
  FilePlus,
  FolderPlus,
  ListNumbers,
  PencilSimple,
  SquaresFour,
  Trash
} from "@phosphor-icons/react";
import { MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import type { DocCreateCategory } from "../../shared/doc-templates";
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
  onOpenCreateDoc: (
    category: DocCreateCategory,
    targetDirRelPath?: string,
    targetBook?: BookContextInfo | null
  ) => void;
  onCreateFolder: (baseDirRelPath: string) => void;
  onNormalizeChapters: (book: BookContextInfo, folderRelPath: string) => void;
  onCreateCardFromFile?: (node: FileTreeNode) => void;
  onOpenEntityModal?: (node: FileTreeNode) => void;
  onRenameNode: (nodeId: string) => void;
  onDeleteNode: (node: FileTreeNode) => void;
}

function inferCategoryFromFolder(folderRel: string): DocCreateCategory {
  const segs = folderRel.split("/").filter(Boolean);
  if (segs.includes("人物") || segs.includes("人设") || segs.includes("角色")) return "character";
  if (segs.includes("设定") || segs.includes("世界观")) return "setting";
  if (segs.includes("大纲")) return "outline";
  if (segs.includes("白板")) return "canvas";
  return "chapter";
}

function isEntityDocNode(node: FileTreeNode): boolean {
  if (node.kind !== "file" || node.extension !== ".md") return false;
  const segs = node.relPath.split("/").filter(Boolean);
  return segs.some(
    (s) =>
      s === "大纲" ||
      s === "人物" ||
      s === "人设" ||
      s === "角色" ||
      s === "设定" ||
      s === "世界观"
  );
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
  onOpenCreateDoc,
  onCreateFolder,
  onNormalizeChapters,
  onCreateCardFromFile,
  onOpenEntityModal,
  onRenameNode,
  onDeleteNode
}: FileTreeContextMenuProps) {
  const isMarkdownFile = Boolean(node && node.kind === "file" && node.extension === ".md");
  const isEntityDoc = Boolean(node && isEntityDocNode(node));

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
          <BookBookmark size={14} />
          <span>新建作品</span>
        </button>
      )}

      {(mode === "single-book" || contextBook !== null) && (
        <>
          <button
            type="button"
            className="ns-ctx-item"
            onClick={() => {
              onClose();
              const cat = inferCategoryFromFolder(contextFolderRel);
              const dir =
                contextFolderRel && contextFolderRel !== contextBook?.id
                  ? contextFolderRel
                  : undefined;
              onOpenCreateDoc(cat === "canvas" ? "chapter" : cat, dir, contextBook);
            }}
          >
            <FilePlus size={14} />
            <span>新建文档</span>
          </button>

          <button
            type="button"
            className="ns-ctx-item"
            onClick={() => {
              onClose();
              const dir =
                contextFolderRel && contextFolderRel !== contextBook?.id
                  ? contextFolderRel
                  : undefined;
              onOpenCreateDoc("canvas", dir, contextBook);
            }}
          >
            <SquaresFour size={14} />
            <span>新建自由白板</span>
          </button>
        </>
      )}

      <button
        type="button"
        className="ns-ctx-item"
        onClick={() => {
          onClose();
          onCreateFolder(contextFolderRel);
        }}
      >
        <FolderPlus size={14} />
        <span>新建文件夹</span>
      </button>

      {node && isMarkdownFile && (
        <>
          <div className="ns-ctx-sep" />
          {onCreateCardFromFile && (
            <button
              type="button"
              className="ns-ctx-item"
              onClick={() => {
                onClose();
                onCreateCardFromFile(node);
              }}
            >
              <Cards size={14} />
              <span>生成卡片</span>
            </button>
          )}
          {isEntityDoc && onOpenEntityModal && (
            <button
              type="button"
              className="ns-ctx-item"
              onClick={() => {
                onClose();
                onOpenEntityModal(node);
              }}
            >
              <ArrowSquareOut size={14} />
              <span>弹窗查看 / 收到侧栏</span>
            </button>
          )}
        </>
      )}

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
            <ListNumbers size={14} />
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
            <PencilSimple size={14} />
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
            <Trash size={14} />
            <span>删除</span>
          </button>
        </>
      )}
    </div>
  );
}

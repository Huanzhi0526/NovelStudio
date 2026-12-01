import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Download,
  FileText,
  Folder,
  GitBranch,
  Link2,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  X
} from "lucide-react";
import type {
  AutoOutlineItem,
  BookContextInfo,
  BookVisualBoard,
  OutlineTreeNode,
  WorkspaceSnapshot
} from "../../shared/types";
import { useBoardStore } from "../stores/board-store";
import {
  collectBookMdChoices,
  createBoardItemId,
  isBoardLinkActiveFile,
  isBrokenBoardLink,
  openBoardLinkedFile
} from "./board-utils";
import { CommitInput } from "./CommitInput";

export interface OutlineTreeTabProps {
  board: BookVisualBoard;
  autoOutline: AutoOutlineItem[];
  outlineLoading: boolean;
  snapshot: WorkspaceSnapshot;
  activeBook: BookContextInfo;
  activeRelPath: string | null;
  isPopout?: boolean;
}

export function OutlineTreeTab({
  board,
  autoOutline,
  outlineLoading,
  snapshot,
  activeBook,
  activeRelPath,
  isPopout = false
}: OutlineTreeTabProps) {
  const patchBoard = useBoardStore((s) => s.patchBoard);
  const writeBoard = useBoardStore((s) => s.writeBoard);
  const loadAutoOutline = useBoardStore((s) => s.loadAutoOutline);

  const [collapsedIds, setCollapsedIds] = useState<Record<string, boolean>>({});
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [rebindingNodeId, setRebindingNodeId] = useState<string | null>(null);

  const mode = board.outlineTree.mode;
  const mdChoices = useMemo(
    () => collectBookMdChoices(snapshot, activeBook),
    [snapshot, activeBook]
  );

  const toggleCollapse = (id: string) => {
    setCollapsedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const setOutlineMode = (nextMode: "auto_from_files" | "custom") => {
    if (nextMode === mode) return;
    void patchBoard([{ op: "setOutlineMode", mode: nextMode }], (prev) => ({
      ...prev,
      outlineTree: { ...prev.outlineTree, mode: nextMode }
    }));
  };

  const importFromAutoOutline = () => {
    const store = useBoardStore.getState();
    const norm = (p: string | null | undefined) =>
      String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
    if (!store.board || norm(store.loadedBookRoot) !== norm(activeBook.bookRoot)) {
      return;
    }
    const importedNodes: OutlineTreeNode[] = autoOutline.map((item) => ({
      id: item.id,
      parentId: item.parentId,
      title: item.title,
      ...(item.synopsis ? { synopsis: item.synopsis } : {}),
      ...(item.bookRelPath && (item.kind === "outline" || item.kind === "chapter")
        ? { linkedRelPath: item.bookRelPath }
        : {}),
      order: item.order
    }));
    void writeBoard({
      ...store.board,
      outlineTree: {
        mode: "custom",
        nodes: importedNodes
      }
    });
  };

  const addCustomNode = (parentId: string | null) => {
    const siblings = board.outlineTree.nodes.filter((n) => n.parentId === parentId);
    const nextOrder = siblings.length > 0 ? Math.max(...siblings.map((s) => s.order)) + 1 : 0;
    const node: OutlineTreeNode = {
      id: createBoardItemId("out"),
      parentId,
      title: parentId ? "新子卷/章节节点" : "新卷纲节点",
      order: nextOrder
    };
    setEditingNodeId(node.id);
    if (parentId) {
      setCollapsedIds((prev) => ({ ...prev, [parentId]: false }));
    }
    void patchBoard([{ op: "upsertOutlineNode", node }], (prev) => ({
      ...prev,
      outlineTree: {
        ...prev.outlineTree,
        nodes: [...prev.outlineTree.nodes, node]
      }
    }));
  };

  const updateCustomNode = (node: OutlineTreeNode) => {
    void patchBoard([{ op: "upsertOutlineNode", node }], (prev) => ({
      ...prev,
      outlineTree: {
        ...prev.outlineTree,
        nodes: prev.outlineTree.nodes.map((n) => (n.id === node.id ? node : n))
      }
    }));
  };

  const deleteCustomNodeTree = (nodeId: string) => {
    const idsToDelete = new Set<string>([nodeId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const n of board.outlineTree.nodes) {
        if (n.parentId && idsToDelete.has(n.parentId) && !idsToDelete.has(n.id)) {
          idsToDelete.add(n.id);
          grew = true;
        }
      }
    }
    if (editingNodeId && idsToDelete.has(editingNodeId)) {
      setEditingNodeId(null);
    }
    const ops = Array.from(idsToDelete).map((id) => ({
      op: "deleteOutlineNode" as const,
      id
    }));
    void patchBoard(ops, (prev) => ({
      ...prev,
      outlineTree: {
        ...prev.outlineTree,
        nodes: prev.outlineTree.nodes.filter((n) => !idsToDelete.has(n.id))
      }
    }));
  };

  const autoChildrenByParent = useMemo(() => {
    const map = new Map<string | null, AutoOutlineItem[]>();
    for (const item of autoOutline) {
      const list = map.get(item.parentId) ?? [];
      list.push(item);
      map.set(item.parentId, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.order - b.order);
    }
    return map;
  }, [autoOutline]);

  const customChildrenByParent = useMemo(() => {
    const map = new Map<string | null, OutlineTreeNode[]>();
    for (const item of board.outlineTree.nodes) {
      const list = map.get(item.parentId) ?? [];
      list.push(item);
      map.set(item.parentId, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.order - b.order);
    }
    return map;
  }, [board.outlineTree.nodes]);

  const editingNode = editingNodeId
    ? board.outlineTree.nodes.find((n) => n.id === editingNodeId) ?? null
    : null;

  const renderAutoTree = (parentId: string | null, depth: number) =>
    (autoChildrenByParent.get(parentId) ?? []).map((item) => {
      const subChildren = autoChildrenByParent.get(item.id) ?? [];
      const isBranch = item.kind === "section" || item.kind === "folder";
      const isCollapsed = Boolean(collapsedIds[item.id]);
      const isFile = item.kind === "outline" || item.kind === "chapter";
      const isActive = isFile && isBoardLinkActiveFile(activeRelPath, activeBook, snapshot.mode, item.bookRelPath);

      return (
        <div key={item.id}>
          <div
            className={`ns-outline-row ${isActive ? "is-active-file" : ""} ${isBranch ? "is-branch" : ""}`}
            style={{ paddingLeft: `${10 + depth * 18}px` }}
            onClick={() => {
              if (isBranch) toggleCollapse(item.id);
              else if (item.bookRelPath) {
                void openBoardLinkedFile(activeBook, snapshot.mode, item.bookRelPath, isPopout);
              }
            }}
          >
            <span className="ns-outline-caret">
              {isBranch ? (isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />) : <FileText size={13} />}
            </span>
            {isBranch && (
              <span className="ns-outline-folder-icon">
                {item.kind === "section" ? <GitBranch size={13} /> : <Folder size={13} />}
              </span>
            )}
            <span className="ns-outline-title">{item.title}</span>
            {item.synopsis && <span className="ns-outline-synopsis">{item.synopsis}</span>}
            {typeof item.wordCount === "number" && (
              <span className="ns-outline-words">{item.wordCount.toLocaleString("zh-CN")} 字</span>
            )}
          </div>
          {!isCollapsed && subChildren.length > 0 && renderAutoTree(item.id, depth + 1)}
        </div>
      );
    });

  const renderCustomTree = (parentId: string | null, depth: number) =>
    (customChildrenByParent.get(parentId) ?? []).map((item) => {
      const subChildren = customChildrenByParent.get(item.id) ?? [];
      const isCollapsed = Boolean(collapsedIds[item.id]);
      const isActive = isBoardLinkActiveFile(activeRelPath, activeBook, snapshot.mode, item.linkedRelPath);
      const isBroken = isBrokenBoardLink(item.linkedRelPath, mdChoices);

      return (
        <div key={item.id}>
          <div
            className={`ns-outline-row ${isActive ? "is-active-file" : ""}`}
            style={{ paddingLeft: `${10 + depth * 18}px` }}
          >
            <button
              type="button"
              className="ns-icon-btn ns-card-mini-btn"
              onClick={() => toggleCollapse(item.id)}
              disabled={subChildren.length === 0}
              style={{ opacity: subChildren.length > 0 ? 1 : 0.25 }}
            >
              {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
            </button>
            <span
              className="ns-outline-title is-clickable"
              onClick={() => {
                if (item.linkedRelPath && !isBroken) {
                  void openBoardLinkedFile(activeBook, snapshot.mode, item.linkedRelPath, isPopout);
                } else if (isBroken) {
                  setRebindingNodeId(item.id);
                } else {
                  setEditingNodeId(item.id);
                }
              }}
            >
              {item.title}
            </span>
            {item.synopsis && <span className="ns-outline-synopsis">{item.synopsis}</span>}
            {item.linkedRelPath && (
              isBroken ? (
                rebindingNodeId === item.id ? (
                  <select
                    autoFocus
                    className="ns-select-compact ns-broken-rebind-select"
                    value=""
                    onClick={(e) => e.stopPropagation()}
                    onBlur={() => setRebindingNodeId(null)}
                    onChange={(e) => {
                      const val = e.target.value;
                      setRebindingNodeId(null);
                      if (val === "__unbind__") {
                        updateCustomNode({ ...item, linkedRelPath: undefined });
                      } else if (val) {
                        updateCustomNode({ ...item, linkedRelPath: val });
                      }
                    }}
                  >
                    <option value="" disabled>
                      选择现有 .md 文件重新绑定…
                    </option>
                    {mdChoices.map((ch) => (
                      <option key={ch.bookRelPath} value={ch.bookRelPath}>
                        {ch.label}
                      </option>
                    ))}
                    <option value="__unbind__">（解除失效绑定）</option>
                  </select>
                ) : (
                  <button
                    type="button"
                    className="ns-story-file-pill is-broken"
                    title={`原文件不存在：${item.linkedRelPath}，点击重新绑定`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setRebindingNodeId(item.id);
                    }}
                  >
                    <AlertTriangle size={11} />
                    <span>链接已失效 · 重新绑定</span>
                    <Link2 size={10} />
                  </button>
                )
              ) : (
                <button
                  type="button"
                  className="ns-story-file-pill"
                  onClick={() => void openBoardLinkedFile(activeBook, snapshot.mode, item.linkedRelPath!, isPopout)}
                >
                  <FileText size={11} />
                  <span>{item.linkedRelPath}</span>
                </button>
              )
            )}
            <div className="ns-outline-row-actions">
              <button type="button" className="ns-icon-btn ns-card-mini-btn" title="新增子节点" onClick={() => addCustomNode(item.id)}>
                <Plus size={11} />
              </button>
              <button type="button" className="ns-icon-btn ns-card-mini-btn" title="编辑节点" onClick={() => setEditingNodeId(item.id)}>
                <Pencil size={11} />
              </button>
              <button type="button" className="ns-icon-btn ns-card-mini-btn is-danger" title="删除节点及子节点" onClick={() => deleteCustomNodeTree(item.id)}>
                <Trash2 size={11} />
              </button>
            </div>
          </div>
          {!isCollapsed && subChildren.length > 0 && renderCustomTree(item.id, depth + 1)}
        </div>
      );
    });

  return (
    <div className="ns-board-view">
      <div className="ns-board-toolbar">
        <div className="ns-segmented" role="group" aria-label="树状卷纲模式">
          <button
            type="button"
            className={`ns-seg-btn ${mode === "auto_from_files" ? "is-active" : ""}`}
            onClick={() => setOutlineMode("auto_from_files")}
          >
            自动目录聚合
          </button>
          <button
            type="button"
            className={`ns-seg-btn ${mode === "custom" ? "is-active" : ""}`}
            onClick={() => setOutlineMode("custom")}
          >
            手动自定义编排
          </button>
        </div>

        {mode === "auto_from_files" ? (
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            onClick={() => void loadAutoOutline(activeBook.id, activeBook.bookRoot)}
            disabled={outlineLoading}
          >
            <RefreshCw size={12} />
            <span>{outlineLoading ? "扫描中…" : "重新扫描目录"}</span>
          </button>
        ) : (
          <>
            <button
              type="button"
              className="ns-btn ns-btn-compact ns-btn-primary"
              onClick={() => addCustomNode(null)}
            >
              <Plus size={12} />
              <span>新建根节点</span>
            </button>
            <button
              type="button"
              className="ns-btn ns-btn-compact"
              onClick={importFromAutoOutline}
              title="将当前大纲/正文目录骨架一键导入为可编辑树"
            >
              <Download size={12} />
              <span>从当前目录导入骨架</span>
            </button>
          </>
        )}

        <div className="ns-flex-spacer" />
        <span className="ns-board-hint">
          {mode === "auto_from_files"
            ? "按 .novel-studio/order.json 顺序展示，点击任意条目直达文档"
            : "支持多级卷纲节点与绑定 .md 跳转"}
        </span>
      </div>

      <div className="ns-outline-scroll">
        {mode === "auto_from_files" ? (
          autoOutline.length === 0 ? (
            <div className="ns-board-empty">当前作品的 大纲/ 与 正文/ 目录暂无 Markdown 文件</div>
          ) : (
            renderAutoTree(null, 0)
          )
        ) : board.outlineTree.nodes.length === 0 ? (
          <div className="ns-board-empty">
            暂无自定义卷纲节点，可点击「新建根节点」或「从当前目录导入骨架」
          </div>
        ) : (
          renderCustomTree(null, 0)
        )}
      </div>

      {mode === "custom" && editingNode && (
        <div className="ns-inspector-bar">
          <div className="ns-inspector-field">
            <label>标题</label>
            <CommitInput
              key={`${editingNode.id}-title`}
              value={editingNode.title}
              required
              onCommit={(v) => updateCustomNode({ ...editingNode, title: v })}
            />
          </div>

          <div className="ns-inspector-field is-wide">
            <label>梗概</label>
            <CommitInput
              key={`${editingNode.id}-synopsis`}
              placeholder="卷/章概要说明…"
              value={editingNode.synopsis ?? ""}
              onCommit={(v) =>
                updateCustomNode({
                  ...editingNode,
                  synopsis: v.trim() || undefined
                })
              }
            />
          </div>

          <div className="ns-inspector-field is-wide">
            <label>绑定 .md</label>
            <select
              className="ns-select-compact"
              value={editingNode.linkedRelPath ?? ""}
              onChange={(e) =>
                updateCustomNode({
                  ...editingNode,
                  linkedRelPath: e.target.value || undefined
                })
              }
            >
              <option value="">（不绑定文件）</option>
              {editingNode.linkedRelPath && isBrokenBoardLink(editingNode.linkedRelPath, mdChoices) && (
                <option value={editingNode.linkedRelPath}>[链接已失效] {editingNode.linkedRelPath}</option>
              )}
              {mdChoices.map((ch) => (
                <option key={ch.bookRelPath} value={ch.bookRelPath}>
                  {ch.label}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            className="ns-icon-btn"
            title="关闭编辑栏"
            onClick={() => setEditingNodeId(null)}
          >
            <X size={13} />
          </button>
        </div>
      )}
    </div>
  );
}

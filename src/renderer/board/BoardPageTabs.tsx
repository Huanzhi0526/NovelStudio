import { useState } from "react";
import { GitBranch, Plus, X } from "@phosphor-icons/react";
import type { StoryCanvasPage } from "../../shared/types";
import { useBoardStore } from "../stores/board-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import { createBoardItemId } from "./board-utils";

export interface BoardPageTabsProps {
  activePageId?: string;
  onSelectPage?: (pageId: string) => void;
}

export function BoardPageTabs({ activePageId, onSelectPage }: BoardPageTabsProps) {
  const board = useBoardStore((s) => s.board);
  const patchBoard = useBoardStore((s) => s.patchBoard);
  const setPromptDialog = useWorkspaceStore((s) => s.setPromptDialog);

  const [editingPageId, setEditingPageId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");

  if (!board || board.pages.length === 0) {
    return (
      <div className="ns-drawer-tabs">
        <span className="ns-drawer-tab is-active">
          <GitBranch size={13} />
          <span>故事线画布</span>
        </span>
      </div>
    );
  }

  const resolvedActiveId =
    activePageId && board.pages.some((p) => p.id === activePageId)
      ? activePageId
      : board.activePageId;

  const handleSelectPage = (pageId: string) => {
    if (onSelectPage) {
      onSelectPage(pageId);
      return;
    }
    if (pageId === board.activePageId) return;
    void patchBoard([{ op: "setActivePage", id: pageId }], (prev) => ({
      ...prev,
      activePageId: pageId
    }));
  };

  const handleAddPage = () => {
    const newPage: StoryCanvasPage = {
      id: createBoardItemId("page"),
      name: `支线画布 ${board.pages.length + 1}`,
      edgeStyle: "polyline",
      frames: [],
      placements: [],
      edges: []
    };
    void patchBoard(
      [
        { op: "upsertPage", page: newPage },
        { op: "setActivePage", id: newPage.id }
      ],
      (prev) => ({
        ...prev,
        activePageId: newPage.id,
        pages: [...prev.pages, newPage]
      })
    );
    onSelectPage?.(newPage.id);
    setEditingPageId(newPage.id);
    setDraftName(newPage.name);
  };

  const commitRename = (page: StoryCanvasPage) => {
    const trimmed = draftName.trim();
    setEditingPageId(null);
    if (!trimmed || trimmed === page.name) return;
    const updated: StoryCanvasPage = { ...page, name: trimmed };
    void patchBoard([{ op: "upsertPage", page: updated }], (prev) => ({
      ...prev,
      pages: prev.pages.map((p) => (p.id === page.id ? updated : p))
    }));
  };

  const performDeletePage = (page: StoryCanvasPage) => {
    if (board.pages.length <= 1) return;
    const remaining = board.pages.filter((p) => p.id !== page.id);
    const nextActiveId =
      resolvedActiveId === page.id ? remaining[0].id : resolvedActiveId;
    void patchBoard([{ op: "deletePage", id: page.id }], (prev) => ({
      ...prev,
      activePageId: prev.activePageId === page.id ? remaining[0].id : prev.activePageId,
      pages: remaining
    }));
    onSelectPage?.(nextActiveId);
  };

  const handleDeletePage = (page: StoryCanvasPage) => {
    if (board.pages.length <= 1) return;
    const itemCount = page.placements.length + page.frames.length;
    if (itemCount === 0) {
      performDeletePage(page);
      return;
    }
    setPromptDialog({
      kind: "confirm",
      title: "删除故事线画布",
      message: `确定删除画布「${page.name}」吗？该页内的 ${page.placements.length} 张卡片排布、${page.frames.length} 个画框与连线将被移除（卡片盒原件不受影响）。`,
      confirmLabel: "删除画布",
      danger: true,
      onConfirm: () => performDeletePage(page)
    });
  };

  return (
    <div className="ns-drawer-tabs ns-board-page-tabs" role="tablist" aria-label="故事线画布页签">
      {board.pages.map((page) => {
        const active = resolvedActiveId === page.id;
        const isEditing = editingPageId === page.id;

        if (isEditing) {
          return (
            <input
              key={page.id}
              type="text"
              autoFocus
              className="ns-board-page-rename"
              value={draftName}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => setDraftName(e.target.value)}
              onBlur={() => commitRename(page)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitRename(page);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setEditingPageId(null);
                }
              }}
              aria-label="重命名画布"
            />
          );
        }

        return (
          <div
            key={page.id}
            role="tab"
            tabIndex={0}
            aria-selected={active}
            className={`ns-drawer-tab ns-board-page-tab ${active ? "is-active" : ""}`}
            title="单击切换画布 · 双击重命名"
            onClick={() => handleSelectPage(page.id)}
            onDoubleClick={(e) => {
              e.stopPropagation();
              setEditingPageId(page.id);
              setDraftName(page.name);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                handleSelectPage(page.id);
              }
            }}
          >
            <GitBranch size={12} />
            <span>{page.name}</span>
            {board.pages.length > 1 && (
              <button
                type="button"
                className="ns-board-page-close"
                title={`删除画布「${page.name}」`}
                aria-label={`删除画布 ${page.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  handleDeletePage(page);
                }}
              >
                <X size={11} />
              </button>
            )}
          </div>
        );
      })}

      <button
        type="button"
        className="ns-icon-btn ns-board-page-add"
        title="新建支线故事线画布"
        aria-label="新建支线画布"
        onClick={handleAddPage}
      >
        <Plus size={13} />
      </button>
    </div>
  );
}

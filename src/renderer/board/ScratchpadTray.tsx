import { useState, type DragEvent } from "react";
import {
  ArrowLeftToLine,
  FileText,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Plus,
  StickyNote,
  Trash2
} from "lucide-react";
import { stripDocExtension } from "../../shared/doc-templates";
import type {
  BookContextInfo,
  BookVisualBoard,
  StoryBoardNode,
  StoryCanvasPage,
  StoryScratchCard,
  WorkspaceSnapshot
} from "../../shared/types";
import { useBoardStore } from "../stores/board-store";
import {
  createBoardItemId,
  FILE_DND_MIME,
  openBoardLinkedFile,
  resolveBoardColor,
  SCRATCH_DND_MIME,
  type DraggedBookFilePayload,
  type DraggedScratchCardPayload
} from "./board-utils";
import { CommitInput } from "./CommitInput";

export const CANVAS_CARD_TO_SCRATCH_MIME = "application/x-novel-studio-canvas-card";

export interface ScratchpadTrayProps {
  board: BookVisualBoard;
  page: StoryCanvasPage;
  snapshot: WorkspaceSnapshot;
  activeBook: BookContextInfo;
  isPopout?: boolean;
}

export function ScratchpadTray({
  board,
  page,
  snapshot,
  activeBook,
  isPopout = false
}: ScratchpadTrayProps) {
  const scratchpadOpen = useBoardStore((s) => s.scratchpadOpen);
  const toggleScratchpad = useBoardStore((s) => s.toggleScratchpad);
  const summariesByRelPath = useBoardStore((s) => s.summariesByRelPath);
  const patchBoard = useBoardStore((s) => s.patchBoard);
  const loadOutlinePresetData = useBoardStore((s) => s.loadOutlinePresetData);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  if (!scratchpadOpen) {
    return (
      <div className="ns-scratch-rail">
        <button
          type="button"
          className="ns-scratch-rail-btn"
          title="展开暂存便签槽"
          aria-label="展开暂存便签槽"
          onClick={toggleScratchpad}
        >
          <PanelRightOpen size={14} />
          <span className="ns-scratch-rail-label">便签</span>
          {board.scratchpad.length > 0 && (
            <span className="ns-scratch-rail-count">{board.scratchpad.length}</span>
          )}
        </button>
      </div>
    );
  }

  const handleAddBlankScratch = () => {
    const card: StoryScratchCard = {
      id: createBoardItemId("sc"),
      title: `待排灵感 ${board.scratchpad.length + 1}`,
      summary: ""
    };
    void patchBoard([{ op: "upsertScratchCard", card }], (prev) => ({
      ...prev,
      scratchpad: [...prev.scratchpad, card]
    }));
    setEditingId(card.id);
  };

  const handleUpdateScratch = (nextCard: StoryScratchCard) => {
    void patchBoard([{ op: "upsertScratchCard", card: nextCard }], (prev) => ({
      ...prev,
      scratchpad: prev.scratchpad.map((c) => (c.id === nextCard.id ? nextCard : c))
    }));
  };

  const handleDeleteScratch = (id: string) => {
    if (editingId === id) setEditingId(null);
    void patchBoard([{ op: "deleteScratchCard", id }], (prev) => ({
      ...prev,
      scratchpad: prev.scratchpad.filter((c) => c.id !== id)
    }));
  };

  const handlePlaceOnCanvas = (card: StoryScratchCard) => {
    const existingCount = page.nodes.filter((n) => !n.parentId).length;
    const newNode: StoryBoardNode = {
      id: createBoardItemId("card"),
      kind: "card",
      title: card.title,
      ...(card.summary ? { summary: card.summary } : {}),
      ...(card.linkedRelPath ? { linkedRelPath: card.linkedRelPath } : {}),
      ...(card.color ? { color: card.color } : {}),
      position: {
        x: 80 + (existingCount % 4) * 260,
        y: 80 + Math.floor(existingCount / 4) * 150
      }
    };
    void patchBoard(
      [
        { op: "upsertNode", pageId: page.id, node: newNode },
        { op: "deleteScratchCard", id: card.id }
      ],
      (prev) => ({
        ...prev,
        pages: prev.pages.map((p) =>
          p.id === page.id ? { ...p, nodes: [...p.nodes, newNode] } : p
        ),
        scratchpad: prev.scratchpad.filter((c) => c.id !== card.id)
      })
    );
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    const types = Array.from(e.dataTransfer.types);
    if (types.includes(FILE_DND_MIME) || types.includes(CANVAS_CARD_TO_SCRATCH_MIME)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      setDragOver(true);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    setDragOver(false);
    const fileRaw = e.dataTransfer.getData(FILE_DND_MIME);
    if (fileRaw) {
      e.preventDefault();
      try {
        const payload = JSON.parse(fileRaw) as DraggedBookFilePayload;
        if (!payload.bookRelPath.toLowerCase().endsWith(".md")) return;
        const card: StoryScratchCard = {
          id: createBoardItemId("sc"),
          title: stripDocExtension(payload.name),
          linkedRelPath: payload.bookRelPath
        };
        void patchBoard([{ op: "upsertScratchCard", card }], (prev) => ({
          ...prev,
          scratchpad: [...prev.scratchpad, card]
        }));
        void loadOutlinePresetData(activeBook.id, activeBook.bookRoot, {
          sourceDir: page.presetSourceDir,
          relPaths: [payload.bookRelPath]
        });
      } catch {
        // ignore invalid drag payload
      }
      return;
    }

    const canvasRaw = e.dataTransfer.getData(CANVAS_CARD_TO_SCRATCH_MIME);
    if (canvasRaw) {
      e.preventDefault();
      try {
        const { nodeId } = JSON.parse(canvasRaw) as { nodeId: string };
        const target = page.nodes.find((n) => n.id === nodeId && n.kind === "card");
        if (!target) return;
        const card: StoryScratchCard = {
          id: createBoardItemId("sc"),
          title: target.title,
          ...(target.summary ? { summary: target.summary } : {}),
          ...(target.linkedRelPath ? { linkedRelPath: target.linkedRelPath } : {}),
          ...(target.color ? { color: target.color } : {})
        };
        void patchBoard(
          [
            { op: "upsertScratchCard", card },
            { op: "deleteNode", pageId: page.id, id: target.id }
          ],
          (prev) => ({
            ...prev,
            scratchpad: [...prev.scratchpad, card],
            pages: prev.pages.map((p) =>
              p.id === page.id
                ? {
                    ...p,
                    nodes: p.nodes.filter((n) => n.id !== target.id),
                    edges: p.edges.filter((ed) => ed.source !== target.id && ed.target !== target.id)
                  }
                : p
            )
          })
        );
      } catch {
        // ignore
      }
    }
  };

  return (
    <aside
      className={`ns-scratchpad-tray ${dragOver ? "is-drag-over" : ""}`}
      aria-label="暂存便签槽"
      onDragOver={handleDragOver}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
    >
      <div className="ns-scratchpad-header">
        <div className="ns-scratchpad-title">
          <StickyNote size={13} style={{ color: "var(--accent-primary)" }} />
          <span>暂存便签槽</span>
          <span className="ns-story-group-count">{board.scratchpad.length}</span>
        </div>
        <div className="ns-scratchpad-actions">
          <button
            type="button"
            className="ns-icon-btn"
            title="新建待用便签"
            aria-label="新建暂存便签"
            onClick={handleAddBlankScratch}
          >
            <Plus size={13} />
          </button>
          <button
            type="button"
            className="ns-icon-btn"
            title="收起暂存便签槽"
            aria-label="收起暂存便签槽"
            onClick={toggleScratchpad}
          >
            <PanelRightClose size={13} />
          </button>
        </div>
      </div>

      <div className="ns-scratchpad-list">
        {board.scratchpad.length === 0 ? (
          <div className="ns-scratchpad-empty">
            <p>暂无暂存便签</p>
            <span>可从左侧目录树拖入大纲文档，或点右上角 + 随手记下待排灵感</span>
          </div>
        ) : (
          board.scratchpad.map((card) => {
            const accent = resolveBoardColor(card.color) ?? "var(--accent-primary)";
            const docPreview = card.linkedRelPath
              ? summariesByRelPath[card.linkedRelPath]
              : undefined;
            const snippet = card.summary?.trim() || docPreview?.trim() || "";
            const isEditing = editingId === card.id;

            return (
              <div
                key={card.id}
                className="ns-scratch-card"
                style={{ borderLeftColor: accent }}
                draggable={!isEditing}
                onDragStart={(e) => {
                  const payload: DraggedScratchCardPayload = { scratchId: card.id };
                  e.dataTransfer.setData(SCRATCH_DND_MIME, JSON.stringify(payload));
                  e.dataTransfer.setData("text/plain", card.title);
                  e.dataTransfer.effectAllowed = "move";
                }}
              >
                <div className="ns-scratch-card-head">
                  {isEditing ? (
                    <CommitInput
                      value={card.title}
                      required
                      className="ns-input-compact ns-scratch-edit-input"
                      ariaLabel="便签标题"
                      onCommit={(val) => {
                        handleUpdateScratch({ ...card, title: val });
                        setEditingId(null);
                      }}
                    />
                  ) : (
                    <span className="ns-scratch-card-title ns-ellipsis">{card.title}</span>
                  )}

                  <div className="ns-scratch-card-btns">
                    <button
                      type="button"
                      className="ns-icon-btn ns-card-mini-btn"
                      title="放入故事线画布"
                      onClick={() => handlePlaceOnCanvas(card)}
                    >
                      <ArrowLeftToLine size={11} />
                    </button>
                    <button
                      type="button"
                      className="ns-icon-btn ns-card-mini-btn"
                      title="编辑便签"
                      onClick={() => setEditingId(isEditing ? null : card.id)}
                    >
                      <Pencil size={11} />
                    </button>
                    <button
                      type="button"
                      className="ns-icon-btn ns-card-mini-btn is-danger"
                      title="删除便签"
                      onClick={() => handleDeleteScratch(card.id)}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                </div>

                {isEditing ? (
                  <CommitInput
                    value={card.summary ?? ""}
                    placeholder="填写一句灵感梗概…"
                    className="ns-input-compact ns-scratch-edit-input"
                    ariaLabel="便签梗概"
                    onCommit={(val) =>
                      handleUpdateScratch({
                        ...card,
                        summary: val.trim() ? val.trim() : undefined
                      })
                    }
                  />
                ) : (
                  snippet && <p className="ns-scratch-card-summary">{snippet}</p>
                )}

                {card.linkedRelPath && (
                  <button
                    type="button"
                    className="ns-scratch-file-link"
                    title={`打开 ${card.linkedRelPath}`}
                    onClick={() =>
                      void openBoardLinkedFile(
                        activeBook,
                        snapshot.mode,
                        card.linkedRelPath!,
                        isPopout
                      )
                    }
                  >
                    <FileText size={10} />
                    <span className="ns-ellipsis">{card.linkedRelPath}</span>
                  </button>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}

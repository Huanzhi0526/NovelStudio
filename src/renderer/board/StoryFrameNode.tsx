import { useEffect, useState } from "react";
import { Palette, Trash } from "@phosphor-icons/react";
import {
  NodeResizer,
  type Node,
  type NodeProps,
  type ResizeDragEvent,
  type ResizeParams
} from "@xyflow/react";
import type { BookCardColor } from "../../shared/types";
import { CARD_PALETTE_OPTIONS } from "./board-utils";

export interface StoryFrameNodeData extends Record<string, unknown> {
  frameId: string;
  title: string;
  color?: BookCardColor;
  onUpdateFrame: (
    frameId: string,
    patch: { title?: string; color?: BookCardColor }
  ) => void;
  onDeleteFrame: (frameId: string) => void;
  onResizeFrameLive: (
    frameId: string,
    width: number,
    height: number,
    x: number,
    y: number
  ) => void;
  onResizeFrameEnd: (
    frameId: string,
    width: number,
    height: number,
    x: number,
    y: number
  ) => void;
}

export type StoryFrameFlowNode = Node<StoryFrameNodeData, "storyFrame">;

export function StoryFrameNode({ data, selected }: NodeProps<StoryFrameFlowNode>) {
  const [editingTitle, setEditingTitle] = useState(false);
  const [draftTitle, setDraftTitle] = useState(data.title);
  const [paletteOpen, setPaletteOpen] = useState(false);

  useEffect(() => {
    setDraftTitle(data.title);
  }, [data.title]);

  const colorKey: BookCardColor = data.color ?? "gray";

  const commitTitle = () => {
    setEditingTitle(false);
    const trimmed = draftTitle.trim();
    if (!trimmed) {
      setDraftTitle(data.title);
      return;
    }
    if (trimmed !== data.title) {
      data.onUpdateFrame(data.frameId, { title: trimmed });
    }
  };

  return (
    <>
      <NodeResizer
        isVisible={Boolean(selected)}
        minWidth={200}
        minHeight={140}
        lineClassName="ns-frame-resize-line"
        handleClassName="ns-frame-resize-handle"
        onResize={(_event: ResizeDragEvent, params: ResizeParams) => {
          data.onResizeFrameLive(
            data.frameId,
            Math.round(params.width),
            Math.round(params.height),
            Math.round(params.x),
            Math.round(params.y)
          );
        }}
        onResizeEnd={(_event: ResizeDragEvent, params: ResizeParams) => {
          data.onResizeFrameEnd(
            data.frameId,
            Math.round(params.width),
            Math.round(params.height),
            Math.round(params.x),
            Math.round(params.y)
          );
        }}
      />

      <div
        className={`ns-story-frame ${selected ? "is-selected" : ""}`}
        data-card-color={colorKey}
      >
        {/* Interactive edge hit strips so clicking any border selects the frame while center remains pass-through */}
        <div className="ns-story-frame-hit ns-story-frame-hit-top" />
        <div className="ns-story-frame-hit ns-story-frame-hit-right" />
        <div className="ns-story-frame-hit ns-story-frame-hit-bottom" />
        <div className="ns-story-frame-hit ns-story-frame-hit-left" />

        <div className="ns-story-frame-header" title="拖动标题栏可连同框内卡片一起移动 · 双击标题改名">
          {editingTitle ? (
            <input
              type="text"
              autoFocus
              className="ns-story-frame-title-input nodrag"
              value={draftTitle}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => setDraftTitle(e.target.value)}
              onBlur={commitTitle}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitTitle();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setDraftTitle(data.title);
                  setEditingTitle(false);
                }
              }}
              aria-label="画框名称"
            />
          ) : (
            <span
              className="ns-story-frame-title ns-ellipsis"
              onDoubleClick={(e) => {
                e.stopPropagation();
                setEditingTitle(true);
                setDraftTitle(data.title);
              }}
            >
              {data.title}
            </span>
          )}

          <div className="ns-story-frame-actions nodrag">
            <div className="ns-frame-palette-wrap">
              <button
                type="button"
                className="ns-icon-btn ns-card-mini-btn"
                title="切换画框色标"
                aria-label="切换画框色标"
                onClick={(e) => {
                  e.stopPropagation();
                  setPaletteOpen((prev) => !prev);
                }}
              >
                <Palette size={12} />
              </button>

              {paletteOpen && (
                <div
                  className="ns-frame-palette-popover"
                  onClick={(e) => e.stopPropagation()}
                >
                  {CARD_PALETTE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`ns-color-dot ${colorKey === opt.id ? "is-selected" : ""}`}
                      style={{
                        backgroundColor: opt.bgVar,
                        borderColor: opt.borderVar
                      }}
                      title={opt.name}
                      onClick={() => {
                        data.onUpdateFrame(data.frameId, { color: opt.id });
                        setPaletteOpen(false);
                      }}
                    />
                  ))}
                </div>
              )}
            </div>

            <button
              type="button"
              className="ns-icon-btn ns-card-mini-btn is-danger"
              title="删除画框（保留框内卡片）"
              aria-label="删除画框"
              onClick={(e) => {
                e.stopPropagation();
                data.onDeleteFrame(data.frameId);
              }}
            >
              <Trash size={12} />
            </button>
          </div>
        </div>
      </div>
    </>
  );
}

import { memo, useEffect, useRef, useState } from "react";
import { Palette, Trash } from "@phosphor-icons/react";
import {
  NodeResizer,
  type NodeProps,
  type ResizeDragEvent,
  type ResizeParams
} from "@xyflow/react";
import type { BookCardColor } from "../../shared/types";
import { CARD_PALETTE_OPTIONS } from "./board-utils";
import type { StoryFrameFlowNode, StoryFrameNodeData } from "./board-flow-builder";

export type { StoryFrameFlowNode, StoryFrameNodeData };

export const StoryFrameNode = memo(function StoryFrameNode({
  data,
  selected
}: NodeProps<StoryFrameFlowNode>) {
  const [editingTitle, setEditingTitle] = useState(false);
  const [draftTitle, setDraftTitle] = useState(data.title);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const paletteWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!paletteOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (paletteWrapRef.current && !paletteWrapRef.current.contains(e.target as Node)) {
        setPaletteOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPaletteOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [paletteOpen]);

  useEffect(() => {
    setDraftTitle(data.title);
  }, [data.title]);

  useEffect(() => {
    if (data.renameRequestVersion && data.renameRequestVersion > 0) {
      setDraftTitle(data.title);
      setEditingTitle(true);
    }
  }, [data.renameRequestVersion]);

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
        {/* Interactive inner-edge hit strips + header drag zone; center remains pass-through */}
        <div className="ns-story-frame-hit ns-story-frame-hit-top ns-story-frame-drag-zone" />
        <div className="ns-story-frame-hit ns-story-frame-hit-right ns-story-frame-drag-zone" />
        <div className="ns-story-frame-hit ns-story-frame-hit-bottom ns-story-frame-drag-zone" />
        <div className="ns-story-frame-hit ns-story-frame-hit-left ns-story-frame-drag-zone" />

        <div
          className="ns-story-frame-header ns-story-frame-drag-zone"
          title="拖动标题栏或边框可连同框内卡片一起移动 · 双击标题改名"
        >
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
                if (e.nativeEvent.isComposing) return;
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
            <div ref={paletteWrapRef} className="ns-frame-palette-wrap">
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
});

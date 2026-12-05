import { memo } from "react";
import { ArrowsOutSimple, PencilSimple, PushPin, X } from "@phosphor-icons/react";
import {
  Handle,
  NodeResizer,
  Position,
  useViewportStore,
  type NodeProps,
  type ResizeDragEvent,
  type ResizeParams
} from "@xyflow/react";
import { useCardStore } from "../stores/card-store";
import type {
  StickyStoryCardFlowNode,
  StickyStoryCardNodeData
} from "./board-flow-builder";
import { selectShowBody } from "./sticky-card-helpers";
import { StickyStoryCardFooter } from "./StickyStoryCardFooter";
import { useStickyCardInlineEdit } from "./useStickyCardInlineEdit";

export type { StickyStoryCardFlowNode, StickyStoryCardNodeData };

function CardHandles() {
  return (
    <>
      <Handle id="top" type="source" position={Position.Top} className="ns-flow-handle" />
      <Handle id="right" type="source" position={Position.Right} className="ns-flow-handle" />
      <Handle id="bottom" type="source" position={Position.Bottom} className="ns-flow-handle" />
      <Handle id="left" type="source" position={Position.Left} className="ns-flow-handle" />
    </>
  );
}

export const StickyStoryCardNode = memo(function StickyStoryCardNode({
  data,
  selected
}: NodeProps<StickyStoryCardFlowNode>) {
  const showBody = useViewportStore(selectShowBody);
  const isFloatingPinned = useCardStore((s) =>
    data.card ? s.floatingCardIds.includes(data.card.id) : false
  );
  const card = data.card;
  const color = card?.color ?? "yellow";

  const {
    isInlineEditing,
    draftTitle,
    setDraftTitle,
    draftContent,
    setDraftContent,
    cardRootRef,
    titleInputRef,
    bodyTextareaRef,
    composingRef,
    latestDraftRef,
    startInlineEditing,
    commitAndExit,
    cancelAndExit,
    handleInlineContainerBlur
  } = useStickyCardInlineEdit(data);

  const resizer = (
    <NodeResizer
      isVisible={Boolean(selected)}
      minWidth={150}
      minHeight={120}
      maxWidth={480}
      maxHeight={420}
      lineClassName="ns-card-resize-line"
      handleClassName="ns-card-resize-handle"
      onResize={(_event: ResizeDragEvent, params: ResizeParams) => {
        data.onResizeCardLive(
          data.placementId,
          Math.round(params.width),
          Math.round(params.height),
          Math.round(params.x),
          Math.round(params.y)
        );
      }}
      onResizeEnd={(_event: ResizeDragEvent, params: ResizeParams) => {
        data.onResizeCardEnd(
          data.placementId,
          Math.round(params.width),
          Math.round(params.height),
          Math.round(params.x),
          Math.round(params.y)
        );
      }}
    />
  );

  if (!card) {
    return (
      <>
        {resizer}
        <div
          className={`ns-sticky-card is-missing ${selected ? "is-selected" : ""}`}
          data-card-color="gray"
        >
          <CardHandles />
          <div className="ns-sticky-card-strip" />
          <div className="ns-sticky-card-inner">
            <div className="ns-sticky-card-head">
              <span className="ns-sticky-card-title">卡片已不在卡片盒</span>
              <button
                type="button"
                className="ns-icon-btn ns-card-mini-btn nodrag"
                title="从画布移除"
                aria-label="从画布移除"
                onClick={(e) => {
                  e.stopPropagation();
                  data.onRemovePlacement(data.placementId);
                }}
              >
                <X size={12} />
              </button>
            </div>
            {showBody && (
              <p className="ns-sticky-card-body is-placeholder">
                原卡片可能已被删除，可点击右上角移除此占位节点。
              </p>
            )}
          </div>
        </div>
      </>
    );
  }

  const origin = card.origin;
  const effectiveBody = card.content.trim() || data.docPreview?.trim() || "";
  const isDocOrigin = origin.kind === "doc-excerpt" || origin.kind === "doc-whole";

  const handleCardDoubleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isInlineEditing) return;
    if (isDocOrigin && !data.isBrokenLink) {
      data.onOpenFile(origin.relPath);
      return;
    }
    const target = e.target as HTMLElement | null;
    const clickedTitle = Boolean(target?.closest(".ns-sticky-card-title"));
    startInlineEditing(clickedTitle ? "title" : "body");
  };

  const handleOpenDetailModal = (e: React.MouseEvent) => {
    e.stopPropagation();
    let initialDraft: { title: string; content: string } | undefined;
    if (isInlineEditing) {
      initialDraft = {
        title: latestDraftRef.current.title.trim() || card.title || "未命名卡片",
        content: latestDraftRef.current.content
      };
      commitAndExit();
    }
    if (data.onOpenDetailModal) {
      data.onOpenDetailModal(data.placementId, initialDraft);
    } else {
      data.onEditPlacement(data.placementId);
    }
  };

  return (
    <>
      {resizer}
      <div
        ref={cardRootRef}
        className={[
          "ns-sticky-card",
          selected ? "is-selected" : "",
          isInlineEditing ? "is-inline-editing" : "",
          data.isActiveFile ? "is-active-file" : "",
          !showBody && !isInlineEditing ? "is-zoomed-out" : ""
        ]
          .filter(Boolean)
          .join(" ")}
        data-card-color={color}
        onDoubleClick={handleCardDoubleClick}
        title={
          isInlineEditing
            ? undefined
            : isDocOrigin && !data.isBrokenLink
              ? `双击打开 ${origin.relPath}`
              : `${card.title}（双击原位编辑）`
        }
      >
        <CardHandles />
        <div className="ns-sticky-card-strip" />

        <div
          className="ns-sticky-card-inner"
          onBlur={isInlineEditing ? handleInlineContainerBlur : undefined}
        >
          <div className="ns-sticky-card-head">
            {isInlineEditing ? (
              <input
                ref={titleInputRef}
                type="text"
                className="ns-sticky-inline-title nodrag nowheel nopan"
                value={draftTitle}
                placeholder="卡片标题…"
                aria-label="卡片标题"
                onChange={(e) => setDraftTitle(e.target.value)}
                onCompositionStart={() => {
                  composingRef.current = true;
                }}
                onCompositionEnd={() => {
                  composingRef.current = false;
                }}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (composingRef.current || e.nativeEvent.isComposing) return;
                  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                    e.preventDefault();
                    commitAndExit();
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    bodyTextareaRef.current?.focus();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    cancelAndExit();
                  }
                }}
              />
            ) : (
              <div className="ns-sticky-card-title">{card.title}</div>
            )}

            <div className="ns-sticky-card-actions nodrag">
              {!isInlineEditing && (
                <button
                  type="button"
                  className="ns-icon-btn ns-card-mini-btn"
                  title="原位编辑"
                  aria-label="原位编辑"
                  onClick={(e) => {
                    e.stopPropagation();
                    startInlineEditing("body");
                  }}
                >
                  <PencilSimple size={12} />
                </button>
              )}
              <button
                type="button"
                className="ns-icon-btn ns-card-mini-btn"
                title="展开编辑"
                aria-label="展开编辑"
                onClick={handleOpenDetailModal}
              >
                <ArrowsOutSimple size={12} />
              </button>
              {!data.isPopout && (
                <button
                  type="button"
                  className={`ns-icon-btn ns-card-mini-btn ${isFloatingPinned ? "is-pinned" : ""}`}
                  title={isFloatingPinned ? "取消置顶悬浮便签" : "钉为悬浮便签"}
                  aria-label={isFloatingPinned ? "取消置顶悬浮便签" : "钉为悬浮便签"}
                  onClick={(e) => {
                    e.stopPropagation();
                    data.onPinCard(card.id);
                  }}
                >
                  <PushPin size={12} weight={isFloatingPinned ? "fill" : "regular"} />
                </button>
              )}
              <button
                type="button"
                className="ns-icon-btn ns-card-mini-btn is-remove"
                title="从当前画布移除（不删除卡片盒原件）"
                aria-label="从当前画布移除"
                onClick={(e) => {
                  e.stopPropagation();
                  if (isInlineEditing) cancelAndExit();
                  data.onRemovePlacement(data.placementId);
                }}
              >
                <X size={12} />
              </button>
            </div>
          </div>

          {isInlineEditing ? (
            <textarea
              ref={bodyTextareaRef}
              className="ns-sticky-inline-body nodrag nowheel nopan"
              value={draftContent}
              placeholder="输入内容…（Ctrl/Cmd+Enter 保存，Esc 取消）"
              aria-label="卡片内容"
              onChange={(e) => setDraftContent(e.target.value)}
              onCompositionStart={() => {
                composingRef.current = true;
              }}
              onCompositionEnd={() => {
                composingRef.current = false;
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (composingRef.current || e.nativeEvent.isComposing) return;
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                  e.preventDefault();
                  commitAndExit();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  cancelAndExit();
                }
              }}
            />
          ) : (
            showBody && (
              <>
                {effectiveBody ? (
                  <p className="ns-sticky-card-body">{effectiveBody}</p>
                ) : (
                  <p className="ns-sticky-card-body is-placeholder">双击直接输入内容…</p>
                )}

                <StickyStoryCardFooter
                  origin={origin}
                  isBrokenLink={data.isBrokenLink}
                  onOpenFile={data.onOpenFile}
                  onBrokenLinkClick={handleOpenDetailModal}
                  onFocusBoardTarget={data.onFocusBoardTarget}
                />
              </>
            )
          )}
        </div>
      </div>
    </>
  );
});

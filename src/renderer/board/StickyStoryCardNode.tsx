import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowsOutSimple,
  FileText,
  GitBranch,
  PencilSimple,
  PushPin,
  Warning,
  X
} from "@phosphor-icons/react";
import {
  Handle,
  NodeResizer,
  Position,
  useViewport,
  type NodeProps,
  type ResizeDragEvent,
  type ResizeParams
} from "@xyflow/react";
import { PathToken } from "../components/ui";
import { useCardStore } from "../stores/card-store";
import type {
  StickyStoryCardFlowNode,
  StickyStoryCardNodeData
} from "./board-flow-builder";

export type { StickyStoryCardFlowNode, StickyStoryCardNodeData };

function projectSparklinePoints(
  points: ReadonlyArray<{ x: number; y: number }>
): Array<{ x: number; y: number }> {
  const isNormalized = points.every((pt) => pt.x >= 0 && pt.x <= 1 && pt.y >= 0 && pt.y <= 1);
  if (!isNormalized) {
    return points.map((pt) => ({ x: pt.x, y: pt.y }));
  }
  return points.map((pt) => ({
    x: Math.round((8 + pt.x * 172) * 10) / 10,
    y: Math.round((30 - pt.y * 24) * 10) / 10
  }));
}

function formatSparklineSvgPoints(points: ReadonlyArray<{ x: number; y: number }>): string {
  return points.map((pt) => `${pt.x},${pt.y}`).join(" ");
}

function getFileDisplayName(relPath: string): string {
  const leaf = relPath.split("/").pop() ?? relPath;
  return leaf.replace(/\.md$/i, "");
}

export function StickyStoryCardNode({ data, selected }: NodeProps<StickyStoryCardFlowNode>) {
  const { zoom } = useViewport();
  const isFloatingPinned = useCardStore((s) =>
    data.card ? s.floatingCardIds.includes(data.card.id) : false
  );
  const showBody = zoom >= 0.52;
  const card = data.card;
  const color = card?.color ?? "yellow";

  const [localEditing, setLocalEditing] = useState(false);
  const isInlineEditing =
    data.isInlineEditing !== undefined ? data.isInlineEditing : localEditing;
  const [draftTitle, setDraftTitle] = useState(card?.title ?? "");
  const [draftContent, setDraftContent] = useState(card?.content ?? "");

  const cardRootRef = useRef<HTMLDivElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const bodyTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const composingRef = useRef(false);
  const finishedEditRef = useRef(false);
  const focusPreferenceRef = useRef<"title" | "body">("body");
  const latestDraftRef = useRef({ title: draftTitle, content: draftContent });
  latestDraftRef.current = { title: draftTitle, content: draftContent };

  const exitInlineEditing = useCallback(() => {
    setLocalEditing(false);
    data.onStopInlineEdit?.(data.placementId);
  }, [data]);

  const startInlineEditing = useCallback(
    (prefer: "title" | "body" = "body") => {
      if (!card) return;
      focusPreferenceRef.current = prefer;
      finishedEditRef.current = false;
      setDraftTitle(card.title);
      setDraftContent(card.content);
      setLocalEditing(true);
      data.onStartInlineEdit?.(data.placementId);
    },
    [card, data]
  );

  const commitAndExit = useCallback(() => {
    if (!card || finishedEditRef.current) return;
    finishedEditRef.current = true;
    const { title: rawTitle, content: nextContent } = latestDraftRef.current;
    const nextTitle = rawTitle.trim() || card.title || "未命名卡片";
    if (nextTitle !== card.title || nextContent !== card.content) {
      data.onUpdateCard?.({
        id: card.id,
        title: nextTitle,
        content: nextContent,
        color: card.color
      });
    }
    exitInlineEditing();
  }, [card, data, exitInlineEditing]);

  const cancelAndExit = useCallback(() => {
    if (finishedEditRef.current) return;
    finishedEditRef.current = true;
    if (card) {
      setDraftTitle(card.title);
      setDraftContent(card.content);
    }
    exitInlineEditing();
  }, [card, exitInlineEditing]);

  const cardRef = useRef(card);
  cardRef.current = card;
  const commitAndExitRef = useRef(commitAndExit);
  commitAndExitRef.current = commitAndExit;

  useEffect(() => {
    const activeCard = cardRef.current;
    if (!isInlineEditing || !activeCard) return;
    finishedEditRef.current = false;
    setDraftTitle(activeCard.title);
    setDraftContent(activeCard.content);

    const rafId = requestAnimationFrame(() => {
      const isFreshBlankCard =
        activeCard.origin.kind === "manual" &&
        !activeCard.content.trim() &&
        activeCard.title.startsWith("新剧情卡 ");
      if (isFreshBlankCard || focusPreferenceRef.current === "title") {
        const input = titleInputRef.current;
        if (input) {
          input.focus();
          input.select();
        }
      } else {
        const textarea = bodyTextareaRef.current;
        if (textarea) {
          textarea.focus();
          const len = textarea.value.length;
          textarea.setSelectionRange(len, len);
        }
      }
    });

    const onOutsidePointerDown = (ev: MouseEvent) => {
      const target = ev.target as Node | null;
      if (target && cardRootRef.current?.contains(target)) return;
      commitAndExitRef.current();
    };
    window.addEventListener("mousedown", onOutsidePointerDown, true);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("mousedown", onOutsidePointerDown, true);
    };
  }, [isInlineEditing, card?.id]);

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
          <Handle id="top" type="source" position={Position.Top} className="ns-flow-handle" />
          <Handle id="right" type="source" position={Position.Right} className="ns-flow-handle" />
          <Handle id="bottom" type="source" position={Position.Bottom} className="ns-flow-handle" />
          <Handle id="left" type="source" position={Position.Left} className="ns-flow-handle" />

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
  const isStoryExport = origin.kind === "storyline-export";
  const sparkPoints = isStoryExport ? projectSparklinePoints(origin.sparklinePoints ?? []) : [];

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

  const handleInlineContainerBlur = () => {
    requestAnimationFrame(() => {
      if (!cardRootRef.current?.contains(document.activeElement)) {
        commitAndExit();
      }
    });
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
        <Handle id="top" type="source" position={Position.Top} className="ns-flow-handle" />
        <Handle id="right" type="source" position={Position.Right} className="ns-flow-handle" />
        <Handle id="bottom" type="source" position={Position.Bottom} className="ns-flow-handle" />
        <Handle id="left" type="source" position={Position.Left} className="ns-flow-handle" />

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

                <div className="ns-sticky-card-footer nodrag">
                  {isDocOrigin && (
                    <button
                      type="button"
                      className={`ns-sticky-origin-link ${data.isBrokenLink ? "is-broken" : ""}`}
                      title={
                        data.isBrokenLink
                          ? `原文档不存在：${origin.relPath}`
                          : `打开来源文档：${origin.relPath}`
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        if (data.isBrokenLink) {
                          handleOpenDetailModal(e);
                        } else {
                          data.onOpenFile(origin.relPath);
                        }
                      }}
                    >
                      {data.isBrokenLink ? (
                        <Warning size={11} className="ns-sticky-origin-icon" />
                      ) : (
                        <FileText size={11} className="ns-sticky-origin-icon" />
                      )}
                      <PathToken className="ns-sticky-origin-token">
                        {data.isBrokenLink ? "断链 · 点击重绑" : getFileDisplayName(origin.relPath)}
                      </PathToken>
                    </button>
                  )}

                  {isStoryExport && (
                    <div className="ns-sticky-export-footer">
                      {sparkPoints.length > 0 && (
                        <svg
                          className="ns-sticky-sparkline-svg"
                          viewBox="0 0 188 36"
                          preserveAspectRatio="none"
                          aria-label="导出折线微缩走势"
                        >
                          <line x1="6" y1="18" x2="182" y2="18" className="ns-sparkline-baseline" />
                          {sparkPoints.length > 1 && (
                            <polyline
                              fill="none"
                              className="ns-sticky-sparkline-line"
                              strokeWidth="1.8"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              points={formatSparklineSvgPoints(sparkPoints)}
                            />
                          )}
                          {sparkPoints.map((pt, idx) => (
                            <circle
                              key={idx}
                              cx={pt.x}
                              cy={pt.y}
                              r="2.4"
                              className="ns-sticky-sparkline-dot"
                            />
                          ))}
                        </svg>
                      )}
                      <button
                        type="button"
                        className="ns-sticky-export-badge"
                        title={`跳转到画布「${origin.pageName}」并高亮 ${origin.nodeIds.length} 个源节点`}
                        onClick={(e) => {
                          e.stopPropagation();
                          data.onFocusBoardTarget(origin.pageId, origin.nodeIds);
                        }}
                      >
                        <GitBranch size={11} />
                        <span className="ns-ellipsis">
                          源自 {origin.nodeIds.length} 个节点 ↗
                        </span>
                      </button>
                    </div>
                  )}
                </div>
              </>
            )
          )}
        </div>
      </div>
    </>
  );
}

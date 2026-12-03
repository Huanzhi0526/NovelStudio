import {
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
    if (isDocOrigin && !data.isBrokenLink) {
      data.onOpenFile(origin.relPath);
    } else if (isStoryExport) {
      data.onFocusBoardTarget(origin.pageId, origin.nodeIds);
    } else {
      data.onEditPlacement(data.placementId);
    }
  };

  return (
    <>
      {resizer}
      <div
        className={[
          "ns-sticky-card",
          selected ? "is-selected" : "",
          data.isActiveFile ? "is-active-file" : "",
          !showBody ? "is-zoomed-out" : ""
        ]
          .filter(Boolean)
          .join(" ")}
        data-card-color={color}
        onDoubleClick={handleCardDoubleClick}
        title={
          isDocOrigin && !data.isBrokenLink
            ? `双击打开 ${origin.relPath}`
            : isStoryExport
              ? `双击跳转到「${origin.pageName}」`
              : card.title
        }
      >
      <Handle id="top" type="source" position={Position.Top} className="ns-flow-handle" />
      <Handle id="right" type="source" position={Position.Right} className="ns-flow-handle" />
      <Handle id="bottom" type="source" position={Position.Bottom} className="ns-flow-handle" />
      <Handle id="left" type="source" position={Position.Left} className="ns-flow-handle" />

      <div className="ns-sticky-card-strip" />

      <div className="ns-sticky-card-inner">
        <div className="ns-sticky-card-head">
          <div className="ns-sticky-card-title">{card.title}</div>

          <div className="ns-sticky-card-actions nodrag">
            <button
              type="button"
              className="ns-icon-btn ns-card-mini-btn"
              title="编辑卡片"
              aria-label="编辑卡片"
              onClick={(e) => {
                e.stopPropagation();
                data.onEditPlacement(data.placementId);
              }}
            >
              <PencilSimple size={12} />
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
                data.onRemovePlacement(data.placementId);
              }}
            >
              <X size={12} />
            </button>
          </div>
        </div>

        {showBody && (
          <>
            {effectiveBody ? (
              <p className="ns-sticky-card-body">{effectiveBody}</p>
            ) : (
              <p className="ns-sticky-card-body is-placeholder">选中后在底栏补全便签内容…</p>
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
                      data.onEditPlacement(data.placementId);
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
                    title={`跳转到画布「${origin.pageName}」并高亮对应卡片`}
                    onClick={(e) => {
                      e.stopPropagation();
                      data.onFocusBoardTarget(origin.pageId, origin.nodeIds);
                    }}
                  >
                    <GitBranch size={11} />
                    <span className="ns-ellipsis">{origin.pageName}</span>
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </div>
      </div>
    </>
  );
}

import {
  Handle,
  NodeResizer,
  Position,
  useViewport,
  type Node,
  type NodeProps,
  type ResizeDragEvent,
  type ResizeParams
} from "@xyflow/react";
import { ChevronDown, ChevronUp, FolderOpen, Layers, Pencil, Trash2, Ungroup } from "lucide-react";
import type { SparklineGeometry } from "./board-preset-engine";
import { resolveBoardColor } from "./board-utils";

export interface StoryGroupNodeData extends Record<string, unknown> {
  nodeId: string;
  title: string;
  summary?: string;
  color?: string;
  collapsed: boolean;
  childCount: number;
  sparkline: SparklineGeometry | null;
  onToggleCollapse: (nodeId: string) => void;
  onEditNode: (nodeId: string) => void;
  onUnpackGroup: (nodeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onResizeGroup: (nodeId: string, width: number, height: number, x: number, y: number) => void;
}

export type StoryGroupFlowNode = Node<StoryGroupNodeData, "storyGroup">;

export function StoryGroupNode({ data, selected }: NodeProps<StoryGroupFlowNode>) {
  const { zoom } = useViewport();
  const isZoomedOut = zoom < 0.68;
  const accentColor = resolveBoardColor(data.color) ?? "var(--accent-primary)";

  if (data.collapsed) {
    return (
      <div
        className={[
          "ns-story-card",
          "ns-story-group-collapsed",
          selected ? "is-selected" : "",
          isZoomedOut ? "is-zoomed-out" : ""
        ]
          .filter(Boolean)
          .join(" ")}
        style={{ borderTopColor: accentColor }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          data.onToggleCollapse(data.nodeId);
        }}
        title={`${data.title}（含 ${data.childCount} 个节点）· 双击或点击展开`}
      >
        <Handle id="left" type="source" position={Position.Left} className="ns-flow-handle" />
        <Handle id="right" type="source" position={Position.Right} className="ns-flow-handle" />

        <div className="ns-story-card-head">
          <div className="ns-story-group-collapsed-title">
            <Layers size={12} style={{ color: accentColor, flexShrink: 0 }} />
            <span className="ns-ellipsis">{data.title}</span>
            <span className="ns-story-group-count">{data.childCount}</span>
          </div>

          <div className="ns-story-card-actions nodrag">
            <button
              type="button"
              className="ns-icon-btn ns-card-mini-btn"
              title="展开分组框"
              aria-label={`展开 ${data.title}`}
              onClick={(e) => {
                e.stopPropagation();
                data.onToggleCollapse(data.nodeId);
              }}
            >
              <ChevronDown size={12} />
            </button>
          </div>
        </div>

        {!isZoomedOut && (
          <div className="ns-group-sparkline-wrap" aria-label="卷内节奏微缩走势">
            {data.sparkline ? (
              <svg
                className="ns-group-sparkline-svg"
                viewBox="0 0 188 34"
                preserveAspectRatio="none"
              >
                <line x1="4" y1="17" x2="184" y2="17" className="ns-sparkline-baseline" />
                {data.sparkline.points.length > 1 && (
                  <polyline
                    fill="none"
                    stroke={accentColor}
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    points={data.sparkline.polylinePoints}
                  />
                )}
                {data.sparkline.points.map((pt, idx) => (
                  <circle key={idx} cx={pt.x} cy={pt.y} r="2.6" fill={accentColor} />
                ))}
              </svg>
            ) : (
              <span className="ns-sparkline-empty">暂无子卡片</span>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className={`ns-story-group-expanded ${selected ? "is-selected" : ""}`}
      style={{
        borderColor: selected ? accentColor : undefined,
        boxShadow: selected ? `0 0 0 2px color-mix(in srgb, ${accentColor} 18%, transparent)` : undefined
      }}
    >
      <NodeResizer
        isVisible={Boolean(selected)}
        minWidth={260}
        minHeight={160}
        onResizeEnd={(_event: ResizeDragEvent, params: ResizeParams) => {
          data.onResizeGroup(
            data.nodeId,
            Math.round(params.width),
            Math.round(params.height),
            Math.round(params.x),
            Math.round(params.y)
          );
        }}
      />
      <Handle id="left" type="source" position={Position.Left} className="ns-flow-handle" />
      <Handle id="right" type="source" position={Position.Right} className="ns-flow-handle" />

      <div
        className="ns-story-group-header"
        style={{ borderBottomColor: `color-mix(in srgb, ${accentColor} 28%, var(--border-subtle))` }}
      >
        <div className="ns-story-group-title-wrap">
          <FolderOpen size={13} style={{ color: accentColor, flexShrink: 0 }} />
          <span className="ns-story-group-title ns-ellipsis">{data.title}</span>
          <span className="ns-story-group-count">{data.childCount}</span>
        </div>

        <div className="ns-story-card-actions nodrag">
          <button
            type="button"
            className="ns-icon-btn ns-card-mini-btn"
            title="收起为微缩折线卡"
            aria-label={`收起 ${data.title}`}
            onClick={(e) => {
              e.stopPropagation();
              data.onToggleCollapse(data.nodeId);
            }}
          >
            <ChevronUp size={12} />
          </button>
          <button
            type="button"
            className="ns-icon-btn ns-card-mini-btn"
            title="编辑分组"
            onClick={(e) => {
              e.stopPropagation();
              data.onEditNode(data.nodeId);
            }}
          >
            <Pencil size={11} />
          </button>
          <button
            type="button"
            className="ns-icon-btn ns-card-mini-btn"
            title="解包分组（保留内部节点）"
            onClick={(e) => {
              e.stopPropagation();
              data.onUnpackGroup(data.nodeId);
            }}
          >
            <Ungroup size={11} />
          </button>
          <button
            type="button"
            className="ns-icon-btn ns-card-mini-btn is-danger"
            title="删除分组"
            onClick={(e) => {
              e.stopPropagation();
              data.onDeleteNode(data.nodeId);
            }}
          >
            <Trash2 size={11} />
          </button>
        </div>
      </div>
    </div>
  );
}

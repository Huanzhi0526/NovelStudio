import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { FileText, Pencil, Trash2 } from "lucide-react";

export interface StorylineNodeData extends Record<string, unknown> {
  cardId: string;
  title: string;
  summary?: string;
  laneName?: string;
  laneColor?: string;
  linkedRelPath?: string;
  isActiveFile: boolean;
  onOpenFile: (bookRelPath: string) => void;
  onEditCard: (cardId: string) => void;
  onDeleteCard: (cardId: string) => void;
}

export type StorylineFlowNode = Node<StorylineNodeData, "storylineCard">;

export function StorylineCardNode({ data, selected }: NodeProps<StorylineFlowNode>) {
  const accentColor = data.laneColor || "var(--accent-primary)";

  return (
    <div
      className={[
        "ns-story-card",
        selected ? "is-selected" : "",
        data.isActiveFile ? "is-active-file" : ""
      ]
        .filter(Boolean)
        .join(" ")}
      style={{ borderTopColor: accentColor }}
    >
      <Handle id="top" type="source" position={Position.Top} className="ns-flow-handle" />
      <Handle id="right" type="source" position={Position.Right} className="ns-flow-handle" />
      <Handle id="bottom" type="source" position={Position.Bottom} className="ns-flow-handle" />
      <Handle id="left" type="source" position={Position.Left} className="ns-flow-handle" />

      <div className="ns-story-card-head">
        <span
          className="ns-story-lane-pill"
          style={{
            ["--lane" as string]: accentColor,
            borderColor: accentColor,
            color: "color-mix(in srgb, var(--lane) 65%, var(--text-primary))"
          }}
        >
          {data.laneName || "故事线"}
        </span>

        <div className="ns-story-card-actions nodrag">
          <button
            type="button"
            className="ns-icon-btn ns-card-mini-btn"
            title="编辑卡片属性"
            onClick={(e) => {
              e.stopPropagation();
              data.onEditCard(data.cardId);
            }}
          >
            <Pencil size={11} />
          </button>
          <button
            type="button"
            className="ns-icon-btn ns-card-mini-btn is-danger"
            title="删除卡片"
            onClick={(e) => {
              e.stopPropagation();
              data.onDeleteCard(data.cardId);
            }}
          >
            <Trash2 size={11} />
          </button>
        </div>
      </div>

      <div
        className="ns-story-card-title"
        title={data.linkedRelPath ? `双击打开 ${data.linkedRelPath}` : data.title}
        onDoubleClick={(e) => {
          e.stopPropagation();
          if (data.linkedRelPath) {
            data.onOpenFile(data.linkedRelPath);
          } else {
            data.onEditCard(data.cardId);
          }
        }}
      >
        {data.title}
      </div>

      {data.summary && <p className="ns-story-card-summary">{data.summary}</p>}

      {data.linkedRelPath && (
        <button
          type="button"
          className="ns-story-file-pill nodrag"
          title={`点击在主编辑区打开 ${data.linkedRelPath}`}
          onClick={(e) => {
            e.stopPropagation();
            data.onOpenFile(data.linkedRelPath!);
          }}
        >
          <FileText size={11} />
          <span className="ns-ellipsis">{data.linkedRelPath}</span>
        </button>
      )}
    </div>
  );
}

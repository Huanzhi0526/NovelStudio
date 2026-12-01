import { useState } from "react";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { AlertTriangle, FileText, Link2, Pencil, Trash2 } from "lucide-react";
import type { BookMdChoice } from "./board-utils";

export interface StorylineNodeData extends Record<string, unknown> {
  cardId: string;
  title: string;
  summary?: string;
  laneName?: string;
  laneColor?: string;
  linkedRelPath?: string;
  isBrokenLink?: boolean;
  mdChoices?: ReadonlyArray<BookMdChoice>;
  isActiveFile: boolean;
  onOpenFile: (bookRelPath: string) => void;
  onEditCard: (cardId: string) => void;
  onDeleteCard: (cardId: string) => void;
  onRebindLink?: (cardId: string, nextBookRelPath?: string) => void;
}

export type StorylineFlowNode = Node<StorylineNodeData, "storylineCard">;

export function StorylineCardNode({ data, selected }: NodeProps<StorylineFlowNode>) {
  const accentColor = data.laneColor || "var(--accent-primary)";
  const [rebinding, setRebinding] = useState(false);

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
        data.isBrokenLink ? (
          <div className="ns-broken-link-wrap nodrag" onClick={(e) => e.stopPropagation()}>
            {rebinding && data.onRebindLink ? (
              <select
                autoFocus
                className="ns-select-compact ns-broken-rebind-select"
                value=""
                onBlur={() => setRebinding(false)}
                onChange={(e) => {
                  const val = e.target.value;
                  setRebinding(false);
                  if (val === "__unbind__") {
                    data.onRebindLink?.(data.cardId, undefined);
                  } else if (val) {
                    data.onRebindLink?.(data.cardId, val);
                  }
                }}
              >
                <option value="" disabled>
                  选择现有 .md 文件重新绑定…
                </option>
                {(data.mdChoices ?? []).map((ch) => (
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
                title={`原文件不存在：${data.linkedRelPath}，点击重新绑定`}
                onClick={(e) => {
                  e.stopPropagation();
                  if (data.onRebindLink) setRebinding(true);
                  else data.onEditCard(data.cardId);
                }}
              >
                <AlertTriangle size={11} />
                <span className="ns-ellipsis">链接已失效 · 重新绑定</span>
                <Link2 size={10} />
              </button>
            )}
          </div>
        ) : (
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
        )
      )}
    </div>
  );
}

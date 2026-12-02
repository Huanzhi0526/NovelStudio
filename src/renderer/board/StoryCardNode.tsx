import { useState } from "react";
import { Handle, Position, useViewport, type Node, type NodeProps } from "@xyflow/react";
import { AlertTriangle, FileText, Link2, Pencil, Trash2 } from "lucide-react";
import { resolveBoardColor, type BookMdChoice } from "./board-utils";

export interface StoryCardNodeData extends Record<string, unknown> {
  nodeId: string;
  title: string;
  summary?: string;
  docPreview?: string;
  color?: string;
  linkedRelPath?: string;
  isBrokenLink?: boolean;
  mdChoices?: ReadonlyArray<BookMdChoice>;
  isActiveFile: boolean;
  onOpenFile: (bookRelPath: string) => void;
  onEditNode: (nodeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onRebindLink?: (nodeId: string, nextBookRelPath?: string) => void;
}

export type StoryCardFlowNode = Node<StoryCardNodeData, "storyCard">;

export function StoryCardNode({ data, selected }: NodeProps<StoryCardFlowNode>) {
  const [rebinding, setRebinding] = useState(false);
  const { zoom } = useViewport();
  const isZoomedOut = zoom < 0.68;
  const accentColor = resolveBoardColor(data.color) ?? "var(--accent-primary)";

  const effectiveSummary = data.summary?.trim() || data.docPreview?.trim() || "";
  const shortFileName = data.linkedRelPath
    ? data.linkedRelPath.split("/").pop()?.replace(/\.md$/i, "") ?? data.linkedRelPath
    : "";

  const handleCardDoubleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (data.linkedRelPath && !data.isBrokenLink) {
      data.onOpenFile(data.linkedRelPath);
    } else {
      data.onEditNode(data.nodeId);
    }
  };

  return (
    <div
      className={[
        "ns-story-card",
        selected ? "is-selected" : "",
        data.isActiveFile ? "is-active-file" : "",
        isZoomedOut ? "is-zoomed-out" : ""
      ]
        .filter(Boolean)
        .join(" ")}
      style={{ borderTopColor: accentColor }}
      onDoubleClick={handleCardDoubleClick}
      title={
        data.linkedRelPath && !data.isBrokenLink
          ? `双击打开 ${data.linkedRelPath}`
          : data.title
      }
    >
      <Handle id="left" type="source" position={Position.Left} className="ns-flow-handle" />
      <Handle id="right" type="source" position={Position.Right} className="ns-flow-handle" />

      <div className="ns-story-card-head">
        <div className="ns-story-card-title">{data.title}</div>

        <div className="ns-story-card-actions nodrag">
          <button
            type="button"
            className="ns-icon-btn ns-card-mini-btn"
            title="编辑卡片属性"
            onClick={(e) => {
              e.stopPropagation();
              data.onEditNode(data.nodeId);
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
              data.onDeleteNode(data.nodeId);
            }}
          >
            <Trash2 size={11} />
          </button>
        </div>
      </div>

      {!isZoomedOut && (
        <>
          {effectiveSummary ? (
            <p
              className={`ns-story-card-summary ${data.summary?.trim() ? "is-custom" : ""}`}
            >
              {effectiveSummary}
            </p>
          ) : (
            <p className="ns-story-card-summary is-placeholder">双击或选中后添加一句话梗概…</p>
          )}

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
                        data.onRebindLink?.(data.nodeId, undefined);
                      } else if (val) {
                        data.onRebindLink?.(data.nodeId, val);
                      }
                    }}
                  >
                    <option value="" disabled>
                      选择现有文档重新关联…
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
                      else data.onEditNode(data.nodeId);
                    }}
                  >
                    <AlertTriangle size={11} />
                    <span className="ns-ellipsis">断链 · 点击重绑</span>
                    <Link2 size={10} />
                  </button>
                )}
              </div>
            ) : (
              <button
                type="button"
                className="ns-story-file-pill nodrag"
                title={`点击或双击卡片打开 ${data.linkedRelPath}`}
                onClick={(e) => {
                  e.stopPropagation();
                  data.onOpenFile(data.linkedRelPath!);
                }}
              >
                <FileText size={11} />
                <span className="ns-ellipsis">{shortFileName}</span>
              </button>
            )
          )}
        </>
      )}
    </div>
  );
}

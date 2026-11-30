import { MarkerType, type Edge } from "@xyflow/react";
import { Trash2, X } from "lucide-react";
import type {
  JsonCanvasColor,
  JsonCanvasDocument,
  JsonCanvasEdge,
  JsonCanvasNode,
  JsonCanvasSide
} from "../../shared/canvas-graph-types";
import { createBoardItemId, type BookMdChoice } from "../board/board-utils";
import { CommitInput } from "../board/CommitInput";

export function toCanvasSide(side?: string | null): JsonCanvasSide | undefined {
  if (side === "top" || side === "right" || side === "bottom" || side === "left") {
    return side;
  }
  return undefined;
}

export function createNewCanvasNode(
  kind: JsonCanvasNode["type"],
  existingCount: number,
  defaultFilePath?: string
): JsonCanvasNode {
  const x = 80 + (existingCount % 4) * 280;
  const y = 60 + Math.floor(existingCount / 4) * 180;
  if (kind === "text") {
    return { id: createBoardItemId("cn"), type: "text", x, y, width: 240, height: 140, text: "新文本卡片" };
  }
  if (kind === "file") {
    return {
      id: createBoardItemId("cn"),
      type: "file",
      x,
      y,
      width: 260,
      height: 180,
      file: defaultFilePath ?? "设定/世界观.md"
    };
  }
  if (kind === "link") {
    return { id: createBoardItemId("cn"), type: "link", x, y, width: 240, height: 100, url: "https://example.com" };
  }
  return { id: createBoardItemId("cn"), type: "group", x, y, width: 460, height: 300, label: "新建分组" };
}
import {
  resolveCanvasColor,
  type CanvasFlowNode,
  type CanvasNodeSharedCallbacks
} from "./CanvasNodes";

export const CANVAS_COLOR_SWATCHES: ReadonlyArray<{ id: JsonCanvasColor; label: string; hex: string }> = [
  { id: "1", label: "红", hex: "var(--canvas-color-1)" },
  { id: "2", label: "橙", hex: "var(--canvas-color-2)" },
  { id: "3", label: "黄", hex: "var(--canvas-color-3)" },
  { id: "4", label: "绿", hex: "var(--canvas-color-4)" },
  { id: "5", label: "青", hex: "var(--canvas-color-5)" },
  { id: "6", label: "紫", hex: "var(--canvas-color-6)" }
];

export function buildCanvasFlowNodes(
  doc: JsonCanvasDocument,
  callbacks: CanvasNodeSharedCallbacks
): CanvasFlowNode[] {
  return doc.nodes.map((node) => {
    const base = {
      id: node.id,
      position: { x: node.x, y: node.y },
      style: {
        width: node.width,
        height: node.height,
        ...(node.type === "group" ? { zIndex: -1 } : {})
      }
    };
    switch (node.type) {
      case "text":
        return {
          ...base,
          type: "canvasText",
          data: { ...callbacks, nodeId: node.id, text: node.text, color: node.color }
        };
      case "file":
        return {
          ...base,
          type: "canvasFile",
          data: {
            ...callbacks,
            nodeId: node.id,
            file: node.file,
            subpath: node.subpath,
            color: node.color
          }
        };
      case "link":
        return {
          ...base,
          type: "canvasLink",
          data: { ...callbacks, nodeId: node.id, url: node.url, color: node.color }
        };
      case "group":
        return {
          ...base,
          type: "canvasGroup",
          data: { ...callbacks, nodeId: node.id, label: node.label, color: node.color }
        };
    }
  });
}

export function buildCanvasFlowEdges(doc: JsonCanvasDocument): Edge[] {
  return doc.edges.map((edge) => {
    const stroke = resolveCanvasColor(edge.color) ?? "var(--accent-primary)";
    const hasEndArrow = edge.toEnd !== "none";
    const hasStartArrow = edge.fromEnd === "arrow";
    return {
      id: edge.id,
      source: edge.fromNode,
      target: edge.toNode,
      ...(edge.fromSide ? { sourceHandle: edge.fromSide } : {}),
      ...(edge.toSide ? { targetHandle: edge.toSide } : {}),
      label: edge.label,
      type: "smoothstep",
      style: { strokeWidth: 1.8, stroke },
      labelStyle: { fill: "var(--text-primary)", fontSize: 11, fontWeight: 500 },
      labelBgStyle: { fill: "var(--bg-surface)", fillOpacity: 0.92 },
      labelBgPadding: [6, 3] as [number, number],
      labelBgBorderRadius: 4,
      ...(hasEndArrow ? { markerEnd: { type: MarkerType.ArrowClosed, color: stroke } } : {}),
      ...(hasStartArrow ? { markerStart: { type: MarkerType.ArrowClosed, color: stroke } } : {})
    };
  });
}

export interface CanvasNodeInspectorProps {
  node: JsonCanvasNode;
  mdChoices: ReadonlyArray<BookMdChoice>;
  onUpdateNode: (nodeId: string, patch: Record<string, unknown>) => void;
  onDeleteNode: (nodeId: string) => void;
  onClose: () => void;
}

export function CanvasNodeInspector({
  node,
  mdChoices,
  onUpdateNode,
  onDeleteNode,
  onClose
}: CanvasNodeInspectorProps) {
  return (
    <div className="ns-inspector-bar">
      <div className="ns-color-dots" title="节点颜色 (JSON Canvas 1~6)">
        <button
          type="button"
          className={`ns-color-dot is-clear ${!node.color ? "is-selected" : ""}`}
          title="默认颜色"
          onClick={() => onUpdateNode(node.id, { color: undefined })}
        >
          ×
        </button>
        {CANVAS_COLOR_SWATCHES.map((sw) => (
          <button
            key={sw.id}
            type="button"
            className={`ns-color-dot ${node.color === sw.id ? "is-selected" : ""}`}
            style={{ backgroundColor: sw.hex }}
            title={sw.label}
            onClick={() => onUpdateNode(node.id, { color: sw.id })}
          />
        ))}
      </div>

      {node.type === "file" && (
        <>
          <div className="ns-inspector-field is-wide">
            <label>文件路径</label>
            <CommitInput
              key={`${node.id}-file`}
              value={node.file}
              required
              onCommit={(v) => onUpdateNode(node.id, { file: v })}
            />
          </div>
          {mdChoices.length > 0 && (
            <select
              className="ns-select-compact"
              value=""
              onChange={(e) => {
                if (e.target.value) {
                  onUpdateNode(node.id, { file: e.target.value });
                }
              }}
            >
              <option value="">快速选择本书 .md…</option>
              {mdChoices.map((ch) => (
                <option key={ch.bookRelPath} value={ch.bookRelPath}>
                  {ch.label}
                </option>
              ))}
            </select>
          )}
        </>
      )}

      {node.type === "link" && (
        <div className="ns-inspector-field is-wide">
          <label>URL</label>
          <CommitInput
            key={`${node.id}-url`}
            value={node.url}
            required
            onCommit={(v) => onUpdateNode(node.id, { url: v })}
          />
        </div>
      )}

      {node.type === "group" && (
        <div className="ns-inspector-field is-wide">
          <label>分组名称</label>
          <CommitInput
            key={`${node.id}-label`}
            value={node.label ?? ""}
            onCommit={(v) => onUpdateNode(node.id, { label: v.trim() || undefined })}
          />
        </div>
      )}

      {node.type === "text" && (
        <span className="ns-board-hint">双击文本卡可直接编辑 Markdown 内容</span>
      )}

      <div className="ns-flex-spacer" />

      <button
        type="button"
        className="ns-btn ns-btn-compact ns-btn-danger"
        onClick={() => onDeleteNode(node.id)}
      >
        <Trash2 size={12} />
        <span>删除节点</span>
      </button>

      <button type="button" className="ns-icon-btn" onClick={onClose} title="关闭">
        <X size={13} />
      </button>
    </div>
  );
}

export interface CanvasEdgeInspectorProps {
  edge: JsonCanvasEdge;
  onUpdateEdge: (edgeId: string, patch: Partial<JsonCanvasEdge>) => void;
  onDeleteEdge: (edgeId: string) => void;
  onClose: () => void;
}

export function CanvasEdgeInspector({
  edge,
  onUpdateEdge,
  onDeleteEdge,
  onClose
}: CanvasEdgeInspectorProps) {
  return (
    <div className="ns-inspector-bar">
      <div className="ns-inspector-field is-wide">
        <label>连线说明</label>
        <CommitInput
          key={`${edge.id}-label`}
          placeholder="输入连线文字标签…"
          value={edge.label ?? ""}
          onCommit={(v) => onUpdateEdge(edge.id, { label: v.trim() || undefined })}
        />
      </div>

      <div className="ns-color-dots">
        {CANVAS_COLOR_SWATCHES.map((sw) => (
          <button
            key={sw.id}
            type="button"
            className={`ns-color-dot ${edge.color === sw.id ? "is-selected" : ""}`}
            style={{ backgroundColor: sw.hex }}
            onClick={() => onUpdateEdge(edge.id, { color: sw.id })}
          />
        ))}
      </div>

      <button
        type="button"
        className="ns-btn ns-btn-compact ns-btn-danger"
        onClick={() => onDeleteEdge(edge.id)}
      >
        <Trash2 size={12} />
        <span>删除连线</span>
      </button>

      <div className="ns-flex-spacer" />

      <button type="button" className="ns-icon-btn" onClick={onClose} title="关闭">
        <X size={13} />
      </button>
    </div>
  );
}

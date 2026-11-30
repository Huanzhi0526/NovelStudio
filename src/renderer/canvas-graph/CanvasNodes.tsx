import { useEffect, useState } from "react";
import {
  Handle,
  NodeResizer,
  Position,
  type Node,
  type NodeProps,
  type ResizeDragEvent,
  type ResizeParams
} from "@xyflow/react";
import { ExternalLink, FileImage, FileText, FolderKanban, Globe } from "lucide-react";

const CANVAS_PRESET_COLORS: Record<string, string> = {
  "1": "var(--canvas-color-1)",
  "2": "var(--canvas-color-2)",
  "3": "var(--canvas-color-3)",
  "4": "var(--canvas-color-4)",
  "5": "var(--canvas-color-5)",
  "6": "var(--canvas-color-6)"
};

export function resolveCanvasColor(color?: string): string | undefined {
  if (!color) return undefined;
  return CANVAS_PRESET_COLORS[color] ?? color;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|svg)$/i;

export interface CanvasNodeSharedCallbacks {
  canvasRelPath: string;
  bookRoot?: string;
  resolveWorkspaceFilePath: (rawFile: string) => string;
  onUpdateNode: (nodeId: string, patch: Record<string, unknown>) => void;
  onResizeNode: (nodeId: string, width: number, height: number, x?: number, y?: number) => void;
  onOpenFile: (rawFile: string) => void;
}

export interface CanvasTextNodeData extends CanvasNodeSharedCallbacks, Record<string, unknown> {
  nodeId: string;
  text: string;
  color?: string;
}

export interface CanvasFileNodeData extends CanvasNodeSharedCallbacks, Record<string, unknown> {
  nodeId: string;
  file: string;
  subpath?: string;
  color?: string;
}

export interface CanvasLinkNodeData extends CanvasNodeSharedCallbacks, Record<string, unknown> {
  nodeId: string;
  url: string;
  color?: string;
}

export interface CanvasGroupNodeData extends CanvasNodeSharedCallbacks, Record<string, unknown> {
  nodeId: string;
  label?: string;
  color?: string;
}

export type CanvasFlowNode =
  | Node<CanvasTextNodeData, "canvasText">
  | Node<CanvasFileNodeData, "canvasFile">
  | Node<CanvasLinkNodeData, "canvasLink">
  | Node<CanvasGroupNodeData, "canvasGroup">;

function NodeHandles() {
  return (
    <>
      <Handle id="top" type="source" position={Position.Top} className="ns-flow-handle" />
      <Handle id="right" type="source" position={Position.Right} className="ns-flow-handle" />
      <Handle id="bottom" type="source" position={Position.Bottom} className="ns-flow-handle" />
      <Handle id="left" type="source" position={Position.Left} className="ns-flow-handle" />
    </>
  );
}

function makeResizeHandler(
  nodeId: string,
  onResizeNode: CanvasNodeSharedCallbacks["onResizeNode"]
) {
  return (_event: ResizeDragEvent, params: ResizeParams) => {
    onResizeNode(
      nodeId,
      Math.round(params.width),
      Math.round(params.height),
      Math.round(params.x),
      Math.round(params.y)
    );
  };
}

export function CanvasTextNodeView({
  data,
  selected
}: NodeProps<Node<CanvasTextNodeData, "canvasText">>) {
  const [editing, setEditing] = useState(false);
  const accent = resolveCanvasColor(data.color);

  return (
    <div
      className={`ns-canvas-node is-text ${selected ? "is-selected" : ""}`}
      style={accent ? { borderColor: accent, boxShadow: `inset 0 3px 0 ${accent}` } : undefined}
      onDoubleClick={(e) => {
        e.stopPropagation();
        setEditing(true);
      }}
    >
      <NodeResizer
        isVisible={selected}
        minWidth={140}
        minHeight={76}
        onResizeEnd={makeResizeHandler(data.nodeId, data.onResizeNode)}
      />
      <NodeHandles />
      {editing ? (
        <textarea
          className="ns-canvas-text-input nodrag nowheel"
          autoFocus
          value={data.text}
          onChange={(e) => data.onUpdateNode(data.nodeId, { text: e.target.value })}
          onBlur={() => setEditing(false)}
          placeholder="输入 Markdown 文本…"
        />
      ) : (
        <div className="ns-canvas-text-body">
          {data.text.trim() ? data.text : <span className="ns-canvas-muted">双击编辑文本…</span>}
        </div>
      )}
    </div>
  );
}

export function CanvasFileNodeView({
  data,
  selected
}: NodeProps<Node<CanvasFileNodeData, "canvasFile">>) {
  const isImage = IMAGE_EXT_RE.test(data.file);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const accent = resolveCanvasColor(data.color);

  useEffect(() => {
    let cancelled = false;
    setLoadErr(null);
    const api = window.novelApi;
    if (!api) return;

    if (isImage) {
      setPreviewText(null);
      void api.file
        .readImageDataUrl({
          relPath: data.file,
          bookRoot: data.bookRoot,
          canvasRelPath: data.canvasRelPath
        })
        .then((res) => {
          if (cancelled) return;
          if (!res.ok) {
            setImageUrl(null);
            setLoadErr(res.error);
          } else {
            setImageUrl(res.data.dataUrl);
          }
        });
    } else {
      setImageUrl(null);
      const wsPath = data.resolveWorkspaceFilePath(data.file);
      void api.file.read(wsPath).then((res) => {
        if (cancelled) return;
        if (!res.ok) {
          setPreviewText(null);
          setLoadErr(res.error);
        } else {
          setPreviewText(res.data.content.slice(0, 600));
        }
      });
    }

    return () => {
      cancelled = true;
    };
  }, [data.file, data.bookRoot, data.canvasRelPath, isImage, data.resolveWorkspaceFilePath]);

  return (
    <div
      className={`ns-canvas-node is-file ${selected ? "is-selected" : ""}`}
      style={accent ? { borderColor: accent, borderTopWidth: 3 } : undefined}
    >
      <NodeResizer
        isVisible={selected}
        minWidth={160}
        minHeight={100}
        onResizeEnd={makeResizeHandler(data.nodeId, data.onResizeNode)}
      />
      <NodeHandles />
      <div className="ns-canvas-file-head">
        <span className="ns-canvas-file-label" title={data.file}>
          {isImage ? <FileImage size={13} /> : <FileText size={13} />}
          <span className="ns-ellipsis">{data.file}</span>
        </span>
        {!isImage && (
          <button
            type="button"
            className="ns-btn ns-btn-compact nodrag"
            onClick={(e) => {
              e.stopPropagation();
              data.onOpenFile(data.file);
            }}
          >
            打开
          </button>
        )}
      </div>

      <div className="ns-canvas-file-body">
        {loadErr ? (
          <div className="ns-canvas-error-text">{loadErr}</div>
        ) : isImage ? (
          imageUrl ? (
            <img src={imageUrl} alt={data.file} className="ns-canvas-file-img" draggable={false} />
          ) : (
            <div className="ns-canvas-muted">加载图片中…</div>
          )
        ) : previewText !== null ? (
          <pre className="ns-canvas-md-preview">{previewText || "（空文档）"}</pre>
        ) : (
          <div className="ns-canvas-muted">读取文档中…</div>
        )}
      </div>
    </div>
  );
}

export function CanvasLinkNodeView({
  data,
  selected
}: NodeProps<Node<CanvasLinkNodeData, "canvasLink">>) {
  const accent = resolveCanvasColor(data.color);
  const safeHref = /^https?:\/\//i.test(data.url) ? data.url : undefined;
  let hostLabel = data.url || "未设置链接";
  if (safeHref) {
    try {
      hostLabel = new URL(safeHref).hostname;
    } catch {
      hostLabel = data.url;
    }
  }

  return (
    <div
      className={`ns-canvas-node is-link ${selected ? "is-selected" : ""}`}
      style={accent ? { borderColor: accent, borderTopWidth: 3 } : undefined}
    >
      <NodeResizer
        isVisible={selected}
        minWidth={160}
        minHeight={72}
        onResizeEnd={makeResizeHandler(data.nodeId, data.onResizeNode)}
      />
      <NodeHandles />
      <div className="ns-canvas-link-head">
        <Globe size={14} style={{ color: accent ?? "var(--color-info)" }} />
        <span className="ns-ellipsis">{hostLabel}</span>
      </div>
      <div className="ns-canvas-link-url" title={data.url}>
        {safeHref ? (
          <a
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            className="nodrag"
            onClick={(e) => e.stopPropagation()}
          >
            <span>{data.url}</span>
            <ExternalLink size={11} />
          </a>
        ) : (
          <span className="ns-canvas-muted">{data.url || "点击下方属性栏设置 URL"}</span>
        )}
      </div>
    </div>
  );
}

export function CanvasGroupNodeView({
  data,
  selected
}: NodeProps<Node<CanvasGroupNodeData, "canvasGroup">>) {
  const accent = resolveCanvasColor(data.color);
  return (
    <div
      className={`ns-canvas-node is-group ${selected ? "is-selected" : ""}`}
      style={
        accent
          ? {
              borderColor: accent,
              backgroundColor: `color-mix(in srgb, ${accent} 7%, transparent)`
            }
          : undefined
      }
    >
      <NodeResizer
        isVisible={selected}
        minWidth={220}
        minHeight={140}
        onResizeEnd={makeResizeHandler(data.nodeId, data.onResizeNode)}
      />
      <NodeHandles />
      <div className="ns-canvas-group-header" style={accent ? { color: accent } : undefined}>
        <FolderKanban size={13} />
        <span>{data.label?.trim() || "分组框"}</span>
      </div>
    </div>
  );
}

import { useCallback, useEffect, useMemo, useState, type KeyboardEvent } from "react";
import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
  type NodeTypes,
  type OnNodeDrag
} from "@xyflow/react";
import {
  AlertCircle,
  Code2,
  FilePlus2,
  FolderKanban,
  Globe,
  LayoutGrid,
  Save,
  StickyNote
} from "lucide-react";
import {
  parseJsonCanvas,
  serializeJsonCanvas,
  type JsonCanvasDocument,
  type JsonCanvasEdge,
  type JsonCanvasNode
} from "../../shared/canvas-graph-types";
import { formatShortcut } from "../../shared/shortcut-label";
import { collectBookMdChoices, createBoardItemId } from "../board/board-utils";
import type { StandaloneEditorBuffer } from "../editor/NovelEditorPane";
import { openWorkspaceTab } from "../layout/dockview-bridge";
import { toWorkspaceRelPath } from "../stores/board-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import {
  buildCanvasFlowEdges,
  buildCanvasFlowNodes,
  CanvasEdgeInspector,
  CanvasNodeInspector,
  createNewCanvasNode,
  toCanvasSide
} from "./CanvasInspectorBar";
import {
  CanvasFileNodeView,
  CanvasGroupNodeView,
  CanvasLinkNodeView,
  CanvasTextNodeView,
  type CanvasFlowNode,
  type CanvasNodeSharedCallbacks
} from "./CanvasNodes";

export interface CanvasBoardPaneProps {
  relPath: string;
  standaloneBuffer?: StandaloneEditorBuffer;
}

const NODE_TYPES: NodeTypes = {
  canvasText: CanvasTextNodeView,
  canvasFile: CanvasFileNodeView,
  canvasLink: CanvasLinkNodeView,
  canvasGroup: CanvasGroupNodeView
};

function CanvasBoardInner({ relPath, standaloneBuffer }: CanvasBoardPaneProps) {
  const theme = useWorkspaceStore((s) => s.theme);
  const storeBuffer = useWorkspaceStore((s) => s.openFiles[relPath]);
  const updateFileContent = useWorkspaceStore((s) => s.updateFileContent);
  const saveFile = useWorkspaceStore((s) => s.saveFile);
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);

  const isPopout = Boolean(standaloneBuffer);
  const buffer = standaloneBuffer ?? storeBuffer;

  const [viewMode, setViewMode] = useState<"board" | "source">("board");
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);

  const activeBook = useMemo(() => {
    if (!snapshot) return null;
    if (snapshot.mode === "single-book") return snapshot.books[0] ?? null;
    const topDir = relPath.split("/")[0];
    return (
      snapshot.books.find((b) => b.id === topDir) ??
      snapshot.books.find((b) => b.id === activeBookId) ??
      snapshot.books[0] ??
      null
    );
  }, [snapshot, relPath, activeBookId]);

  const mdChoices = useMemo(
    () => collectBookMdChoices(snapshot, activeBook),
    [snapshot, activeBook]
  );

  const applyContentChange = useCallback(
    (nextContent: string) => {
      if (standaloneBuffer) standaloneBuffer.onChange(nextContent);
      else updateFileContent(relPath, nextContent);
    },
    [standaloneBuffer, updateFileContent, relPath]
  );

  const triggerSave = useCallback(async () => {
    if (standaloneBuffer) await standaloneBuffer.onSave();
    else await saveFile(relPath);
  }, [standaloneBuffer, saveFile, relPath]);

  const parsed = useMemo(() => (buffer ? parseJsonCanvas(buffer.content) : null), [buffer]);
  const doc = parsed?.ok ? parsed.doc : null;

  const commitDoc = useCallback(
    (updater: (prev: JsonCanvasDocument) => JsonCanvasDocument) => {
      if (!doc) return;
      applyContentChange(serializeJsonCanvas(updater(doc)));
    },
    [doc, applyContentChange]
  );

  const resolveWorkspaceFilePath = useCallback(
    (rawFile: string): string => {
      const clean = rawFile.replace(/\\/g, "/").replace(/^\/+/, "");
      if (!clean) return "";
      if (!snapshot || snapshot.mode === "single-book" || !activeBook || activeBook.id === ".") {
        return clean;
      }
      if (clean.startsWith(`${activeBook.id}/`)) return clean;
      if (snapshot.books.some((b) => clean.startsWith(`${b.id}/`))) return clean;
      return toWorkspaceRelPath(activeBook, snapshot.mode, clean);
    },
    [snapshot, activeBook]
  );

  const handleOpenFile = useCallback(
    (rawFile: string) => {
      const wsPath = resolveWorkspaceFilePath(rawFile);
      if (!wsPath) return;
      if (isPopout && window.novelApi) {
        void window.novelApi.window.focusMainAndOpenFile(wsPath, snapshot?.workspaceRoot);
      } else {
        void openWorkspaceTab(wsPath);
      }
    },
    [resolveWorkspaceFilePath, isPopout, snapshot?.workspaceRoot]
  );

  const handleUpdateNode = useCallback(
    (nodeId: string, patch: Record<string, unknown>) => {
      commitDoc((prev) => ({
        ...prev,
        nodes: prev.nodes.map((n) => (n.id === nodeId ? ({ ...n, ...patch } as JsonCanvasNode) : n))
      }));
    },
    [commitDoc]
  );

  const handleResizeNode = useCallback(
    (nodeId: string, width: number, height: number, x?: number, y?: number) => {
      commitDoc((prev) => ({
        ...prev,
        nodes: prev.nodes.map((n) =>
          n.id === nodeId
            ? {
                ...n,
                width: Math.max(80, width),
                height: Math.max(48, height),
                ...(typeof x === "number" ? { x } : {}),
                ...(typeof y === "number" ? { y } : {})
              }
            : n
        )
      }));
    },
    [commitDoc]
  );

  const callbacks = useMemo<CanvasNodeSharedCallbacks>(
    () => ({
      canvasRelPath: relPath,
      bookRoot: activeBook?.bookRoot,
      resolveWorkspaceFilePath,
      onUpdateNode: handleUpdateNode,
      onResizeNode: handleResizeNode,
      onOpenFile: handleOpenFile
    }),
    [relPath, activeBook?.bookRoot, resolveWorkspaceFilePath, handleUpdateNode, handleResizeNode, handleOpenFile]
  );

  const initialNodes = useMemo(
    () => (doc ? buildCanvasFlowNodes(doc, callbacks) : []),
    [doc, callbacks]
  );
  const initialEdges = useMemo(() => (doc ? buildCanvasFlowEdges(doc) : []), [doc]);

  const [nodes, setNodes, onNodesChange] = useNodesState<CanvasFlowNode>(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(initialEdges);

  useEffect(() => setNodes(initialNodes), [initialNodes, setNodes]);
  useEffect(() => setEdges(initialEdges), [initialEdges, setEdges]);

  const handleNodeDragStop: OnNodeDrag<CanvasFlowNode> = useCallback(
    (_event, movedNode) => {
      const nextX = Math.round(movedNode.position.x);
      const nextY = Math.round(movedNode.position.y);
      commitDoc((prev) => ({
        ...prev,
        nodes: prev.nodes.map((n) =>
          n.id === movedNode.id ? { ...n, x: nextX, y: nextY } : n
        )
      }));
    },
    [commitDoc]
  );

  const handleConnect = useCallback(
    (conn: Connection) => {
      if (!conn.source || !conn.target || conn.source === conn.target) return;
      const newEdge: JsonCanvasEdge = {
        id: createBoardItemId("ce"),
        fromNode: conn.source,
        ...(toCanvasSide(conn.sourceHandle) ? { fromSide: toCanvasSide(conn.sourceHandle) } : {}),
        toNode: conn.target,
        ...(toCanvasSide(conn.targetHandle) ? { toSide: toCanvasSide(conn.targetHandle) } : {}),
        toEnd: "arrow"
      };
      setSelectedNodeId(null);
      setSelectedEdgeId(newEdge.id);
      commitDoc((prev) => ({ ...prev, edges: [...prev.edges, newEdge] }));
    },
    [commitDoc]
  );

  const addNode = (kind: JsonCanvasNode["type"]) => {
    if (!doc) return;
    const newNode = createNewCanvasNode(kind, doc.nodes.length, mdChoices[0]?.bookRelPath);
    setSelectedEdgeId(null);
    setSelectedNodeId(newNode.id);
    commitDoc((prev) => ({ ...prev, nodes: [...prev.nodes, newNode] }));
  };

  const handleSourceKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void triggerSave();
    }
  };

  if (!buffer || buffer.loading) {
    return <div className="ns-editor-empty">正在读取 {relPath}…</div>;
  }

  if (buffer.error) {
    return (
      <div className="ns-editor-empty is-error">
        <AlertCircle size={18} />
        <span>无法打开白板：{buffer.error}</span>
      </div>
    );
  }

  const selectedNode = doc && selectedNodeId ? doc.nodes.find((n) => n.id === selectedNodeId) ?? null : null;
  const selectedEdge = doc && selectedEdgeId ? doc.edges.find((e) => e.id === selectedEdgeId) ?? null : null;

  return (
    <div
      className="ns-editor-pane ns-canvas-pane"
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          void triggerSave();
        }
      }}
    >
      <div className="ns-editor-subbar ns-canvas-toolbar">
        <div className="ns-editor-subbar-left">
          <LayoutGrid size={13} style={{ color: "var(--color-info)" }} />
          <span className="ns-editor-path" title={relPath}>
            {relPath}
          </span>
          {viewMode === "board" && doc && (
            <div className="ns-canvas-add-group">
              <button type="button" className="ns-btn ns-btn-compact" onClick={() => addNode("text")}>
                <StickyNote size={12} />
                <span>文本卡</span>
              </button>
              <button type="button" className="ns-btn ns-btn-compact" onClick={() => addNode("file")}>
                <FilePlus2 size={12} />
                <span>文件卡</span>
              </button>
              <button type="button" className="ns-btn ns-btn-compact" onClick={() => addNode("link")}>
                <Globe size={12} />
                <span>链接卡</span>
              </button>
              <button type="button" className="ns-btn ns-btn-compact" onClick={() => addNode("group")}>
                <FolderKanban size={12} />
                <span>分组框</span>
              </button>
            </div>
          )}
        </div>

        <div className="ns-editor-subbar-right">
          <button
            type="button"
            className={`ns-btn ns-btn-compact ${viewMode === "source" ? "is-active" : ""}`}
            onClick={() => setViewMode((m) => (m === "board" ? "source" : "board"))}
          >
            <Code2 size={12} />
            <span>{viewMode === "board" ? "JSON 源码" : "可视化白板"}</span>
          </button>

          <button
            type="button"
            className={`ns-btn ns-btn-compact ${buffer.dirty ? "ns-btn-primary" : ""}`}
            disabled={!buffer.dirty || buffer.saving}
            onClick={() => void triggerSave()}
            title={`保存白板 (${formatShortcut("Mod+S")})`}
          >
            <Save size={12} />
            <span>
              {buffer.saving
                ? "保存中…"
                : buffer.dirty
                  ? `保存 (${formatShortcut("Mod+S")})`
                  : "已保存"}
            </span>
          </button>
        </div>
      </div>

      {viewMode === "source" ? (
        <div className="ns-editor-scroll">
          <textarea
            aria-label={`编辑 ${buffer.name} JSON Canvas 源码`}
            className="ns-basic-textarea is-mono"
            value={buffer.content}
            onChange={(e) => applyContentChange(e.target.value)}
            onKeyDown={handleSourceKeyDown}
            spellCheck={false}
          />
        </div>
      ) : !parsed?.ok || !doc ? (
        <div className="ns-editor-empty is-error" style={{ flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <AlertCircle size={18} />
            <span>{parsed && !parsed.ok ? parsed.error : "JSON Canvas 格式异常"}</span>
          </div>
          <button type="button" className="ns-btn ns-btn-primary" onClick={() => setViewMode("source")}>
            <Code2 size={13} />
            <span>切换到 JSON 源码修复</span>
          </button>
        </div>
      ) : (
        <div className="ns-canvas-flow-host">
          <ReactFlow
            className={theme === "dark" ? "dark" : "light"}
            nodes={nodes}
            edges={edges}
            nodeTypes={NODE_TYPES}
            connectionMode={ConnectionMode.Loose}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onNodeDragStop={handleNodeDragStop}
            onConnect={handleConnect}
            onNodeClick={(_e, node) => {
              setSelectedEdgeId(null);
              setSelectedNodeId(node.id);
            }}
            onEdgeClick={(_e, edge) => {
              setSelectedNodeId(null);
              setSelectedEdgeId(edge.id);
            }}
            onPaneClick={() => {
              setSelectedNodeId(null);
              setSelectedEdgeId(null);
            }}
            fitView
            fitViewOptions={{ padding: 0.25 }}
            deleteKeyCode={null}
            minZoom={0.2}
            maxZoom={2}
          >
            <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} />
            <Controls />
            <MiniMap zoomable pannable style={{ width: 132, height: 88 }} />
          </ReactFlow>
        </div>
      )}

      {viewMode === "board" && selectedNode && (
        <CanvasNodeInspector
          node={selectedNode}
          mdChoices={mdChoices}
          onUpdateNode={handleUpdateNode}
          onDeleteNode={(id) => {
            setSelectedNodeId(null);
            commitDoc((prev) => ({
              nodes: prev.nodes.filter((n) => n.id !== id),
              edges: prev.edges.filter((e) => e.fromNode !== id && e.toNode !== id)
            }));
          }}
          onClose={() => setSelectedNodeId(null)}
        />
      )}

      {viewMode === "board" && selectedEdge && (
        <CanvasEdgeInspector
          edge={selectedEdge}
          onUpdateEdge={(id, patch) =>
            commitDoc((prev) => ({
              ...prev,
              edges: prev.edges.map((edge) => (edge.id === id ? { ...edge, ...patch } : edge))
            }))
          }
          onDeleteEdge={(id) => {
            setSelectedEdgeId(null);
            commitDoc((prev) => ({
              ...prev,
              edges: prev.edges.filter((e) => e.id !== id)
            }));
          }}
          onClose={() => setSelectedEdgeId(null)}
        />
      )}
    </div>
  );
}

export function CanvasBoardPane(props: CanvasBoardPaneProps) {
  return (
    <ReactFlowProvider>
      <CanvasBoardInner {...props} />
    </ReactFlowProvider>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Export, FrameCorners, Plus, TreeStructure } from "@phosphor-icons/react";
import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Edge,
  type NodeTypes,
  type OnSelectionChangeParams
} from "@xyflow/react";
import type {
  BookCard,
  BookContextInfo,
  BookVisualBoard,
  StoryCanvasPage,
  WorkspaceSnapshot
} from "../../shared/types";
import { useBoardStore } from "../stores/board-store";
import { useCardStore } from "../stores/card-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import { buildStoryFlowGraph, type StoryFlowNode } from "./board-flow-builder";
import { collectBookMdChoices, openBoardLinkedFile } from "./board-utils";
import { StickyStoryCardNode } from "./StickyStoryCardNode";
import { StoryCanvasToolbar, type BoardToolMode } from "./StoryCanvasToolbar";
import { StoryFrameNode } from "./StoryFrameNode";
import { StoryNodeInspector } from "./StoryNodeInspector";
import { useStorylineCanvasActions } from "./useStorylineCanvasActions";

export interface StorylineCanvasProps {
  board: BookVisualBoard;
  page: StoryCanvasPage;
  snapshot: WorkspaceSnapshot;
  activeBook: BookContextInfo;
  activeRelPath: string | null;
  isPopout?: boolean;
  isMaximized?: boolean;
}

const NODE_TYPES: NodeTypes = {
  stickyCard: StickyStoryCardNode,
  storyFrame: StoryFrameNode
};

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest(".cm-editor"));
}

function StorylineCanvasInner({
  board,
  page,
  snapshot,
  activeBook,
  activeRelPath,
  isPopout = false,
  isMaximized = false
}: StorylineCanvasProps) {
  const theme = useWorkspaceStore((s) => s.theme);
  const cards = useCardStore((s) => s.cards);
  const summariesByRelPath = useBoardStore((s) => s.summariesByRelPath);
  const pendingFocusTarget = useBoardStore((s) => s.pendingFocusTarget);
  const focusBoardTarget = useBoardStore((s) => s.focusBoardTarget);
  const clearPendingFocusTarget = useBoardStore((s) => s.clearPendingFocusTarget);
  const { screenToFlowPosition, fitView } = useReactFlow();

  const [toolMode, setToolMode] = useState<BoardToolMode>("select");
  const [editingPlacementId, setEditingPlacementId] = useState<string | null>(null);
  const [editingFrameId, setEditingFrameId] = useState<string | null>(null);
  const [editingEdgeId, setEditingEdgeId] = useState<string | null>(null);
  const [selectedPlacementIds, setSelectedPlacementIds] = useState<string[]>([]);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [importingOutline, setImportingOutline] = useState(false);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string | null) => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToastMessage(msg);
    if (msg) {
      toastTimerRef.current = setTimeout(() => {
        setToastMessage(null);
      }, 4200);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const cardsById = useMemo(() => {
    const map: Record<string, BookCard> = {};
    for (const card of cards) {
      map[card.id] = card;
    }
    return map;
  }, [cards]);

  const mdChoices = useMemo(
    () => collectBookMdChoices(snapshot, activeBook),
    [snapshot, activeBook]
  );

  const handleOpenFile = useCallback(
    (bookRelPath: string) => {
      void openBoardLinkedFile(activeBook, snapshot.mode, bookRelPath, isPopout);
    },
    [activeBook, snapshot.mode, isPopout]
  );

  const handleFocusBoardTarget = useCallback(
    (pageId: string, nodeIds: string[]) => {
      focusBoardTarget(pageId, nodeIds);
    },
    [focusBoardTarget]
  );

  const handleEditPlacement = useCallback((placementId: string) => {
    setEditingEdgeId(null);
    setEditingFrameId(null);
    setEditingPlacementId(placementId);
  }, []);

  const [nodes, setNodes, onNodesChange] = useNodesState<StoryFlowNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);

  const actions = useStorylineCanvasActions({
    board,
    page,
    activeBook,
    cardsById,
    selectedPlacementIds,
    editingPlacementId,
    editingFrameId,
    editingEdgeId,
    setEditingPlacementId,
    setEditingFrameId,
    setEditingEdgeId,
    setSelectedPlacementIds,
    setNodes,
    setToastMessage: showToast,
    setImportingOutline,
    screenToFlowPosition
  });

  const { nodes: graphNodes, edges: graphEdges } = useMemo(
    () =>
      buildStoryFlowGraph(
        page,
        {
          activeBook,
          mode: snapshot.mode,
          activeRelPath,
          cardsById,
          summariesByRelPath,
          mdChoices,
          isPopout
        },
        {
          onOpenFile: handleOpenFile,
          onFocusBoardTarget: handleFocusBoardTarget,
          onEditPlacement: handleEditPlacement,
          onPinCard: actions.handlePinCard,
          onRemovePlacement: actions.handleRemovePlacement,
          onUpdateFrame: actions.handleUpdateFrame,
          onDeleteFrame: actions.handleDeleteFrame,
          onResizeFrameLive: actions.handleResizeFrameLive,
          onResizeFrameEnd: actions.handleResizeFrameEnd
        }
      ),
    [
      page,
      activeBook,
      snapshot.mode,
      activeRelPath,
      cardsById,
      summariesByRelPath,
      mdChoices,
      isPopout,
      handleOpenFile,
      handleFocusBoardTarget,
      handleEditPlacement,
      actions.handlePinCard,
      actions.handleRemovePlacement,
      actions.handleUpdateFrame,
      actions.handleDeleteFrame,
      actions.handleResizeFrameLive,
      actions.handleResizeFrameEnd
    ]
  );

  useEffect(() => {
    setEditingPlacementId(null);
    setEditingFrameId(null);
    setEditingEdgeId(null);
    setSelectedPlacementIds([]);
  }, [page.id]);

  useEffect(() => {
    setNodes((prev) => {
      if (prev.length === 0) return graphNodes;
      const prevById = new Map(prev.map((n) => [n.id, n]));
      return graphNodes.map((next) => {
        const existing = prevById.get(next.id);
        if (!existing) return next;
        return {
          ...next,
          selected: existing.selected,
          dragging: existing.dragging,
          ...(existing.dragging ? { position: existing.position } : {})
        };
      });
    });
  }, [graphNodes, setNodes]);
  useEffect(() => setEdges(graphEdges), [graphEdges, setEdges]);

  useEffect(() => {
    if (!pendingFocusTarget || pendingFocusTarget.pageId !== page.id) return;
    const validIds = pendingFocusTarget.nodeIds.filter(
      (id) => page.placements.some((p) => p.id === id) || page.frames.some((f) => f.id === id)
    );
    const idSet = new Set(validIds);
    if (validIds.length > 0) {
      setNodes((prev) => prev.map((n) => ({ ...n, selected: idSet.has(n.id) })));
      const validPlacementIds = validIds.filter((id) => page.placements.some((p) => p.id === id));
      setSelectedPlacementIds(validPlacementIds);
      if (validPlacementIds.length === 1) setEditingPlacementId(validPlacementIds[0]);
      requestAnimationFrame(() => {
        void fitView({ nodes: validIds.map((id) => ({ id })), padding: 0.35, duration: 280 });
      });
    }
    clearPendingFocusTarget();
  }, [pendingFocusTarget, page.id, page.placements, page.frames, fitView, setNodes, clearPendingFocusTarget]);

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (isEditableElement(e.target)) return;
    const key = e.key.toLowerCase();
    if (key === "v") {
      e.preventDefault();
      setToolMode("select");
    } else if (key === "h") {
      e.preventDefault();
      setToolMode("pan");
    }
  };

  const editingPlacement = editingPlacementId
    ? page.placements.find((p) => p.id === editingPlacementId) ?? null
    : null;
  const editingCard = editingPlacement ? (cardsById[editingPlacement.cardId] ?? null) : null;
  const editingFrame = editingFrameId
    ? page.frames.find((f) => f.id === editingFrameId) ?? null
    : null;
  const editingEdge = editingEdgeId
    ? page.edges.find((e) => e.id === editingEdgeId) ?? null
    : null;

  const clearSelectionAndInspector = () => {
    setEditingPlacementId(null);
    setEditingFrameId(null);
    setEditingEdgeId(null);
    setSelectedPlacementIds([]);
    setNodes((prev) => prev.map((n) => (n.selected ? { ...n, selected: false } : n)));
  };

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      className={`ns-board-view ns-storyline-main ${toolMode === "pan" ? "is-pan-mode" : "is-select-mode"}`}
    >
      <StoryCanvasToolbar
        page={page}
        toolMode={toolMode}
        selectedPlacementCount={selectedPlacementIds.length}
        importingOutline={importingOutline}
        onChangeToolMode={setToolMode}
        onAddCard={() =>
          void actions.createCardAt({
            x: 80 + (page.placements.length % 4) * 224,
            y: 70 + Math.floor(page.placements.length / 4) * 200
          })
        }
        onAddFrame={() =>
          actions.createFrameAt({
            x: 60 + (page.frames.length % 3) * 460,
            y: 50
          })
        }
        onToggleEdgeStyle={() =>
          actions.updatePageContent((p) => ({
            ...p,
            edgeStyle: p.edgeStyle === "polyline" ? "smooth" : "polyline"
          }))
        }
        onExportSelectedToCard={() => void actions.handleExportToCard(selectedPlacementIds)}
        onExportPageToCard={() => void actions.handleExportToCard()}
        onImportFromOutline={() => void actions.handleImportFromOutline()}
      />

      <div
        className="ns-flow-canvas-wrap"
        onDoubleClick={actions.handlePaneDoubleClick}
        onDragOver={actions.handleDragOver}
        onDrop={actions.handleDrop}
      >
        <ReactFlow
          className={theme === "dark" ? "dark" : "light"}
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          elevateNodesOnSelect={false}
          connectionMode={ConnectionMode.Loose}
          panOnDrag={toolMode === "pan" ? true : [1, 2]}
          selectionOnDrag={toolMode === "select"}
          selectionMode={SelectionMode.Partial}
          panActivationKeyCode="Space"
          panOnScroll={true}
          zoomOnScroll={false}
          zoomActivationKeyCode={["Control", "Meta"]}
          zoomOnPinch={true}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onNodeDragStart={actions.handleNodeDragStart}
          onNodeDrag={actions.handleNodeDrag}
          onNodeDragStop={actions.handleNodeDragStop}
          onConnect={actions.handleConnect}
          onSelectionChange={(params: OnSelectionChangeParams) => {
            const cardIds = params.nodes
              .filter((n) => n.type === "stickyCard")
              .map((n) => n.id);
            setSelectedPlacementIds(cardIds);
          }}
          onNodeClick={(_e, node) => {
            rootRef.current?.focus({ preventScroll: true });
            if (node.type === "storyFrame") {
              setEditingEdgeId(null);
              setEditingPlacementId(null);
              setEditingFrameId(node.id);
            } else {
              setEditingEdgeId(null);
              setEditingFrameId(null);
              setEditingPlacementId(node.id);
            }
          }}
          onEdgeClick={(_e, edge) => {
            rootRef.current?.focus({ preventScroll: true });
            setEditingPlacementId(null);
            setEditingFrameId(null);
            setEditingEdgeId(edge.id);
          }}
          onPaneClick={() => {
            rootRef.current?.focus({ preventScroll: true });
            setEditingPlacementId(null);
            setEditingFrameId(null);
            setEditingEdgeId(null);
          }}
          fitView
          fitViewOptions={{ padding: 0.2 }}
          deleteKeyCode={null}
          minZoom={0.2}
          maxZoom={2.0}
        >
          <Background variant={BackgroundVariant.Dots} gap={18} size={1.1} />
          <Controls showInteractive={false} />
          {(isMaximized || isPopout) && (
            <MiniMap zoomable pannable style={{ width: 132, height: 88 }} />
          )}
        </ReactFlow>

        {selectedPlacementIds.length >= 2 && (
          <div className="ns-board-selection-bar">
            <span className="ns-board-selection-count">
              已框选 {selectedPlacementIds.length} 张卡片
            </span>
            <button
              type="button"
              className="ns-btn ns-btn-compact ns-btn-primary"
              onClick={() => void actions.handleExportToCard(selectedPlacementIds)}
            >
              <Export size={13} />
              <span>导出为新卡片</span>
            </button>
            <button
              type="button"
              className="ns-btn ns-btn-compact"
              onClick={actions.handleWrapSelectedInFrame}
            >
              <FrameCorners size={13} />
              <span>用画框框起</span>
            </button>
          </div>
        )}

        {toastMessage && (
          <div className="ns-board-toast" role="status">
            <span>{toastMessage}</span>
          </div>
        )}

        {page.placements.length === 0 && page.frames.length === 0 && (
          <div className="ns-flow-empty-overlay">
            <div className="ns-flow-empty-card">
              <h4>自由编排故事线</h4>
              <p>
                双击空白处新建便签卡，从右侧「卡片盒」或左侧目录树拖入文档，或点击「从大纲导入」一键生成剧情卡片链。
              </p>
              <div className="ns-flow-empty-actions">
                <button
                  type="button"
                  className="ns-btn ns-btn-compact ns-btn-primary"
                  onClick={() => void actions.createCardAt({ x: 80, y: 60 })}
                >
                  <Plus size={13} weight="bold" />
                  <span>新增卡片</span>
                </button>
                <button
                  type="button"
                  className="ns-btn ns-btn-compact"
                  disabled={importingOutline}
                  onClick={() => void actions.handleImportFromOutline()}
                >
                  <TreeStructure size={13} />
                  <span>从大纲导入</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      <StoryNodeInspector
        placement={editingPlacement}
        card={editingCard}
        frame={editingFrame}
        edge={editingEdge}
        selectedPlacementIds={selectedPlacementIds}
        mdChoices={mdChoices}
        onUpdateCard={actions.handleUpdateCard}
        onPinCard={actions.handlePinCard}
        onRemovePlacement={actions.handleRemovePlacement}
        onDeleteCardFromBox={actions.handleDeleteCardFromBox}
        onUpdateFrame={actions.handleUpdateFrame}
        onDeleteFrame={actions.handleDeleteFrame}
        onUpdateEdge={actions.handleUpdateEdge}
        onDeleteEdge={actions.handleDeleteEdge}
        onOpenFile={handleOpenFile}
        onFocusBoardTarget={handleFocusBoardTarget}
        onExportSelectedToCard={() => void actions.handleExportToCard(selectedPlacementIds)}
        onWrapSelectedInFrame={actions.handleWrapSelectedInFrame}
        onClose={clearSelectionAndInspector}
      />
    </div>
  );
}

export function StorylineCanvas(props: StorylineCanvasProps) {
  return (
    <ReactFlowProvider>
      <StorylineCanvasInner {...props} />
    </ReactFlowProvider>
  );
}

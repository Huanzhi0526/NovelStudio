import { useCallback, useEffect, useMemo, useRef } from "react";
import "@xyflow/react/dist/style.css";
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
  type OnNodeDrag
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
import { StoryCanvasToolbar } from "./StoryCanvasToolbar";
import { StoryFrameNode } from "./StoryFrameNode";
import { buildMarkdownFromStorylineSelection } from "./storyline-card-exporter";
import {
  mergeSyncedStoryFlowEdges,
  mergeSyncedStoryFlowNodes
} from "./storyline-canvas-node-ops";
import { StorylineCanvasOverlays } from "./StorylineCanvasOverlays";
import { useStorylineCanvasActions } from "./useStorylineCanvasActions";
import { useStorylineCanvasState } from "./useStorylineCanvasState";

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

const PAN_ON_DRAG = [1];
const FIT_VIEW_OPTIONS = { padding: 0.2 };
const MINIMAP_STYLE = { width: 132, height: 88 };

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
  const floatingCardIds = useCardStore((s) => s.floatingCardIds);
  const summariesByRelPath = useBoardStore((s) => s.summariesByRelPath);
  const pendingFocusTarget = useBoardStore((s) => s.pendingFocusTarget);
  const focusBoardTarget = useBoardStore((s) => s.focusBoardTarget);
  const clearPendingFocusTarget = useBoardStore((s) => s.clearPendingFocusTarget);
  const { screenToFlowPosition, fitView } = useReactFlow();

  const rootRef = useRef<HTMLDivElement | null>(null);
  const [nodes, setNodes, onNodesChange] = useNodesState<StoryFlowNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);

  const cardsById = useMemo(() => {
    const map: Record<string, BookCard> = {};
    for (const card of cards) map[card.id] = card;
    return map;
  }, [cards]);

  const mdChoices = useMemo(
    () => collectBookMdChoices(snapshot, activeBook),
    [snapshot, activeBook]
  );

  const state = useStorylineCanvasState({
    page,
    cardsById,
    rootRef,
    pendingFocusTarget,
    clearPendingFocusTarget,
    setNodes,
    screenToFlowPosition,
    fitView
  });

  const handleOpenFile = useCallback(
    (bookRelPath: string) => {
      void openBoardLinkedFile(activeBook, snapshot.mode, bookRelPath, isPopout);
    },
    [activeBook, snapshot.mode, isPopout]
  );

  const handleFocusBoardTarget = useCallback(
    (pageId: string, nodeIds: string[]) => focusBoardTarget(pageId, nodeIds),
    [focusBoardTarget]
  );

  const actions = useStorylineCanvasActions({
    board,
    page,
    activeBook,
    cardsById,
    selectedPlacementIds: state.selectedPlacementIds,
    editingPlacementId: state.editingPlacementId,
    editingFrameId: state.editingFrameId,
    editingEdgeId: state.editingEdgeId,
    setEditingPlacementId: state.setEditingPlacementId,
    setInlineEditPlacementId: state.setInlineEditPlacementId,
    setEditingFrameId: state.setEditingFrameId,
    setEditingEdgeId: state.setEditingEdgeId,
    setSelectedPlacementIds: state.setSelectedPlacementIds,
    setNodes,
    setToastMessage: state.showToast,
    setImportingOutline: state.setImportingOutline,
    screenToFlowPosition
  });

  const { selectedPlacementIds, setExportDocTarget, setContextTarget } = state;
  const { handleNodeDragStart } = actions;

  const handleFlowNodeDragStart: OnNodeDrag<StoryFlowNode> = useCallback(
    (event, node, draggedNodes) => {
      setContextTarget(null);
      handleNodeDragStart(event, node, draggedNodes);
    },
    [handleNodeDragStart, setContextTarget]
  );

  const handleExportSelectionToMd = useCallback(
    (ids?: readonly string[]) => {
      const draft = buildMarkdownFromStorylineSelection({
        page,
        cardsById,
        selectedPlacementIds: ids ?? selectedPlacementIds
      });
      if (!draft) {
        useWorkspaceStore.getState().flashStatus("当前没有可导出的故事线卡片");
        return;
      }
      setExportDocTarget({ title: draft.title, content: draft.content });
    },
    [cardsById, page, selectedPlacementIds, setExportDocTarget]
  );

  const handleExportSingleCardToMd = useCallback(
    (card: BookCard) => {
      setExportDocTarget({ cardId: card.id, title: card.title, content: card.content });
    },
    [setExportDocTarget]
  );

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
          isPopout,
          renameFrameSignalById: state.renameFrameSignalById,
          inlineEditPlacementId: state.inlineEditPlacementId
        },
        {
          onOpenFile: handleOpenFile,
          onFocusBoardTarget: handleFocusBoardTarget,
          onEditPlacement: state.handleEditPlacement,
          onUpdateCard: actions.handleUpdateCard,
          onOpenDetailModal: state.handleOpenDetailModal,
          onStartInlineEdit: state.handleStartInlineEdit,
          onStopInlineEdit: state.handleStopInlineEdit,
          onPinCard: actions.handlePinCard,
          onRemovePlacement: actions.handleRemovePlacement,
          onUpdateFrame: actions.handleUpdateFrame,
          onDeleteFrame: actions.handleDeleteFrame,
          onResizeFrameLive: actions.handleResizeFrameLive,
          onResizeFrameEnd: actions.handleResizeFrameEnd,
          onResizeCardLive: actions.handleResizeCardLive,
          onResizeCardEnd: actions.handleResizeCardEnd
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
      state.renameFrameSignalById,
      state.inlineEditPlacementId,
      handleOpenFile,
      handleFocusBoardTarget,
      state.handleEditPlacement,
      actions.handleUpdateCard,
      actions.handlePinCard,
      actions.handleRemovePlacement,
      actions.handleUpdateFrame,
      actions.handleDeleteFrame,
      actions.handleResizeFrameLive,
      actions.handleResizeFrameEnd,
      actions.handleResizeCardLive,
      actions.handleResizeCardEnd,
      state.handleOpenDetailModal,
      state.handleStartInlineEdit,
      state.handleStopInlineEdit
    ]
  );

  useEffect(() => {
    setNodes((prev) => mergeSyncedStoryFlowNodes(prev, graphNodes));
  }, [graphNodes, setNodes]);
  useEffect(() => {
    setEdges((prev) => mergeSyncedStoryFlowEdges(prev, graphEdges));
  }, [graphEdges, setEdges]);

  const editingFrame = state.editingFrameId
    ? page.frames.find((f) => f.id === state.editingFrameId) ?? null
    : null;
  const editingEdge = state.editingEdgeId
    ? page.edges.find((e) => e.id === state.editingEdgeId) ?? null
    : null;
  const detailCard = state.detailCardId ? (cardsById[state.detailCardId] ?? null) : null;

  return (
    <div ref={rootRef} tabIndex={-1} className="ns-board-view ns-storyline-main">
      <StoryCanvasToolbar
        page={page}
        selectedPlacementCount={state.selectedPlacementIds.length}
        importingOutline={state.importingOutline}
        onAddCard={() =>
          void actions.createCardAt({
            x: 80 + (page.placements.length % 4) * 224,
            y: 70 + Math.floor(page.placements.length / 4) * 200
          })
        }
        onAddFrame={() =>
          actions.createFrameAt({ x: 60 + (page.frames.length % 3) * 460, y: 50 })
        }
        onToggleEdgeStyle={() =>
          actions.updatePageContent((p) => ({
            ...p,
            edgeStyle: p.edgeStyle === "polyline" ? "smooth" : "polyline"
          }))
        }
        onExportSelectedToCard={() =>
          void actions.handleExportToCard(state.selectedPlacementIds)
        }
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
          panOnDrag={PAN_ON_DRAG}
          selectionOnDrag={true}
          selectionMode={SelectionMode.Partial}
          panActivationKeyCode="Space"
          panOnScroll={false}
          zoomOnScroll={true}
          zoomOnPinch={true}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onNodeDragStart={handleFlowNodeDragStart}
          onNodeDrag={actions.handleNodeDrag}
          onNodeDragStop={actions.handleNodeDragStop}
          onMoveStart={state.handleFlowMoveStart}
          onConnect={actions.handleConnect}
          onPaneContextMenu={state.handlePaneContextMenu}
          onNodeContextMenu={state.handleNodeContextMenu}
          onSelectionContextMenu={state.handleSelectionContextMenu}
          onSelectionChange={state.handleFlowSelectionChange}
          onNodeClick={state.handleFlowNodeClick}
          onEdgeClick={state.handleFlowEdgeClick}
          onPaneClick={state.handleFlowPaneClick}
          fitView
          fitViewOptions={FIT_VIEW_OPTIONS}
          deleteKeyCode={null}
          minZoom={0.2}
          maxZoom={2.0}
        >
          <Background variant={BackgroundVariant.Dots} gap={18} size={1.1} />
          <Controls showInteractive={false} />
          {(isMaximized || isPopout) && (
            <MiniMap zoomable pannable style={MINIMAP_STYLE} />
          )}
        </ReactFlow>

        <StorylineCanvasOverlays
          isEmptyPage={page.placements.length === 0 && page.frames.length === 0}
          contextTarget={state.contextTarget}
          isPopout={isPopout}
          importingOutline={state.importingOutline}
          floatingCardIds={floatingCardIds}
          editingFrame={editingFrame}
          editingEdge={editingEdge}
          selectedPlacementIds={state.selectedPlacementIds}
          toastMessage={state.toastMessage}
          detailCard={detailCard}
          detailInitialDraft={state.detailInitialDraft}
          exportDocTarget={state.exportDocTarget}
          activeBook={activeBook}
          snapshot={snapshot}
          mdChoices={mdChoices}
          onCloseContextMenu={() => state.setContextTarget(null)}
          onCreateCardAt={(pos) => void actions.createCardAt(pos)}
          onCreateFrameAt={(pos) => actions.createFrameAt(pos)}
          onImportFromOutline={() => void actions.handleImportFromOutline()}
          onFitView={() => void fitView({ padding: 0.2, duration: 240 })}
          onStartInlineEdit={state.handleStartInlineEdit}
          onOpenDetailModal={state.handleOpenDetailModal}
          onUpdateCard={actions.handleUpdateCard}
          onPinCard={actions.handlePinCard}
          onExportSelectedToCard={(ids) => void actions.handleExportToCard(ids)}
          onExportSelectionToMd={handleExportSelectionToMd}
          onExportSingleCardToMd={handleExportSingleCardToMd}
          onRemovePlacement={actions.handleRemovePlacement}
          onRenameFrame={(frame) => {
            state.setEditingEdgeId(null);
            state.setEditingPlacementId(null);
            state.setEditingFrameId(frame.id);
            state.setRenameFrameSignalById((prev) => ({
              ...prev,
              [frame.id]: (prev[frame.id] ?? 0) + 1
            }));
          }}
          onUpdateFrame={actions.handleUpdateFrame}
          onDeleteFrame={actions.handleDeleteFrame}
          onUpdateEdge={actions.handleUpdateEdge}
          onDeleteEdge={actions.handleDeleteEdge}
          onWrapSelectedInFrame={actions.handleWrapSelectedInFrame}
          onRemoveSelectedPlacements={() =>
            actions.handleRemoveSelectedPlacements(state.selectedPlacementIds)
          }
          onClearSelectionAndInspector={state.clearSelectionAndInspector}
          onCloseDetailModal={() => {
            state.setDetailCardId(null);
            state.setDetailInitialDraft(null);
          }}
          onOpenFile={handleOpenFile}
          onFocusBoardTarget={handleFocusBoardTarget}
          onRequestExportToMdFromDetail={(draft) => {
            state.setDetailCardId(null);
            state.setDetailInitialDraft(null);
            state.setExportDocTarget(draft);
          }}
          onCloseExportDocModal={() => state.setExportDocTarget(null)}
        />
      </div>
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

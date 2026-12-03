import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent
} from "react";
import { Plus, TreeStructure } from "@phosphor-icons/react";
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
import { CardDetailEditorModal } from "../cards/CardDetailEditorModal";
import { ExportCardToDocModal, type ExportCardToDocTarget } from "../cards/ExportCardToDocModal";
import { useBoardStore } from "../stores/board-store";
import { useCardStore } from "../stores/card-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import { buildStoryFlowGraph, type StoryFlowNode } from "./board-flow-builder";
import {
  collectBookMdChoices,
  isBrokenBoardLink,
  openBoardLinkedFile
} from "./board-utils";
import { StickyStoryCardNode } from "./StickyStoryCardNode";
import { StoryCanvasToolbar } from "./StoryCanvasToolbar";
import { StoryFrameNode } from "./StoryFrameNode";
import { StoryNodeInspector } from "./StoryNodeInspector";
import { buildMarkdownFromStorylineSelection } from "./storyline-card-exporter";
import { useStorylineCanvasActions } from "./useStorylineCanvasActions";
import { WhiteboardContextMenu, type WhiteboardContextTarget } from "./WhiteboardContextMenu";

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

  const [editingPlacementId, setEditingPlacementId] = useState<string | null>(null);
  const [inlineEditPlacementId, setInlineEditPlacementId] = useState<string | null>(null);
  const [detailCardId, setDetailCardId] = useState<string | null>(null);
  const [detailInitialDraft, setDetailInitialDraft] = useState<{
    title: string;
    content: string;
  } | null>(null);
  const [exportDocTarget, setExportDocTarget] = useState<ExportCardToDocTarget | null>(null);
  const [editingFrameId, setEditingFrameId] = useState<string | null>(null);
  const [editingEdgeId, setEditingEdgeId] = useState<string | null>(null);
  const [selectedPlacementIds, setSelectedPlacementIds] = useState<string[]>([]);
  const [contextTarget, setContextTarget] = useState<WhiteboardContextTarget | null>(null);
  const [renameFrameSignalById, setRenameFrameSignalById] = useState<Record<string, number>>({});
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

  const handleOpenDetailModal = useCallback(
    (placementId: string, initialDraft?: { title: string; content: string }) => {
      const placement = page.placements.find((p) => p.id === placementId);
      if (!placement || !cardsById[placement.cardId]) return;
      setInlineEditPlacementId(null);
      setEditingEdgeId(null);
      setEditingFrameId(null);
      setEditingPlacementId(placementId);
      setDetailInitialDraft(initialDraft ?? null);
      setDetailCardId(placement.cardId);
    },
    [cardsById, page.placements]
  );

  const handleStartInlineEdit = useCallback((placementId: string) => {
    setEditingEdgeId(null);
    setEditingFrameId(null);
    setEditingPlacementId(placementId);
    setInlineEditPlacementId(placementId);
  }, []);

  const handleStopInlineEdit = useCallback((placementId: string) => {
    setInlineEditPlacementId((prev) => (prev === placementId ? null : prev));
  }, []);

  const handleEditPlacement = useCallback(
    (placementId: string) => {
      handleOpenDetailModal(placementId);
    },
    [handleOpenDetailModal]
  );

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
    setInlineEditPlacementId,
    setEditingFrameId,
    setEditingEdgeId,
    setSelectedPlacementIds,
    setNodes,
    setToastMessage: showToast,
    setImportingOutline,
    screenToFlowPosition
  });

  const handleExportSelectionToMd = useCallback(
    (ids?: readonly string[]) => {
      const targetIds = ids ?? selectedPlacementIds;
      const draft = buildMarkdownFromStorylineSelection({
        page,
        cardsById,
        selectedPlacementIds: targetIds
      });
      if (!draft) {
        useWorkspaceStore.getState().flashStatus("当前没有可导出的故事线卡片");
        return;
      }
      setExportDocTarget({
        title: draft.title,
        content: draft.content
      });
    },
    [cardsById, page, selectedPlacementIds]
  );

  const handleExportSingleCardToMd = useCallback((card: BookCard) => {
    setExportDocTarget({
      cardId: card.id,
      title: card.title,
      content: card.content
    });
  }, []);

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
          renameFrameSignalById,
          inlineEditPlacementId
        },
        {
          onOpenFile: handleOpenFile,
          onFocusBoardTarget: handleFocusBoardTarget,
          onEditPlacement: handleEditPlacement,
          onUpdateCard: actions.handleUpdateCard,
          onOpenDetailModal: handleOpenDetailModal,
          onStartInlineEdit: handleStartInlineEdit,
          onStopInlineEdit: handleStopInlineEdit,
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
      renameFrameSignalById,
      inlineEditPlacementId,
      handleOpenFile,
      handleFocusBoardTarget,
      handleEditPlacement,
      actions.handleUpdateCard,
      handleOpenDetailModal,
      handleStartInlineEdit,
      handleStopInlineEdit,
      actions.handlePinCard,
      actions.handleRemovePlacement,
      actions.handleUpdateFrame,
      actions.handleDeleteFrame,
      actions.handleResizeFrameLive,
      actions.handleResizeFrameEnd,
      actions.handleResizeCardLive,
      actions.handleResizeCardEnd
    ]
  );

  useEffect(() => {
    setEditingPlacementId(null);
    setInlineEditPlacementId(null);
    setDetailCardId(null);
    setDetailInitialDraft(null);
    setExportDocTarget(null);
    setEditingFrameId(null);
    setEditingEdgeId(null);
    setSelectedPlacementIds([]);
    setContextTarget(null);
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

  const handlePaneContextMenu = useCallback(
    (event: ReactMouseEvent | MouseEvent) => {
      event.preventDefault();
      setContextTarget({
        kind: "pane",
        screenPos: { x: event.clientX, y: event.clientY },
        flowPos: screenToFlowPosition({ x: event.clientX, y: event.clientY })
      });
    },
    [screenToFlowPosition]
  );

  const handleNodeContextMenu = useCallback(
    (event: ReactMouseEvent, node: StoryFlowNode) => {
      event.preventDefault();
      if (node.type === "storyFrame") {
        const frame = page.frames.find((f) => f.id === node.id);
        if (!frame) return;
        setContextTarget({
          kind: "frame",
          screenPos: { x: event.clientX, y: event.clientY },
          frame
        });
        return;
      }
      const placement = page.placements.find((pl) => pl.id === node.id);
      const card = placement ? (cardsById[placement.cardId] ?? null) : null;
      const effectiveSelected = selectedPlacementIds.includes(node.id)
        ? selectedPlacementIds
        : [node.id];
      setContextTarget({
        kind: "card",
        screenPos: { x: event.clientX, y: event.clientY },
        placementId: node.id,
        card,
        selectedPlacementIds: effectiveSelected
      });
    },
    [cardsById, page.frames, page.placements, selectedPlacementIds]
  );

  const handleSelectionContextMenu = useCallback(
    (event: ReactMouseEvent, selectedNodes: StoryFlowNode[]) => {
      event.preventDefault();
      const cardNodes = selectedNodes.filter((n) => n.type === "stickyCard");
      if (cardNodes.length === 0) return;
      const primary = cardNodes[0];
      const placement = page.placements.find((pl) => pl.id === primary.id);
      const card = placement ? (cardsById[placement.cardId] ?? null) : null;
      setContextTarget({
        kind: "card",
        screenPos: { x: event.clientX, y: event.clientY },
        placementId: primary.id,
        card,
        selectedPlacementIds: cardNodes.map((n) => n.id)
      });
    },
    [cardsById, page.placements]
  );

  const editingFrame = editingFrameId
    ? page.frames.find((f) => f.id === editingFrameId) ?? null
    : null;
  const editingEdge = editingEdgeId
    ? page.edges.find((e) => e.id === editingEdgeId) ?? null
    : null;
  const detailCard = detailCardId ? (cardsById[detailCardId] ?? null) : null;
  const detailCardDocRel =
    detailCard &&
    (detailCard.origin.kind === "doc-excerpt" || detailCard.origin.kind === "doc-whole")
      ? detailCard.origin.relPath
      : undefined;

  const clearSelectionAndInspector = () => {
    setEditingPlacementId(null);
    setInlineEditPlacementId(null);
    setEditingFrameId(null);
    setEditingEdgeId(null);
    setSelectedPlacementIds([]);
    setContextTarget(null);
    setNodes((prev) => prev.map((n) => (n.selected ? { ...n, selected: false } : n)));
  };

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      className="ns-board-view ns-storyline-main"
    >
      <StoryCanvasToolbar
        page={page}
        selectedPlacementCount={selectedPlacementIds.length}
        importingOutline={importingOutline}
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
          panOnDrag={[1]}
          selectionOnDrag={true}
          selectionMode={SelectionMode.Partial}
          panActivationKeyCode="Space"
          panOnScroll={false}
          zoomOnScroll={true}
          zoomOnPinch={true}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onNodeDragStart={(event, node, draggedNodes) => {
            setContextTarget(null);
            actions.handleNodeDragStart(event, node, draggedNodes);
          }}
          onNodeDrag={actions.handleNodeDrag}
          onNodeDragStop={actions.handleNodeDragStop}
          onMoveStart={() => setContextTarget(null)}
          onConnect={actions.handleConnect}
          onPaneContextMenu={handlePaneContextMenu}
          onNodeContextMenu={handleNodeContextMenu}
          onSelectionContextMenu={handleSelectionContextMenu}
          onSelectionChange={(params: OnSelectionChangeParams) => {
            const cardIds = params.nodes
              .filter((n) => n.type === "stickyCard")
              .map((n) => n.id);
            setSelectedPlacementIds(cardIds);
          }}
          onNodeClick={(_e, node) => {
            rootRef.current?.focus({ preventScroll: true });
            setContextTarget(null);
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
            setContextTarget(null);
            setEditingPlacementId(null);
            setEditingFrameId(null);
            setEditingEdgeId(edge.id);
          }}
          onPaneClick={() => {
            rootRef.current?.focus({ preventScroll: true });
            setContextTarget(null);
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

        <WhiteboardContextMenu
          target={contextTarget}
          isPopout={isPopout}
          importingOutline={importingOutline}
          floatingCardIds={floatingCardIds}
          onClose={() => setContextTarget(null)}
          onCreateCardAt={(pos) => void actions.createCardAt(pos)}
          onCreateFrameAt={(pos) => actions.createFrameAt(pos)}
          onImportFromOutline={() => void actions.handleImportFromOutline()}
          onFitView={() => void fitView({ padding: 0.2, duration: 240 })}
          onInlineEditPlacement={handleStartInlineEdit}
          onOpenDetailModal={handleOpenDetailModal}
          onChangeCardColor={(card, color) =>
            actions.handleUpdateCard({
              id: card.id,
              title: card.title,
              content: card.content,
              color
            })
          }
          onPinCard={actions.handlePinCard}
          onExportSelectedToCard={(ids) => void actions.handleExportToCard(ids)}
          onExportSelectedToMd={(ids) => handleExportSelectionToMd(ids)}
          onExportSingleCardToMd={handleExportSingleCardToMd}
          onRemovePlacement={actions.handleRemovePlacement}
          onRenameFrame={(frame) => {
            setEditingEdgeId(null);
            setEditingPlacementId(null);
            setEditingFrameId(frame.id);
            setRenameFrameSignalById((prev) => ({
              ...prev,
              [frame.id]: (prev[frame.id] ?? 0) + 1
            }));
          }}
          onChangeFrameColor={(frameId, color) => actions.handleUpdateFrame(frameId, { color })}
          onDeleteFrame={actions.handleDeleteFrame}
        />

        <StoryNodeInspector
          frame={editingFrame}
          edge={editingEdge}
          selectedPlacementIds={selectedPlacementIds}
          onUpdateFrame={actions.handleUpdateFrame}
          onDeleteFrame={actions.handleDeleteFrame}
          onUpdateEdge={actions.handleUpdateEdge}
          onDeleteEdge={actions.handleDeleteEdge}
          onExportSelectedToCard={() => void actions.handleExportToCard(selectedPlacementIds)}
          onExportSelectedToMd={() => handleExportSelectionToMd(selectedPlacementIds)}
          onWrapSelectedInFrame={actions.handleWrapSelectedInFrame}
          onRemoveSelectedPlacements={() =>
            actions.handleRemoveSelectedPlacements(selectedPlacementIds)
          }
          onClose={clearSelectionAndInspector}
        />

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

      <CardDetailEditorModal
        open={Boolean(detailCard)}
        card={detailCard}
        initialDraft={detailInitialDraft}
        activeBook={activeBook}
        snapshot={snapshot}
        isPopout={isPopout}
        isFloatingPinned={detailCard ? floatingCardIds.includes(detailCard.id) : false}
        isBrokenLink={isBrokenBoardLink(detailCardDocRel, mdChoices)}
        onClose={() => {
          setDetailCardId(null);
          setDetailInitialDraft(null);
        }}
        onSave={async (input) => useCardStore.getState().upsertCard(input)}
        onTogglePin={actions.handlePinCard}
        onOpenLinkedFile={handleOpenFile}
        onFocusBoardTarget={handleFocusBoardTarget}
        onRequestExportToMd={(draft) => {
          setDetailCardId(null);
          setDetailInitialDraft(null);
          setExportDocTarget(draft);
        }}
      />

      <ExportCardToDocModal
        open={Boolean(exportDocTarget)}
        target={exportDocTarget}
        activeBook={activeBook}
        snapshot={snapshot}
        isPopout={isPopout}
        onClose={() => setExportDocTarget(null)}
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

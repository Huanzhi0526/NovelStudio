import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type RefObject
} from "react";
import type { Edge, OnSelectionChangeParams } from "@xyflow/react";
import type { BookCard, StoryCanvasPage } from "../../shared/types";
import type { ExportCardToDocTarget } from "../cards/ExportCardToDocModal";
import type { StoryFlowNode } from "./board-flow-builder";
import { areSamePlacementSelection } from "./storyline-canvas-node-ops";
import type { WhiteboardContextTarget } from "./WhiteboardContextMenu";

export interface UseStorylineCanvasStateParams {
  page: StoryCanvasPage;
  cardsById: Record<string, BookCard>;
  rootRef?: RefObject<HTMLDivElement | null>;
  pendingFocusTarget: { pageId: string; nodeIds: string[] } | null;
  clearPendingFocusTarget: () => void;
  setNodes: React.Dispatch<React.SetStateAction<StoryFlowNode[]>>;
  screenToFlowPosition: (pos: { x: number; y: number }) => { x: number; y: number };
  fitView: (opts?: { nodes?: Array<{ id: string }>; padding?: number; duration?: number }) => Promise<boolean>;
}

export function useStorylineCanvasState({
  page,
  cardsById,
  rootRef,
  pendingFocusTarget,
  clearPendingFocusTarget,
  setNodes,
  screenToFlowPosition,
  fitView
}: UseStorylineCanvasStateParams) {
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
  const [selectedPlacementIds, setSelectedPlacementIdsRaw] = useState<string[]>([]);
  const selectedPlacementIdsRef = useRef<string[]>(selectedPlacementIds);
  selectedPlacementIdsRef.current = selectedPlacementIds;
  const setSelectedPlacementIds = useCallback<React.Dispatch<React.SetStateAction<string[]>>>(
    (action) => {
      setSelectedPlacementIdsRaw((prev) => {
        const next = typeof action === "function" ? action(prev) : action;
        return areSamePlacementSelection(prev, next) ? prev : next;
      });
    },
    []
  );
  const [contextTarget, setContextTarget] = useState<WhiteboardContextTarget | null>(null);
  const [renameFrameSignalById, setRenameFrameSignalById] = useState<Record<string, number>>({});
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [importingOutline, setImportingOutline] = useState(false);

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
    if (!pendingFocusTarget || pendingFocusTarget.pageId !== page.id) return;
    const validIds = pendingFocusTarget.nodeIds.filter(
      (id) => page.placements.some((p) => p.id === id) || page.frames.some((f) => f.id === id)
    );
    const idSet = new Set(validIds);
    let rafId = 0;
    if (validIds.length > 0) {
      setNodes((prev) => prev.map((n) => ({ ...n, selected: idSet.has(n.id) })));
      const validPlacementIds = validIds.filter((id) => page.placements.some((p) => p.id === id));
      setSelectedPlacementIds(validPlacementIds);
      if (validPlacementIds.length === 1) setEditingPlacementId(validPlacementIds[0]);
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        void fitView({ nodes: validIds.map((id) => ({ id })), padding: 0.35, duration: 280 });
      });
    }
    clearPendingFocusTarget();
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [pendingFocusTarget, page.id, page.placements, page.frames, fitView, setNodes, clearPendingFocusTarget]);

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
      const currentSelected = selectedPlacementIdsRef.current;
      const effectiveSelected = currentSelected.includes(node.id)
        ? currentSelected
        : [node.id];
      setContextTarget({
        kind: "card",
        screenPos: { x: event.clientX, y: event.clientY },
        placementId: node.id,
        card,
        selectedPlacementIds: effectiveSelected
      });
    },
    [cardsById, page.frames, page.placements]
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

  const clearSelectionAndInspector = useCallback(() => {
    setEditingPlacementId(null);
    setInlineEditPlacementId(null);
    setEditingFrameId(null);
    setEditingEdgeId(null);
    setSelectedPlacementIds([]);
    setContextTarget(null);
    setNodes((prev) => prev.map((n) => (n.selected ? { ...n, selected: false } : n)));
  }, [setNodes, setSelectedPlacementIds]);

  const handleFlowMoveStart = useCallback(() => {
    setContextTarget(null);
  }, []);

  const handleFlowSelectionChange = useCallback(
    (params: OnSelectionChangeParams) => {
      setSelectedPlacementIds(
        params.nodes.filter((n) => n.type === "stickyCard").map((n) => n.id)
      );
    },
    [setSelectedPlacementIds]
  );

  const handleFlowNodeClick = useCallback(
    (_e: ReactMouseEvent, node: StoryFlowNode) => {
      rootRef?.current?.focus({ preventScroll: true });
      setContextTarget(null);
      setEditingEdgeId(null);
      if (node.type === "storyFrame") {
        setEditingPlacementId(null);
        setEditingFrameId(node.id);
      } else {
        setEditingFrameId(null);
        setEditingPlacementId(node.id);
      }
    },
    [rootRef]
  );

  const handleFlowEdgeClick = useCallback(
    (_e: ReactMouseEvent, edge: Edge) => {
      rootRef?.current?.focus({ preventScroll: true });
      setContextTarget(null);
      setEditingPlacementId(null);
      setEditingFrameId(null);
      setEditingEdgeId(edge.id);
    },
    [rootRef]
  );

  const handleFlowPaneClick = useCallback(() => {
    rootRef?.current?.focus({ preventScroll: true });
    setContextTarget(null);
    setEditingPlacementId(null);
    setEditingFrameId(null);
    setEditingEdgeId(null);
  }, [rootRef]);

  return {
    editingPlacementId,
    setEditingPlacementId,
    inlineEditPlacementId,
    setInlineEditPlacementId,
    detailCardId,
    setDetailCardId,
    detailInitialDraft,
    setDetailInitialDraft,
    exportDocTarget,
    setExportDocTarget,
    editingFrameId,
    setEditingFrameId,
    editingEdgeId,
    setEditingEdgeId,
    selectedPlacementIds,
    setSelectedPlacementIds,
    contextTarget,
    setContextTarget,
    renameFrameSignalById,
    setRenameFrameSignalById,
    toastMessage,
    showToast,
    importingOutline,
    setImportingOutline,
    handleOpenDetailModal,
    handleStartInlineEdit,
    handleStopInlineEdit,
    handleEditPlacement,
    handlePaneContextMenu,
    handleNodeContextMenu,
    handleSelectionContextMenu,
    clearSelectionAndInspector,
    handleFlowMoveStart,
    handleFlowSelectionChange,
    handleFlowNodeClick,
    handleFlowEdgeClick,
    handleFlowPaneClick
  };
}

import { useCallback, useMemo, useRef } from "react";
import type {
  BookCard,
  BookCardColor,
  BookCardOrigin,
  BookCardUpsertInput,
  BookContextInfo,
  BookVisualBoard,
  StoryCanvasCardPlacement,
  StoryCanvasPage
} from "../../shared/types";
import { useBoardStore } from "../stores/board-store";
import { useCardStore } from "../stores/card-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import type { StoryFlowNode } from "./board-flow-builder";
import {
  createUniqueBoardItemId,
  STICKY_CARD_HEIGHT,
  STICKY_CARD_WIDTH
} from "./board-utils";
import {
  applyLiveNodeResize,
  buildReplacePageContentOp,
  isSameLoadedBookRoot,
  mapBoardPage
} from "./storyline-canvas-node-ops";
import { useStorylineCanvasTransfer } from "./useStorylineCanvasTransfer";
import { useStorylineFrameDrag } from "./useStorylineFrameDrag";
import { useStorylineFrameEdgeOps } from "./useStorylineFrameEdgeOps";

export interface UseStorylineCanvasActionsParams {
  board: BookVisualBoard;
  page: StoryCanvasPage;
  activeBook: BookContextInfo;
  cardsById: Record<string, BookCard>;
  selectedPlacementIds: string[];
  editingPlacementId: string | null;
  editingFrameId: string | null;
  editingEdgeId: string | null;
  setEditingPlacementId: (id: string | null) => void;
  setInlineEditPlacementId?: (id: string | null) => void;
  setEditingFrameId: (id: string | null) => void;
  setEditingEdgeId: (id: string | null) => void;
  setSelectedPlacementIds: React.Dispatch<React.SetStateAction<string[]>>;
  setNodes: React.Dispatch<React.SetStateAction<StoryFlowNode[]>>;
  setToastMessage: (msg: string | null) => void;
  setImportingOutline: (loading: boolean) => void;
  screenToFlowPosition: (pos: { x: number; y: number }) => { x: number; y: number };
}

export function useStorylineCanvasActions({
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
  setToastMessage,
  setImportingOutline,
  screenToFlowPosition
}: UseStorylineCanvasActionsParams) {
  const flashStatus = useWorkspaceStore((s) => s.flashStatus);
  const setPromptDialog = useWorkspaceStore((s) => s.setPromptDialog);
  const patchBoard = useBoardStore((s) => s.patchBoard);
  const summariesByRelPath = useBoardStore((s) => s.summariesByRelPath);
  const selectedPlacementIdsRef = useRef(selectedPlacementIds);
  selectedPlacementIdsRef.current = selectedPlacementIds;
  const editingPlacementIdRef = useRef(editingPlacementId);
  editingPlacementIdRef.current = editingPlacementId;

  const isSameLoadedBook = useCallback(
    () => isSameLoadedBookRoot(activeBook.bookRoot),
    [activeBook.bookRoot]
  );

  const updatePageContent = useCallback(
    (updater: (p: StoryCanvasPage) => StoryCanvasPage) => {
      const updatedPage = updater(page);
      void patchBoard([buildReplacePageContentOp(updatedPage)], (prev) =>
        mapBoardPage(prev, page.id, () => updatedPage)
      );
    },
    [page, patchBoard]
  );

  const { handleNodeDragStart, handleNodeDrag, handleNodeDragStop } = useStorylineFrameDrag({
    page,
    setNodes,
    updatePageContent
  });

  const frameEdgeOps = useStorylineFrameEdgeOps({
    page,
    editingFrameId,
    editingEdgeId,
    selectedPlacementIds,
    patchBoard,
    setEditingPlacementId,
    setEditingFrameId,
    setEditingEdgeId
  });

  const placeExistingCardAt = useCallback(
    (cardId: string, worldPos: { x: number; y: number }, opts?: { startInlineEdit?: boolean }) => {
      const latestBoard = useBoardStore.getState().board;
      const latestPage = latestBoard?.pages.find((p) => p.id === page.id) ?? page;
      const existingIds = new Set(latestPage.placements.map((pl) => pl.id));
      const placement: StoryCanvasCardPlacement = {
        id: createUniqueBoardItemId("pl", existingIds),
        cardId,
        position: { x: Math.round(worldPos.x), y: Math.round(worldPos.y) },
        size: { width: STICKY_CARD_WIDTH, height: STICKY_CARD_HEIGHT }
      };

      void patchBoard([{ op: "upsertPlacement", pageId: latestPage.id, placement }], (prev) =>
        mapBoardPage(prev, latestPage.id, (p) => ({ ...p, placements: [...p.placements, placement] }))
      );
      setEditingEdgeId(null);
      setEditingFrameId(null);
      setEditingPlacementId(placement.id);
      if (opts?.startInlineEdit) {
        setInlineEditPlacementId?.(placement.id);
      }
    },
    [page, patchBoard, setEditingEdgeId, setEditingFrameId, setEditingPlacementId, setInlineEditPlacementId]
  );

  const createCardAt = useCallback(
    async (
      worldPos: { x: number; y: number },
      extra?: {
        title?: string;
        content?: string;
        color?: BookCardColor;
        origin?: BookCardOrigin;
      }
    ) => {
      const defaultTitle = `新剧情卡 ${page.placements.length + 1}`;
      const isBlankManual = (!extra?.origin || extra.origin.kind === "manual") && !extra?.content;
      const created = await useCardStore.getState().upsertCard({
        title: extra?.title ?? defaultTitle,
        content: extra?.content ?? "",
        color: extra?.color ?? "yellow",
        origin: extra?.origin ?? { kind: "manual" }
      });
      if (!isSameLoadedBook()) return;
      if (!created) {
        flashStatus("创建卡片失败，请稍后重试");
        return;
      }
      placeExistingCardAt(created.id, worldPos, { startInlineEdit: isBlankManual });
    },
    [flashStatus, isSameLoadedBook, page.placements.length, placeExistingCardAt]
  );

  const handleUpdateCard = useCallback((input: BookCardUpsertInput) => {
    void useCardStore.getState().upsertCard(input);
  }, []);

  const handlePinCard = useCallback(
    (cardId: string) => {
      const outcome = useCardStore.getState().toggleFloatingCard(cardId);
      const msg =
        outcome === "limit"
          ? "最多同时悬浮置顶 3 张便签卡片，请先关闭其中一张"
          : outcome === "pinned"
            ? "已钉为编辑区悬浮便签"
            : "已取消悬浮便签置顶";
      setToastMessage(msg);
      flashStatus(msg);
    },
    [flashStatus, setToastMessage]
  );

  const handleRemovePlacement = useCallback(
    (placementId: string) => {
      if (editingPlacementIdRef.current === placementId) setEditingPlacementId(null);
      setInlineEditPlacementId?.(null);
      setSelectedPlacementIds((prev) => prev.filter((id) => id !== placementId));
      void patchBoard([{ op: "deletePlacement", pageId: page.id, id: placementId }], (prev) =>
        mapBoardPage(prev, page.id, (p) => ({
          ...p,
          placements: p.placements.filter((pl) => pl.id !== placementId),
          edges: p.edges.filter((e) => e.source !== placementId && e.target !== placementId)
        }))
      );
    },
    [page.id, patchBoard, setEditingPlacementId, setInlineEditPlacementId, setSelectedPlacementIds]
  );

  const handleRemoveSelectedPlacements = useCallback(
    (ids?: readonly string[]) => {
      const targetIds = new Set(ids ?? selectedPlacementIdsRef.current);
      if (targetIds.size === 0) return;
      if (editingPlacementIdRef.current && targetIds.has(editingPlacementIdRef.current)) {
        setEditingPlacementId(null);
      }
      setInlineEditPlacementId?.(null);
      setSelectedPlacementIds((prev) => prev.filter((id) => !targetIds.has(id)));
      const nextPage: StoryCanvasPage = {
        ...page,
        placements: page.placements.filter((pl) => !targetIds.has(pl.id)),
        edges: page.edges.filter((e) => !targetIds.has(e.source) && !targetIds.has(e.target))
      };
      void patchBoard([buildReplacePageContentOp(nextPage)], (prev) =>
        mapBoardPage(prev, page.id, (p) => ({
          ...p,
          placements: nextPage.placements,
          edges: nextPage.edges
        }))
      );
      flashStatus(`已从画布移除 ${targetIds.size} 张卡片（卡片盒原件保留）`);
    },
    [flashStatus, page, patchBoard, setEditingPlacementId, setInlineEditPlacementId, setSelectedPlacementIds]
  );

  const handleDeleteCardFromBox = useCallback(
    (card: BookCard, placementId: string) => {
      setPromptDialog({
        kind: "confirm",
        title: "彻底删除卡片原件",
        message: `确定从卡片盒中永久删除「${card.title}」吗？当前画布中引用该卡片的节点也将一并移除。`,
        confirmLabel: "永久删除",
        danger: true,
        onConfirm: () => {
          void (async () => {
            const ok = await useCardStore.getState().deleteCard(card.id);
            if (!ok || !isSameLoadedBook()) return;
            if (editingPlacementIdRef.current === placementId) setEditingPlacementId(null);
            const latestPage =
              useBoardStore.getState().board?.pages.find((p) => p.id === page.id) ?? page;
            const removedIds = new Set(
              latestPage.placements.filter((pl) => pl.cardId === card.id).map((pl) => pl.id)
            );
            setSelectedPlacementIds((prev) => prev.filter((id) => !removedIds.has(id)));
            if (removedIds.size > 0) {
              const nextPage: StoryCanvasPage = {
                ...latestPage,
                placements: latestPage.placements.filter((pl) => pl.cardId !== card.id),
                edges: latestPage.edges.filter(
                  (e) => !removedIds.has(e.source) && !removedIds.has(e.target)
                )
              };
              void patchBoard([buildReplacePageContentOp(nextPage)], (prev) =>
                mapBoardPage(prev, latestPage.id, (p) => ({
                  ...p,
                  placements: nextPage.placements,
                  edges: nextPage.edges
                }))
              );
            }
            flashStatus(`已永久删除卡片「${card.title}」`);
          })();
        }
      });
    },
    [flashStatus, isSameLoadedBook, page, patchBoard, setEditingPlacementId, setPromptDialog, setSelectedPlacementIds]
  );

  const handleResizeNodeLive = useCallback(
    (nodeId: string, width: number, height: number, x: number, y: number) => {
      setNodes((prev) => applyLiveNodeResize(prev, nodeId, width, height, x, y));
    },
    [setNodes]
  );

  const handleResizeCardEnd = useCallback(
    (placementId: string, width: number, height: number, x: number, y: number) => {
      const latestBoard = useBoardStore.getState().board;
      const latestPage = latestBoard?.pages.find((p) => p.id === page.id) ?? page;
      const existing = latestPage.placements.find((pl) => pl.id === placementId);
      if (!existing) return;
      const updated: StoryCanvasCardPlacement = {
        ...existing,
        position: { x, y },
        size: { width, height }
      };
      void patchBoard([{ op: "upsertPlacement", pageId: latestPage.id, placement: updated }], (prev) =>
        mapBoardPage(prev, latestPage.id, (p) => ({
          ...p,
          placements: p.placements.map((pl) => (pl.id === placementId ? updated : pl))
        }))
      );
    },
    [page, patchBoard]
  );

  const transfer = useStorylineCanvasTransfer({
    page,
    activeBook,
    cardsById,
    summariesByRelPath,
    isSameLoadedBook,
    patchBoard,
    placeExistingCardAt,
    createCardAt,
    screenToFlowPosition,
    flashStatus,
    setToastMessage,
    setImportingOutline
  });

  return useMemo(
    () => ({
      updatePageContent,
      createCardAt,
      handleUpdateCard,
      handlePinCard,
      handleRemovePlacement,
      handleRemoveSelectedPlacements,
      handleDeleteCardFromBox,
      handleResizeFrameLive: handleResizeNodeLive,
      handleResizeCardLive: handleResizeNodeLive,
      handleResizeCardEnd,
      handleNodeDragStart,
      handleNodeDrag,
      handleNodeDragStop,
      ...frameEdgeOps,
      ...transfer
    }),
    [
      updatePageContent,
      createCardAt,
      handleUpdateCard,
      handlePinCard,
      handleRemovePlacement,
      handleRemoveSelectedPlacements,
      handleDeleteCardFromBox,
      handleResizeNodeLive,
      handleResizeCardEnd,
      handleNodeDragStart,
      handleNodeDrag,
      handleNodeDragStop,
      frameEdgeOps,
      transfer
    ]
  );
}

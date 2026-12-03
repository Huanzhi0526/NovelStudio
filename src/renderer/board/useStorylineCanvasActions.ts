import { useCallback, type DragEvent, type MouseEvent as ReactMouseEvent } from "react";
import { type Connection } from "@xyflow/react";
import { stripDocExtension } from "../../shared/doc-templates";
import type {
  BookCard,
  BookCardColor,
  BookCardOrigin,
  BookCardUpsertInput,
  BookContextInfo,
  BookVisualBoard,
  StoryBoardEdge,
  StoryCanvasCardPlacement,
  StoryCanvasFrame,
  StoryCanvasPage
} from "../../shared/types";
import { useBoardStore } from "../stores/board-store";
import { CARD_DND_MIME, useCardStore } from "../stores/card-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import type { StoryFlowNode } from "./board-flow-builder";
import {
  computeBoundingFrameForPlacements,
  createUniqueBoardItemId,
  DEFAULT_FRAME_HEIGHT,
  DEFAULT_FRAME_WIDTH,
  extractDocSummarySnippet,
  FILE_DND_MIME,
  STICKY_CARD_HEIGHT,
  STICKY_CARD_WIDTH,
  type DraggedBookFilePayload
} from "./board-utils";
import { buildExportedStorylineCard } from "./storyline-card-exporter";
import { buildImportedOutlinePageContent } from "./storyline-outline-importer";
import { useStorylineFrameDrag } from "./useStorylineFrameDrag";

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

function normalizeRoot(pathStr: string | null | undefined): string {
  return String(pathStr ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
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

  const isSameLoadedBook = useCallback(() => {
    const state = useBoardStore.getState();
    return (
      normalizeRoot(state.bookRoot) === normalizeRoot(activeBook.bookRoot) &&
      normalizeRoot(state.loadedBookRoot) === normalizeRoot(activeBook.bookRoot)
    );
  }, [activeBook.bookRoot]);

  const updatePageContent = useCallback(
    (updater: (p: StoryCanvasPage) => StoryCanvasPage) => {
      const updatedPage = updater(page);
      void patchBoard(
        [
          {
            op: "replacePageContent",
            pageId: page.id,
            name: updatedPage.name,
            edgeStyle: updatedPage.edgeStyle,
            frames: updatedPage.frames,
            placements: updatedPage.placements,
            edges: updatedPage.edges
          }
        ],
        (prev) => ({
          ...prev,
          pages: prev.pages.map((p) => (p.id === page.id ? updatedPage : p))
        })
      );
    },
    [page, patchBoard]
  );

  const { handleNodeDragStart, handleNodeDrag, handleNodeDragStop } = useStorylineFrameDrag({
    page,
    setNodes,
    updatePageContent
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

      void patchBoard(
        [{ op: "upsertPlacement", pageId: latestPage.id, placement }],
        (prev) => ({
          ...prev,
          pages: prev.pages.map((p) =>
            p.id === latestPage.id
              ? { ...p, placements: [...p.placements, placement] }
              : p
          )
        })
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

  const createFrameAt = useCallback(
    (
      worldPos: { x: number; y: number },
      options?: {
        size?: { width: number; height: number };
        title?: string;
        color?: BookCardColor;
      }
    ) => {
      const existingIds = new Set(page.frames.map((f) => f.id));
      const frame: StoryCanvasFrame = {
        id: createUniqueBoardItemId("frame", existingIds),
        title: options?.title ?? `画框 ${page.frames.length + 1}`,
        color: options?.color ?? "gray",
        position: { x: Math.round(worldPos.x), y: Math.round(worldPos.y) },
        size: options?.size ?? { width: DEFAULT_FRAME_WIDTH, height: DEFAULT_FRAME_HEIGHT }
      };
      void patchBoard([{ op: "upsertFrame", pageId: page.id, frame }], (prev) => ({
        ...prev,
        pages: prev.pages.map((p) =>
          p.id === page.id ? { ...p, frames: [...p.frames, frame] } : p
        )
      }));
      setEditingEdgeId(null);
      setEditingPlacementId(null);
      setEditingFrameId(frame.id);
    },
    [page.frames, page.id, patchBoard, setEditingEdgeId, setEditingFrameId, setEditingPlacementId]
  );

  const handleWrapSelectedInFrame = useCallback(() => {
    const selectedSet = new Set(selectedPlacementIds);
    const targets = page.placements.filter((p) => selectedSet.has(p.id));
    if (targets.length === 0) return;
    const bounds = computeBoundingFrameForPlacements(targets);
    createFrameAt(bounds.position, { size: bounds.size });
  }, [createFrameAt, page.placements, selectedPlacementIds]);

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
      if (editingPlacementId === placementId) setEditingPlacementId(null);
      setInlineEditPlacementId?.(null);
      setSelectedPlacementIds((prev) => prev.filter((id) => id !== placementId));
      void patchBoard([{ op: "deletePlacement", pageId: page.id, id: placementId }], (prev) => ({
        ...prev,
        pages: prev.pages.map((p) =>
          p.id === page.id
            ? {
                ...p,
                placements: p.placements.filter((pl) => pl.id !== placementId),
                edges: p.edges.filter((e) => e.source !== placementId && e.target !== placementId)
              }
            : p
        )
      }));
    },
    [editingPlacementId, page.id, patchBoard, setEditingPlacementId, setInlineEditPlacementId, setSelectedPlacementIds]
  );

  const handleRemoveSelectedPlacements = useCallback(
    (ids?: readonly string[]) => {
      const targetIds = new Set(ids ?? selectedPlacementIds);
      if (targetIds.size === 0) return;
      if (editingPlacementId && targetIds.has(editingPlacementId)) {
        setEditingPlacementId(null);
      }
      setInlineEditPlacementId?.(null);
      setSelectedPlacementIds((prev) => prev.filter((id) => !targetIds.has(id)));
      const nextPlacements = page.placements.filter((pl) => !targetIds.has(pl.id));
      const nextEdges = page.edges.filter(
        (e) => !targetIds.has(e.source) && !targetIds.has(e.target)
      );
      void patchBoard(
        [
          {
            op: "replacePageContent",
            pageId: page.id,
            name: page.name,
            edgeStyle: page.edgeStyle,
            frames: page.frames,
            placements: nextPlacements,
            edges: nextEdges
          }
        ],
        (prev) => ({
          ...prev,
          pages: prev.pages.map((p) =>
            p.id === page.id ? { ...p, placements: nextPlacements, edges: nextEdges } : p
          )
        })
      );
      flashStatus(`已从画布移除 ${targetIds.size} 张卡片（卡片盒原件保留）`);
    },
    [
      editingPlacementId,
      flashStatus,
      page.edgeStyle,
      page.edges,
      page.frames,
      page.id,
      page.name,
      page.placements,
      patchBoard,
      selectedPlacementIds,
      setEditingPlacementId,
      setInlineEditPlacementId,
      setSelectedPlacementIds
    ]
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
            if (editingPlacementId === placementId) setEditingPlacementId(null);
            const latestPage =
              useBoardStore.getState().board?.pages.find((p) => p.id === page.id) ?? page;
            const removedIds = new Set(
              latestPage.placements.filter((pl) => pl.cardId === card.id).map((pl) => pl.id)
            );
            setSelectedPlacementIds((prev) => prev.filter((id) => !removedIds.has(id)));
            if (removedIds.size > 0) {
              const nextPlacements = latestPage.placements.filter((pl) => pl.cardId !== card.id);
              const nextEdges = latestPage.edges.filter(
                (e) => !removedIds.has(e.source) && !removedIds.has(e.target)
              );
              void patchBoard(
                [
                  {
                    op: "replacePageContent",
                    pageId: latestPage.id,
                    name: latestPage.name,
                    edgeStyle: latestPage.edgeStyle,
                    frames: latestPage.frames,
                    placements: nextPlacements,
                    edges: nextEdges
                  }
                ],
                (prev) => ({
                  ...prev,
                  pages: prev.pages.map((p) =>
                    p.id === latestPage.id
                      ? { ...p, placements: nextPlacements, edges: nextEdges }
                      : p
                  )
                })
              );
            }
            flashStatus(`已永久删除卡片「${card.title}」`);
          })();
        }
      });
    },
    [
      editingPlacementId,
      flashStatus,
      isSameLoadedBook,
      page,
      patchBoard,
      setEditingPlacementId,
      setPromptDialog,
      setSelectedPlacementIds
    ]
  );

  const handleUpdateFrame = useCallback(
    (frameId: string, patch: { title?: string; color?: BookCardColor }) => {
      const existing = page.frames.find((f) => f.id === frameId);
      if (!existing) return;
      const updated: StoryCanvasFrame = {
        ...existing,
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.color !== undefined ? { color: patch.color } : {})
      };
      void patchBoard([{ op: "upsertFrame", pageId: page.id, frame: updated }], (prev) => ({
        ...prev,
        pages: prev.pages.map((p) =>
          p.id === page.id
            ? { ...p, frames: p.frames.map((f) => (f.id === frameId ? updated : f)) }
            : p
        )
      }));
    },
    [page.frames, page.id, patchBoard]
  );

  const handleDeleteFrame = useCallback(
    (frameId: string) => {
      if (editingFrameId === frameId) setEditingFrameId(null);
      void patchBoard([{ op: "deleteFrame", pageId: page.id, id: frameId }], (prev) => ({
        ...prev,
        pages: prev.pages.map((p) =>
          p.id === page.id ? { ...p, frames: p.frames.filter((f) => f.id !== frameId) } : p
        )
      }));
    },
    [editingFrameId, page.id, patchBoard, setEditingFrameId]
  );

  const handleResizeFrameLive = useCallback(
    (frameId: string, width: number, height: number, x: number, y: number) => {
      setNodes((prev) =>
        prev.map((node) =>
          node.id === frameId
            ? { ...node, position: { x, y }, width, height, style: { ...node.style, width, height } }
            : node
        )
      );
    },
    [setNodes]
  );

  const handleResizeFrameEnd = useCallback(
    (frameId: string, width: number, height: number, x: number, y: number) => {
      const existing = page.frames.find((f) => f.id === frameId);
      if (!existing) return;
      const updated: StoryCanvasFrame = { ...existing, position: { x, y }, size: { width, height } };
      void patchBoard([{ op: "upsertFrame", pageId: page.id, frame: updated }], (prev) => ({
        ...prev,
        pages: prev.pages.map((p) =>
          p.id === page.id
            ? { ...p, frames: p.frames.map((f) => (f.id === frameId ? updated : f)) }
            : p
        )
      }));
    },
    [page.frames, page.id, patchBoard]
  );

  const handleResizeCardLive = useCallback(
    (placementId: string, width: number, height: number, x: number, y: number) => {
      setNodes((prev) =>
        prev.map((node) =>
          node.id === placementId
            ? { ...node, position: { x, y }, width, height, style: { ...node.style, width, height } }
            : node
        )
      );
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
      void patchBoard(
        [{ op: "upsertPlacement", pageId: latestPage.id, placement: updated }],
        (prev) => ({
          ...prev,
          pages: prev.pages.map((p) =>
            p.id === latestPage.id
              ? {
                  ...p,
                  placements: p.placements.map((pl) => (pl.id === placementId ? updated : pl))
                }
              : p
          )
        })
      );
    },
    [page, patchBoard]
  );

  const handleConnect = useCallback(
    (conn: Connection) => {
      if (!conn.source || !conn.target || conn.source === conn.target) return;
      const placementIds = new Set(page.placements.map((pl) => pl.id));
      if (!placementIds.has(conn.source) || !placementIds.has(conn.target)) return;
      const existingEdgeIds = new Set(page.edges.map((e) => e.id));
      const newEdge: StoryBoardEdge = {
        id: createUniqueBoardItemId("edge", existingEdgeIds),
        source: conn.source,
        target: conn.target
      };
      void patchBoard([{ op: "upsertEdge", pageId: page.id, edge: newEdge }], (prev) => ({
        ...prev,
        pages: prev.pages.map((p) =>
          p.id === page.id ? { ...p, edges: [...p.edges, newEdge] } : p
        )
      }));
    },
    [page.edges, page.id, page.placements, patchBoard]
  );

  const handlePaneDoubleClick = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement;
      if (!target.closest(".react-flow__pane")) return;
      void createCardAt(screenToFlowPosition({ x: e.clientX, y: e.clientY }));
    },
    [createCardAt, screenToFlowPosition]
  );

  const handleDragOver = useCallback((e: DragEvent<HTMLDivElement>) => {
    const types = Array.from(e.dataTransfer.types);
    if (types.includes(CARD_DND_MIME) || types.includes(FILE_DND_MIME)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    }
  }, []);

  const handleDrop = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      const dropPos = screenToFlowPosition({ x: e.clientX, y: e.clientY });

      const cardRaw = e.dataTransfer.getData(CARD_DND_MIME);
      if (cardRaw) {
        e.preventDefault();
        try {
          const parsed = JSON.parse(cardRaw) as { cardId?: string; id?: string };
          const cardId = parsed.cardId ?? parsed.id;
          if (!cardId || !useCardStore.getState().cards.some((c) => c.id === cardId)) return;
          placeExistingCardAt(cardId, dropPos);
        } catch {
          // ignore invalid drag payload
        }
        return;
      }

      const fileRaw = e.dataTransfer.getData(FILE_DND_MIME);
      if (!fileRaw) return;
      e.preventDefault();
      try {
        const payload = JSON.parse(fileRaw) as DraggedBookFilePayload;
        if (!payload.bookRelPath.toLowerCase().endsWith(".md")) return;
        const title = stripDocExtension(payload.name);
        void (async () => {
          let content = summariesByRelPath[payload.bookRelPath]?.trim() ?? "";
          if (!content && window.novelApi?.file?.read) {
            const wsRoot = useWorkspaceStore.getState().snapshot?.workspaceRoot;
            const fileRes = await window.novelApi.file.read(payload.relPath, wsRoot);
            if (fileRes.ok) content = extractDocSummarySnippet(fileRes.data.content);
          }
          if (!isSameLoadedBook()) return;
          await createCardAt(dropPos, {
            title,
            content,
            color: "yellow",
            origin: { kind: "doc-whole", relPath: payload.bookRelPath }
          });
        })();
      } catch {
        // ignore invalid drag payload
      }
    },
    [createCardAt, isSameLoadedBook, placeExistingCardAt, screenToFlowPosition, summariesByRelPath]
  );

  const handleExportToCard = useCallback(
    async (selectedIds?: readonly string[]) => {
      const upsertInput = buildExportedStorylineCard({
        page,
        cardsById,
        selectedPlacementIds: selectedIds
      });
      if (!upsertInput) {
        flashStatus("当前没有可导出的故事线卡片");
        return;
      }
      const created = await useCardStore.getState().upsertCard(upsertInput);
      if (!isSameLoadedBook()) return;
      if (!created) {
        flashStatus("导出故事线卡片失败");
        return;
      }
      const msg = `已导出为新卡片「${created.title}」并存入卡片盒，可在总纲画布拖入串联`;
      setToastMessage(msg);
      flashStatus(msg);
    },
    [cardsById, flashStatus, isSameLoadedBook, page, setToastMessage]
  );

  const handleImportFromOutline = useCallback(async () => {
    const api = window.novelApi;
    if (!api?.board?.getOutlinePresetData) return;
    setImportingOutline(true);
    try {
      const res = await api.board.getOutlinePresetData({
        bookId: activeBook.id,
        bookRoot: activeBook.bookRoot,
        sourceDir: "大纲"
      });
      if (!isSameLoadedBook()) return;
      if (!res.ok) {
        flashStatus(`读取大纲目录失败：${res.error}`);
        return;
      }
      if (res.data.tree.length === 0) {
        flashStatus("当前作品「大纲/」目录下暂无文档或子文件夹");
        return;
      }
      useBoardStore.getState().mergeOutlinePresetData(activeBook.bookRoot, res.data);
      const latestPage =
        useBoardStore.getState().board?.pages.find((p) => p.id === page.id) ?? page;
      const imported = await buildImportedOutlinePageContent({
        presetData: res.data,
        page: latestPage,
        existingCards: useCardStore.getState().cards,
        upsertCard: (input) => useCardStore.getState().upsertCard(input),
        isStillValid: isSameLoadedBook
      });
      if (!imported || !isSameLoadedBook()) return;

      void patchBoard(
        [
          {
            op: "replacePageContent",
            pageId: latestPage.id,
            name: latestPage.name,
            edgeStyle: latestPage.edgeStyle,
            frames: imported.frames,
            placements: imported.placements,
            edges: imported.edges
          }
        ],
        (prev) => ({
          ...prev,
          pages: prev.pages.map((p) =>
            p.id === latestPage.id
              ? { ...p, frames: imported.frames, placements: imported.placements, edges: imported.edges }
              : p
          )
        })
      );
      const msg = `已从大纲导入 ${imported.importedCount} 张卡片并串联`;
      setToastMessage(msg);
      flashStatus(msg);
    } finally {
      setImportingOutline(false);
    }
  }, [
    activeBook.bookRoot,
    activeBook.id,
    flashStatus,
    isSameLoadedBook,
    page,
    patchBoard,
    setImportingOutline,
    setToastMessage
  ]);

  const handleUpdateEdge = useCallback(
    (nextEdge: StoryBoardEdge) => {
      void patchBoard([{ op: "upsertEdge", pageId: page.id, edge: nextEdge }], (prev) => ({
        ...prev,
        pages: prev.pages.map((p) =>
          p.id === page.id
            ? { ...p, edges: p.edges.map((e) => (e.id === nextEdge.id ? nextEdge : e)) }
            : p
        )
      }));
    },
    [page.id, patchBoard]
  );

  const handleDeleteEdge = useCallback(
    (edgeId: string) => {
      if (editingEdgeId === edgeId) setEditingEdgeId(null);
      void patchBoard([{ op: "deleteEdge", pageId: page.id, id: edgeId }], (prev) => ({
        ...prev,
        pages: prev.pages.map((p) =>
          p.id === page.id ? { ...p, edges: p.edges.filter((e) => e.id !== edgeId) } : p
        )
      }));
    },
    [editingEdgeId, page.id, patchBoard, setEditingEdgeId]
  );

  return {
    updatePageContent,
    createCardAt,
    createFrameAt,
    handleWrapSelectedInFrame,
    handleUpdateCard,
    handlePinCard,
    handleRemovePlacement,
    handleRemoveSelectedPlacements,
    handleDeleteCardFromBox,
    handleUpdateFrame,
    handleDeleteFrame,
    handleResizeFrameLive,
    handleResizeFrameEnd,
    handleResizeCardLive,
    handleResizeCardEnd,
    handleNodeDragStart,
    handleNodeDrag,
    handleNodeDragStop,
    handleConnect,
    handlePaneDoubleClick,
    handleDragOver,
    handleDrop,
    handleExportToCard,
    handleImportFromOutline,
    handleUpdateEdge,
    handleDeleteEdge
  };
}

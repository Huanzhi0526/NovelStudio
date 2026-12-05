import { useCallback, useMemo, type DragEvent, type MouseEvent as ReactMouseEvent } from "react";
import { stripDocExtension } from "../../shared/doc-templates";
import type {
  BookCard,
  BookCardColor,
  BookCardOrigin,
  BookContextInfo,
  StoryCanvasPage
} from "../../shared/types";
import { useBoardStore } from "../stores/board-store";
import { CARD_DND_MIME, useCardStore } from "../stores/card-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import { extractDocSummarySnippet, FILE_DND_MIME, type DraggedBookFilePayload } from "./board-utils";
import { buildExportedStorylineCard } from "./storyline-card-exporter";
import { buildImportedOutlinePageContent } from "./storyline-outline-importer";
import { buildReplacePageContentOp, mapBoardPage } from "./storyline-canvas-node-ops";

type PatchBoardFn = ReturnType<typeof useBoardStore.getState>["patchBoard"];

export interface UseStorylineCanvasTransferParams {
  page: StoryCanvasPage;
  activeBook: BookContextInfo;
  cardsById: Record<string, BookCard>;
  summariesByRelPath: Record<string, string>;
  isSameLoadedBook: () => boolean;
  patchBoard: PatchBoardFn;
  placeExistingCardAt: (
    cardId: string,
    worldPos: { x: number; y: number },
    opts?: { startInlineEdit?: boolean }
  ) => void;
  createCardAt: (
    worldPos: { x: number; y: number },
    extra?: {
      title?: string;
      content?: string;
      color?: BookCardColor;
      origin?: BookCardOrigin;
    }
  ) => Promise<void>;
  screenToFlowPosition: (pos: { x: number; y: number }) => { x: number; y: number };
  flashStatus: (msg: string) => void;
  setToastMessage: (msg: string | null) => void;
  setImportingOutline: (loading: boolean) => void;
}

export function useStorylineCanvasTransfer({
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
}: UseStorylineCanvasTransferParams) {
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

      const updatedPage: StoryCanvasPage = {
        ...latestPage,
        frames: imported.frames,
        placements: imported.placements,
        edges: imported.edges
      };
      void patchBoard([buildReplacePageContentOp(updatedPage)], (prev) =>
        mapBoardPage(prev, latestPage.id, () => updatedPage)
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

  return useMemo(
    () => ({
      handlePaneDoubleClick,
      handleDragOver,
      handleDrop,
      handleExportToCard,
      handleImportFromOutline
    }),
    [
      handlePaneDoubleClick,
      handleDragOver,
      handleDrop,
      handleExportToCard,
      handleImportFromOutline
    ]
  );
}

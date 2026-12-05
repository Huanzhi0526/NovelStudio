import type { BookCard, BookCardColor, BookCardOrigin, BookContextInfo, WorkspaceSnapshot } from "../../shared/types";
import type { FlatSelectOption } from "../components/ui";
import { toWorkspaceRelPath, useBoardStore } from "../stores/board-store";
import { useWorkspaceStore } from "../stores/workspace-store";

export const COLOR_FILTER_OPTIONS: readonly FlatSelectOption[] = [
  { value: "all", label: "全部颜色" },
  { value: "yellow", label: "暖黄便签" },
  { value: "blue", label: "浅蓝便签" },
  { value: "green", label: "浅绿便签" },
  { value: "pink", label: "柔粉便签" },
  { value: "purple", label: "淡紫便签" },
  { value: "gray", label: "素灰便签" }
];

export const ORIGIN_FILTER_OPTIONS: readonly FlatSelectOption[] = [
  { value: "all", label: "全部来源" },
  { value: "manual", label: "手动新建" },
  { value: "doc-excerpt", label: "正文摘录" },
  { value: "doc-whole", label: "整篇生成" },
  { value: "storyline-export", label: "故事线导出" }
];

export const COLOR_LABELS: Record<BookCardColor, string> = {
  yellow: "暖黄",
  blue: "浅蓝",
  green: "浅绿",
  pink: "柔粉",
  purple: "淡紫",
  gray: "素灰"
};

export function jumpToCardOrigin(
  origin: BookCardOrigin,
  activeBook: BookContextInfo | null,
  snapshot: WorkspaceSnapshot | null
): void {
  if (origin.kind === "doc-excerpt" || origin.kind === "doc-whole") {
    if (!activeBook || !snapshot) return;
    const workspaceRelPath = toWorkspaceRelPath(activeBook, snapshot.mode, origin.relPath);
    void useWorkspaceStore.getState().jumpToDocumentLocation(workspaceRelPath, {
      snippet: origin.kind === "doc-excerpt" ? origin.anchorSnippet : undefined,
      line: origin.kind === "doc-excerpt" ? origin.createdAtLine : undefined
    });
    return;
  }
  if (origin.kind === "storyline-export") {
    useWorkspaceStore.getState().setBottomDrawerOpen(true);
    (
      useBoardStore.getState() as {
        focusBoardTarget?: (pageId: string, nodeIds: string[]) => void;
      }
    ).focusBoardTarget?.(origin.pageId, origin.nodeIds);
  }
}

export function confirmDeleteCardFromBox(
  cardId: string,
  cards: readonly BookCard[],
  deleteCard: (id: string) => Promise<boolean>,
  flashStatus: (msg: string) => void
): void {
  const targetCard = cards.find((c) => c.id === cardId);
  const cardTitle = targetCard?.title || "该卡片";
  const board = useBoardStore.getState().board;
  let refPageCount = 0;
  let refPlacementCount = 0;
  if (board) {
    for (const page of board.pages) {
      const hits = page.placements.filter((pl) => pl.cardId === cardId).length;
      if (hits > 0) {
        refPageCount += 1;
        refPlacementCount += hits;
      }
    }
  }

  const detailMsg =
    refPlacementCount > 0
      ? `确定要永久删除卡片「${cardTitle}」吗？它将同时从 ${refPageCount} 个故事线画布页中移除 ${refPlacementCount} 个关联节点。`
      : `确定要永久删除卡片「${cardTitle}」吗？此操作无法撤销。`;

  useWorkspaceStore.getState().setPromptDialog({
    kind: "confirm",
    title: "永久删除卡片",
    message: detailMsg,
    confirmLabel: "确认删除",
    danger: true,
    onConfirm: async () => {
      const deleted = await deleteCard(cardId);
      if (!deleted) return;
      const latestBoard = useBoardStore.getState().board;
      if (latestBoard) {
        const ops: Array<{
          op: "replacePageContent";
          pageId: string;
          name: string;
          edgeStyle: typeof latestBoard.pages[number]["edgeStyle"];
          frames: typeof latestBoard.pages[number]["frames"];
          placements: typeof latestBoard.pages[number]["placements"];
          edges: typeof latestBoard.pages[number]["edges"];
        }> = [];
        const nextPages = latestBoard.pages.map((p) => {
          const removedIds = new Set(
            p.placements.filter((pl) => pl.cardId === cardId).map((pl) => pl.id)
          );
          if (removedIds.size === 0) return p;
          const nextPlacements = p.placements.filter((pl) => pl.cardId !== cardId);
          const nextEdges = p.edges.filter(
            (e) => !removedIds.has(e.source) && !removedIds.has(e.target)
          );
          ops.push({
            op: "replacePageContent",
            pageId: p.id,
            name: p.name,
            edgeStyle: p.edgeStyle,
            frames: p.frames,
            placements: nextPlacements,
            edges: nextEdges
          });
          return { ...p, placements: nextPlacements, edges: nextEdges };
        });
        if (ops.length > 0) {
          void useBoardStore.getState().patchBoard(ops, (prev) => ({
            ...prev,
            pages: nextPages
          }));
        }
      }
      flashStatus(`已永久删除卡片「${cardTitle}」`);
    }
  });
}

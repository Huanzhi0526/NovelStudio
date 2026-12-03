import { MarkerType, type Edge, type Node } from "@xyflow/react";
import type {
  BookCard,
  BookCardColor,
  BookCardUpsertInput,
  BookContextInfo,
  StoryCanvasCardPlacement,
  StoryCanvasPage,
  WorkspaceMode
} from "../../shared/types";
import { toWorkspaceRelPath } from "../stores/board-store";

export const STICKY_CARD_WIDTH = 188;
export const STICKY_CARD_HEIGHT = 172;

export interface BookMdChoice {
  bookRelPath: string;
  workspaceRelPath: string;
  label: string;
}

export interface StickyStoryCardNodeData extends Record<string, unknown> {
  placementId: string;
  cardId: string;
  card: BookCard | null;
  docPreview?: string;
  isBrokenLink?: boolean;
  isActiveFile: boolean;
  isPopout?: boolean;
  isInlineEditing?: boolean;
  onOpenFile: (bookRelPath: string) => void;
  onFocusBoardTarget: (pageId: string, nodeIds: string[]) => void;
  onEditPlacement: (placementId: string) => void;
  onUpdateCard?: (input: BookCardUpsertInput) => void;
  onOpenDetailModal?: (
    placementId: string,
    initialDraft?: { title: string; content: string }
  ) => void;
  onStartInlineEdit?: (placementId: string) => void;
  onStopInlineEdit?: (placementId: string) => void;
  onPinCard: (cardId: string) => void;
  onRemovePlacement: (placementId: string) => void;
  onResizeCardLive: (
    placementId: string,
    width: number,
    height: number,
    x: number,
    y: number
  ) => void;
  onResizeCardEnd: (
    placementId: string,
    width: number,
    height: number,
    x: number,
    y: number
  ) => void;
}

export type StickyStoryCardFlowNode = Node<StickyStoryCardNodeData, "stickyCard">;

export interface StoryFrameNodeData extends Record<string, unknown> {
  frameId: string;
  title: string;
  color?: BookCardColor;
  renameRequestVersion?: number;
  onUpdateFrame: (
    frameId: string,
    patch: { title?: string; color?: BookCardColor }
  ) => void;
  onDeleteFrame: (frameId: string) => void;
  onResizeFrameLive: (
    frameId: string,
    width: number,
    height: number,
    x: number,
    y: number
  ) => void;
  onResizeFrameEnd: (
    frameId: string,
    width: number,
    height: number,
    x: number,
    y: number
  ) => void;
}

export type StoryFrameFlowNode = Node<StoryFrameNodeData, "storyFrame">;

function getPlacementSize(placement: StoryCanvasCardPlacement): {
  width: number;
  height: number;
} {
  return {
    width: placement.size?.width ?? STICKY_CARD_WIDTH,
    height: placement.size?.height ?? STICKY_CARD_HEIGHT
  };
}

function isBoardLinkActiveFile(
  activeRelPath: string | null,
  book: Pick<BookContextInfo, "id"> | null,
  mode: WorkspaceMode,
  linkedRelPath?: string
): boolean {
  if (!activeRelPath || !linkedRelPath) return false;
  return activeRelPath === toWorkspaceRelPath(book, mode, linkedRelPath);
}

function isBrokenBoardLink(
  linkedRelPath: string | undefined,
  mdChoices: ReadonlyArray<BookMdChoice>
): boolean {
  if (!linkedRelPath || mdChoices.length === 0) return false;
  return !mdChoices.some((ch) => ch.bookRelPath === linkedRelPath);
}

export type StoryFlowNode = StickyStoryCardFlowNode | StoryFrameFlowNode;

export interface BuildStoryFlowHandlers {
  onOpenFile: (bookRelPath: string) => void;
  onFocusBoardTarget: (pageId: string, nodeIds: string[]) => void;
  onEditPlacement: (placementId: string) => void;
  onUpdateCard?: (input: BookCardUpsertInput) => void;
  onOpenDetailModal?: (
    placementId: string,
    initialDraft?: { title: string; content: string }
  ) => void;
  onStartInlineEdit?: (placementId: string) => void;
  onStopInlineEdit?: (placementId: string) => void;
  onPinCard: (cardId: string) => void;
  onRemovePlacement: (placementId: string) => void;
  onUpdateFrame: (
    frameId: string,
    patch: { title?: string; color?: BookCardColor }
  ) => void;
  onDeleteFrame: (frameId: string) => void;
  onResizeFrameLive: (
    frameId: string,
    width: number,
    height: number,
    x: number,
    y: number
  ) => void;
  onResizeFrameEnd: (
    frameId: string,
    width: number,
    height: number,
    x: number,
    y: number
  ) => void;
  onResizeCardLive: (
    placementId: string,
    width: number,
    height: number,
    x: number,
    y: number
  ) => void;
  onResizeCardEnd: (
    placementId: string,
    width: number,
    height: number,
    x: number,
    y: number
  ) => void;
}

function resolveDirectionalHandles(
  source: StoryCanvasCardPlacement,
  target: StoryCanvasCardPlacement
): { sourceHandle: string; targetHandle: string } {
  const sSize = getPlacementSize(source);
  const tSize = getPlacementSize(target);
  const sx = source.position.x + sSize.width / 2;
  const sy = source.position.y + sSize.height / 2;
  const tx = target.position.x + tSize.width / 2;
  const ty = target.position.y + tSize.height / 2;
  const dx = tx - sx;
  const dy = ty - sy;

  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0
      ? { sourceHandle: "right", targetHandle: "left" }
      : { sourceHandle: "left", targetHandle: "right" };
  }
  return dy >= 0
    ? { sourceHandle: "bottom", targetHandle: "top" }
    : { sourceHandle: "top", targetHandle: "bottom" };
}

export function buildStoryFlowGraph(
  page: StoryCanvasPage,
  ctx: {
    activeBook: BookContextInfo;
    mode: WorkspaceMode;
    activeRelPath: string | null;
    cardsById: Record<string, BookCard>;
    summariesByRelPath: Record<string, string>;
    mdChoices: ReadonlyArray<BookMdChoice>;
    isPopout?: boolean;
    renameFrameSignalById?: Record<string, number>;
    inlineEditPlacementId?: string | null;
  },
  handlers: BuildStoryFlowHandlers
): { nodes: StoryFlowNode[]; edges: Edge[] } {
  const frameNodes: StoryFrameFlowNode[] = page.frames.map((frame) => ({
    id: frame.id,
    type: "storyFrame",
    position: { x: frame.position.x, y: frame.position.y },
    dragHandle: ".ns-story-frame-drag-zone",
    zIndex: 0,
    style: {
      width: frame.size.width,
      height: frame.size.height,
      zIndex: 0
    },
    data: {
      frameId: frame.id,
      title: frame.title,
      color: frame.color,
      renameRequestVersion: ctx.renameFrameSignalById?.[frame.id] ?? 0,
      onUpdateFrame: handlers.onUpdateFrame,
      onDeleteFrame: handlers.onDeleteFrame,
      onResizeFrameLive: handlers.onResizeFrameLive,
      onResizeFrameEnd: handlers.onResizeFrameEnd
    }
  }));

  const placementById = new Map<string, StoryCanvasCardPlacement>();
  const cardNodes: StickyStoryCardFlowNode[] = page.placements.map((placement) => {
    placementById.set(placement.id, placement);
    const card = ctx.cardsById[placement.cardId] ?? null;
    const docRelPath =
      card && (card.origin.kind === "doc-excerpt" || card.origin.kind === "doc-whole")
        ? card.origin.relPath
        : undefined;
    const docPreview = docRelPath ? ctx.summariesByRelPath[docRelPath] : undefined;
    const width = placement.size?.width ?? STICKY_CARD_WIDTH;
    const height = placement.size?.height ?? STICKY_CARD_HEIGHT;

    return {
      id: placement.id,
      type: "stickyCard",
      position: { x: placement.position.x, y: placement.position.y },
      zIndex: 2,
      style: { width, height, zIndex: 2 },
      data: {
        placementId: placement.id,
        cardId: placement.cardId,
        card,
        docPreview,
        isBrokenLink: isBrokenBoardLink(docRelPath, ctx.mdChoices),
        isActiveFile: isBoardLinkActiveFile(
          ctx.activeRelPath,
          ctx.activeBook,
          ctx.mode,
          docRelPath
        ),
        isPopout: ctx.isPopout,
        isInlineEditing: ctx.inlineEditPlacementId === placement.id,
        onOpenFile: handlers.onOpenFile,
        onFocusBoardTarget: handlers.onFocusBoardTarget,
        onEditPlacement: handlers.onEditPlacement,
        onUpdateCard: handlers.onUpdateCard,
        onOpenDetailModal: handlers.onOpenDetailModal,
        onStartInlineEdit: handlers.onStartInlineEdit,
        onStopInlineEdit: handlers.onStopInlineEdit,
        onPinCard: handlers.onPinCard,
        onRemovePlacement: handlers.onRemovePlacement,
        onResizeCardLive: handlers.onResizeCardLive,
        onResizeCardEnd: handlers.onResizeCardEnd
      }
    };
  });

  const edgeType = page.edgeStyle === "smooth" ? "default" : "smoothstep";
  const edges: Edge[] = [];

  for (const edge of page.edges) {
    const src = placementById.get(edge.source);
    const tgt = placementById.get(edge.target);
    if (!src || !tgt) continue;
    const { sourceHandle, targetHandle } = resolveDirectionalHandles(src, tgt);
    edges.push({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      sourceHandle,
      targetHandle,
      label: edge.label,
      type: edgeType,
      animated: Boolean(edge.dashed),
      style: {
        strokeWidth: 1.7,
        stroke: "var(--accent-primary)",
        ...(edge.dashed ? { strokeDasharray: "6 4" } : {})
      },
      labelStyle: { fill: "var(--text-primary)", fontSize: 11, fontWeight: 500 },
      labelBgStyle: { fill: "var(--bg-surface)", fillOpacity: 0.92 },
      labelBgPadding: [6, 3] as [number, number],
      labelBgBorderRadius: 4,
      markerEnd: { type: MarkerType.ArrowClosed, color: "var(--accent-primary)" }
    });
  }

  return {
    nodes: [...frameNodes, ...cardNodes],
    edges
  };
}

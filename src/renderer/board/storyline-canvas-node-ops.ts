import type { Edge } from "@xyflow/react";
import type {
  BoardPatchOp,
  BookVisualBoard,
  StoryCanvasPage
} from "../../shared/types";
import { useBoardStore } from "../stores/board-store";
import { sameWorkspacePath } from "../stores/workspace-state-types";
import type { StoryFlowNode } from "./board-flow-builder";

export function normalizeBookRoot(pathStr: string | null | undefined): string {
  return String(pathStr ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
}

export function isSameLoadedBookRoot(bookRoot: string): boolean {
  const state = useBoardStore.getState();
  const winNovelApi =
    typeof window !== "undefined"
      ? (window as unknown as { novelApi?: { platform?: NodeJS.Platform } }).novelApi
      : undefined;
  const platform = winNovelApi?.platform;
  return (
    sameWorkspacePath(state.bookRoot, bookRoot, platform) &&
    sameWorkspacePath(state.loadedBookRoot, bookRoot, platform)
  );
}

export function areSamePlacementSelection(
  prev: readonly string[],
  next: readonly string[]
): boolean {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i++) {
    if (prev[i] !== next[i]) return false;
  }
  return true;
}

export function mapBoardPage(
  prev: BookVisualBoard,
  pageId: string,
  transform: (page: StoryCanvasPage) => StoryCanvasPage
): BookVisualBoard {
  return {
    ...prev,
    pages: prev.pages.map((p) => (p.id === pageId ? transform(p) : p))
  };
}

export function buildReplacePageContentOp(page: StoryCanvasPage): BoardPatchOp {
  return {
    op: "replacePageContent",
    pageId: page.id,
    name: page.name,
    edgeStyle: page.edgeStyle,
    frames: page.frames,
    placements: page.placements,
    edges: page.edges
  };
}

export function applyLiveNodeResize(
  nodes: StoryFlowNode[],
  nodeId: string,
  width: number,
  height: number,
  x: number,
  y: number
): StoryFlowNode[] {
  return nodes.map((node) =>
    node.id === nodeId
      ? { ...node, position: { x, y }, width, height, style: { ...node.style, width, height } }
      : node
  );
}

function hasExplicitNodeDimensionsChanged(existing: StoryFlowNode, next: StoryFlowNode): boolean {
  const existingWidth =
    existing.width ?? (typeof existing.style?.width === "number" ? existing.style.width : undefined);
  const existingHeight =
    existing.height ??
    (typeof existing.style?.height === "number" ? existing.style.height : undefined);
  const nextWidth =
    next.width ?? (typeof next.style?.width === "number" ? next.style.width : undefined);
  const nextHeight =
    next.height ?? (typeof next.style?.height === "number" ? next.style.height : undefined);
  return existingWidth !== nextWidth || existingHeight !== nextHeight;
}

export function mergeSyncedStoryFlowNodes(
  prev: StoryFlowNode[],
  graphNodes: StoryFlowNode[]
): StoryFlowNode[] {
  if (prev.length === 0 && graphNodes.length === 0) return prev;
  if (prev.length === 0) return graphNodes;
  const prevById = new Map(prev.map((n) => [n.id, n]));
  return graphNodes.map((next) => {
    const existing = prevById.get(next.id);
    if (!existing) return next;
    const dimsChanged = hasExplicitNodeDimensionsChanged(existing, next);
    return {
      ...next,
      selected: existing.selected,
      dragging: existing.dragging,
      ...(existing.measured && !dimsChanged ? { measured: existing.measured } : {}),
      ...(existing.dragging ? { position: existing.position } : {})
    };
  });
}

export function mergeSyncedStoryFlowEdges(prev: Edge[], graphEdges: Edge[]): Edge[] {
  if (prev.length === 0 && graphEdges.length === 0) return prev;
  return graphEdges;
}

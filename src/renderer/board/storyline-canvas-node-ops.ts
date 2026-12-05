import type {
  BoardPatchOp,
  BookVisualBoard,
  StoryCanvasPage
} from "../../shared/types";
import { useBoardStore } from "../stores/board-store";
import type { StoryFlowNode } from "./board-flow-builder";

export function normalizeBookRoot(pathStr: string | null | undefined): string {
  return String(pathStr ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
}

export function isSameLoadedBookRoot(bookRoot: string): boolean {
  const state = useBoardStore.getState();
  const target = normalizeBookRoot(bookRoot);
  return (
    normalizeBookRoot(state.bookRoot) === target &&
    normalizeBookRoot(state.loadedBookRoot) === target
  );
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

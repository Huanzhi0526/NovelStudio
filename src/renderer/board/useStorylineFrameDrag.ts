import { useCallback, useRef } from "react";
import type { OnNodeDrag } from "@xyflow/react";
import type {
  BoardPatchOp,
  StoryCanvasCardPlacement,
  StoryCanvasFrame,
  StoryCanvasPage
} from "../../shared/types";
import { useBoardStore } from "../stores/board-store";
import type { StoryFlowNode } from "./board-flow-builder";
import { findPlacementsInsideFrame } from "./board-utils";

interface FrameDragSnapshot {
  frameId: string;
  startFramePos: { x: number; y: number };
  enclosedPlacements: Array<{ id: string; startPos: { x: number; y: number } }>;
  enclosedFrames: Array<{ id: string; startPos: { x: number; y: number } }>;
}

export interface UseStorylineFrameDragParams {
  page: StoryCanvasPage;
  setNodes: React.Dispatch<React.SetStateAction<StoryFlowNode[]>>;
  updatePageContent: (updater: (p: StoryCanvasPage) => StoryCanvasPage) => void;
}

function findFramesInsideFrame(
  frames: readonly StoryCanvasFrame[],
  container: StoryCanvasFrame,
  excludedIds: ReadonlySet<string>
): StoryCanvasFrame[] {
  const minX = container.position.x;
  const minY = container.position.y;
  const maxX = minX + container.size.width;
  const maxY = minY + container.size.height;
  return frames.filter((f) => {
    if (f.id === container.id || excludedIds.has(f.id)) return false;
    const cx = f.position.x + f.size.width / 2;
    const cy = f.position.y + f.size.height / 2;
    return cx >= minX && cx <= maxX && cy >= minY && cy <= maxY;
  });
}

/**
 * Coordinates free-resize frame and multi-selection drags with geometric containment:
 * cards and nested frames whose centers lie inside a dragged frame move synchronously
 * during drag, and all moved frames + placements persist atomically via narrow patch ops.
 */
export function useStorylineFrameDrag({
  page,
  setNodes
}: UseStorylineFrameDragParams) {
  const patchBoard = useBoardStore((s) => s.patchBoard);
  const frameDragsRef = useRef<Map<string, FrameDragSnapshot>>(new Map());

  const handleNodeDragStart: OnNodeDrag<StoryFlowNode> = useCallback(
    (_event, node, draggedNodes) => {
      const nextMap = new Map<string, FrameDragSnapshot>();
      const activeDragged = draggedNodes && draggedNodes.length > 0 ? draggedNodes : [node];
      const draggedIds = new Set(activeDragged.map((n) => n.id));
      const claimedEnclosedIds = new Set<string>(draggedIds);

      for (const item of activeDragged) {
        if (item.type !== "storyFrame") continue;
        const frame = page.frames.find((f) => f.id === item.id);
        if (!frame) continue;
        const activeFrameRect: StoryCanvasFrame = {
          ...frame,
          position: { x: item.position.x, y: item.position.y }
        };
        const enclosedPlacements = findPlacementsInsideFrame(page.placements, activeFrameRect)
          .filter((pl) => !claimedEnclosedIds.has(pl.id));
        for (const pl of enclosedPlacements) claimedEnclosedIds.add(pl.id);

        const enclosedFrames = findFramesInsideFrame(page.frames, activeFrameRect, claimedEnclosedIds);
        for (const nested of enclosedFrames) claimedEnclosedIds.add(nested.id);

        nextMap.set(frame.id, {
          frameId: frame.id,
          startFramePos: { x: item.position.x, y: item.position.y },
          enclosedPlacements: enclosedPlacements.map((pl) => ({
            id: pl.id,
            startPos: { ...pl.position }
          })),
          enclosedFrames: enclosedFrames.map((f) => ({
            id: f.id,
            startPos: { ...f.position }
          }))
        });
      }

      frameDragsRef.current = nextMap;
    },
    [page.frames, page.placements]
  );

  const handleNodeDrag: OnNodeDrag<StoryFlowNode> = useCallback(
    (_event, node, draggedNodes) => {
      const snaps = frameDragsRef.current;
      if (snaps.size === 0) return;
      const activeDragged = draggedNodes && draggedNodes.length > 0 ? draggedNodes : [node];
      const nextPosMap = new Map<string, { x: number; y: number }>();

      for (const item of activeDragged) {
        const snap = snaps.get(item.id);
        if (!snap) continue;
        const dx = item.position.x - snap.startFramePos.x;
        const dy = item.position.y - snap.startFramePos.y;
        for (const pl of snap.enclosedPlacements) {
          nextPosMap.set(pl.id, { x: pl.startPos.x + dx, y: pl.startPos.y + dy });
        }
        for (const nested of snap.enclosedFrames) {
          nextPosMap.set(nested.id, { x: nested.startPos.x + dx, y: nested.startPos.y + dy });
        }
      }

      if (nextPosMap.size === 0) return;
      setNodes((prev) =>
        prev.map((n) => {
          const nextPos = nextPosMap.get(n.id);
          return nextPos ? { ...n, position: nextPos } : n;
        })
      );
    },
    [setNodes]
  );

  const handleNodeDragStop: OnNodeDrag<StoryFlowNode> = useCallback(
    (_event, movedNode, movedNodes) => {
      const snaps = frameDragsRef.current;
      frameDragsRef.current = new Map();

      const allMoved = movedNodes.length > 0 ? movedNodes : [movedNode];
      const framePosMap = new Map<string, { x: number; y: number }>();
      const placementPosMap = new Map<string, { x: number; y: number }>();

      for (const item of allMoved) {
        const roundedPos = { x: Math.round(item.position.x), y: Math.round(item.position.y) };
        if (item.type === "storyFrame") {
          framePosMap.set(item.id, roundedPos);
          const snap = snaps.get(item.id);
          if (snap) {
            const dx = roundedPos.x - snap.startFramePos.x;
            const dy = roundedPos.y - snap.startFramePos.y;
            if (dx !== 0 || dy !== 0) {
              for (const pl of snap.enclosedPlacements) {
                placementPosMap.set(pl.id, {
                  x: Math.round(pl.startPos.x + dx),
                  y: Math.round(pl.startPos.y + dy)
                });
              }
              for (const nested of snap.enclosedFrames) {
                framePosMap.set(nested.id, {
                  x: Math.round(nested.startPos.x + dx),
                  y: Math.round(nested.startPos.y + dy)
                });
              }
            }
          }
        } else if (item.type === "stickyCard") {
          placementPosMap.set(item.id, roundedPos);
        }
      }

      const ops: BoardPatchOp[] = [];
      const updatedFramesById = new Map<string, StoryCanvasFrame>();
      const updatedPlacementsById = new Map<string, StoryCanvasCardPlacement>();

      for (const [frameId, nextPos] of framePosMap.entries()) {
        const existing = page.frames.find((f) => f.id === frameId);
        if (!existing) continue;
        if (nextPos.x === existing.position.x && nextPos.y === existing.position.y) continue;
        const updated: StoryCanvasFrame = { ...existing, position: nextPos };
        updatedFramesById.set(frameId, updated);
        ops.push({ op: "upsertFrame", pageId: page.id, frame: updated });
      }

      for (const [plId, nextPos] of placementPosMap.entries()) {
        const existing = page.placements.find((pl) => pl.id === plId);
        if (!existing) continue;
        if (nextPos.x === existing.position.x && nextPos.y === existing.position.y) continue;
        const updated: StoryCanvasCardPlacement = { ...existing, position: nextPos };
        updatedPlacementsById.set(plId, updated);
        ops.push({ op: "upsertPlacement", pageId: page.id, placement: updated });
      }

      if (ops.length === 0) return;

      void patchBoard(ops, (prev) => ({
        ...prev,
        pages: prev.pages.map((p) =>
          p.id !== page.id
            ? p
            : {
                ...p,
                frames: p.frames.map((f) => updatedFramesById.get(f.id) ?? f),
                placements: p.placements.map((pl) => updatedPlacementsById.get(pl.id) ?? pl)
              }
        )
      }));
    },
    [page.frames, page.id, page.placements, patchBoard]
  );

  return {
    handleNodeDragStart,
    handleNodeDrag,
    handleNodeDragStop
  };
}

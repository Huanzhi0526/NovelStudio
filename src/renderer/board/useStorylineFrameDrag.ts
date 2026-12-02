import { useCallback, useRef } from "react";
import type { OnNodeDrag } from "@xyflow/react";
import type {
  BookVisualBoard,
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
}

export interface UseStorylineFrameDragParams {
  page: StoryCanvasPage;
  setNodes: React.Dispatch<React.SetStateAction<StoryFlowNode[]>>;
  updatePageContent: (updater: (p: StoryCanvasPage) => StoryCanvasPage) => void;
}

/**
 * Coordinates free-resize frame drags with intuitive geometric containment:
 * cards whose centers lie inside the frame move synchronously during drag
 * and persist atomically with the frame in a single `writeBoard` call.
 */
export function useStorylineFrameDrag({
  page,
  setNodes,
  updatePageContent
}: UseStorylineFrameDragParams) {
  const patchBoard = useBoardStore((s) => s.patchBoard);
  const writeBoard = useBoardStore((s) => s.writeBoard);
  const frameDragRef = useRef<FrameDragSnapshot | null>(null);

  const handleNodeDragStart: OnNodeDrag<StoryFlowNode> = useCallback(
    (_event, node) => {
      frameDragRef.current = null;
      if (node.type !== "storyFrame") return;
      const frame = page.frames.find((f) => f.id === node.id);
      if (!frame) return;
      const activeFrameRect: StoryCanvasFrame = {
        ...frame,
        position: { x: node.position.x, y: node.position.y }
      };
      const enclosed = findPlacementsInsideFrame(page.placements, activeFrameRect);
      frameDragRef.current = {
        frameId: frame.id,
        startFramePos: { x: node.position.x, y: node.position.y },
        enclosedPlacements: enclosed.map((pl) => ({
          id: pl.id,
          startPos: { ...pl.position }
        }))
      };
    },
    [page.frames, page.placements]
  );

  const handleNodeDrag: OnNodeDrag<StoryFlowNode> = useCallback(
    (_event, node) => {
      const snap = frameDragRef.current;
      if (!snap || node.id !== snap.frameId || snap.enclosedPlacements.length === 0) return;
      const dx = node.position.x - snap.startFramePos.x;
      const dy = node.position.y - snap.startFramePos.y;
      const nextPosMap = new Map(
        snap.enclosedPlacements.map((item) => [
          item.id,
          { x: item.startPos.x + dx, y: item.startPos.y + dy }
        ])
      );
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
      const snap = frameDragRef.current;
      if (snap && movedNode.id === snap.frameId) {
        frameDragRef.current = null;
        const nextFrameX = Math.round(movedNode.position.x);
        const nextFrameY = Math.round(movedNode.position.y);
        const dx = nextFrameX - snap.startFramePos.x;
        const dy = nextFrameY - snap.startFramePos.y;
        if (dx === 0 && dy === 0) return;

        const latestBoard = useBoardStore.getState().board;
        if (!latestBoard) return;
        const enclosedPosMap = new Map(
          snap.enclosedPlacements.map((item) => [
            item.id,
            {
              x: Math.round(item.startPos.x + dx),
              y: Math.round(item.startPos.y + dy)
            }
          ])
        );
        const nextBoard: BookVisualBoard = {
          ...latestBoard,
          pages: latestBoard.pages.map((p) =>
            p.id !== page.id
              ? p
              : {
                  ...p,
                  frames: p.frames.map((f) =>
                    f.id === snap.frameId
                      ? { ...f, position: { x: nextFrameX, y: nextFrameY } }
                      : f
                  ),
                  placements: p.placements.map((pl) =>
                    enclosedPosMap.has(pl.id)
                      ? { ...pl, position: enclosedPosMap.get(pl.id)! }
                      : pl
                  )
                }
          )
        };
        void writeBoard(nextBoard);
        return;
      }

      const draggedNodes = (movedNodes.length > 0 ? movedNodes : [movedNode]).filter(
        (n) => n.type === "stickyCard"
      );
      if (draggedNodes.length === 0) return;

      if (draggedNodes.length === 1) {
        const single = draggedNodes[0];
        const existing = page.placements.find((pl) => pl.id === single.id);
        if (!existing) return;
        const nextPos = {
          x: Math.round(single.position.x),
          y: Math.round(single.position.y)
        };
        if (nextPos.x === existing.position.x && nextPos.y === existing.position.y) return;
        const updated: StoryCanvasCardPlacement = { ...existing, position: nextPos };
        void patchBoard([{ op: "upsertPlacement", pageId: page.id, placement: updated }], (prev) => ({
          ...prev,
          pages: prev.pages.map((p) =>
            p.id === page.id
              ? {
                  ...p,
                  placements: p.placements.map((pl) => (pl.id === updated.id ? updated : pl))
                }
              : p
          )
        }));
        return;
      }

      const posMap = new Map(
        draggedNodes.map((n) => [n.id, { x: Math.round(n.position.x), y: Math.round(n.position.y) }])
      );
      updatePageContent((p) => ({
        ...p,
        placements: p.placements.map((pl) =>
          posMap.has(pl.id) ? { ...pl, position: posMap.get(pl.id)! } : pl
        )
      }));
    },
    [page.id, page.placements, patchBoard, updatePageContent, writeBoard]
  );

  return {
    handleNodeDragStart,
    handleNodeDrag,
    handleNodeDragStop
  };
}

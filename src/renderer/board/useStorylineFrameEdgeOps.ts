import { useCallback, useMemo, useRef } from "react";
import { type Connection } from "@xyflow/react";
import type {
  BookCardColor,
  StoryBoardEdge,
  StoryCanvasFrame,
  StoryCanvasPage
} from "../../shared/types";
import type { useBoardStore } from "../stores/board-store";
import {
  computeBoundingFrameForPlacements,
  createUniqueBoardItemId,
  DEFAULT_FRAME_HEIGHT,
  DEFAULT_FRAME_WIDTH
} from "./board-utils";
import { mapBoardPage } from "./storyline-canvas-node-ops";

type PatchBoardFn = ReturnType<typeof useBoardStore.getState>["patchBoard"];

export interface UseStorylineFrameEdgeOpsParams {
  page: StoryCanvasPage;
  editingFrameId: string | null;
  editingEdgeId: string | null;
  selectedPlacementIds: string[];
  patchBoard: PatchBoardFn;
  setEditingPlacementId: (id: string | null) => void;
  setEditingFrameId: (id: string | null) => void;
  setEditingEdgeId: (id: string | null) => void;
}

export function useStorylineFrameEdgeOps({
  page,
  editingFrameId,
  editingEdgeId,
  selectedPlacementIds,
  patchBoard,
  setEditingPlacementId,
  setEditingFrameId,
  setEditingEdgeId
}: UseStorylineFrameEdgeOpsParams) {
  const selectedPlacementIdsRef = useRef(selectedPlacementIds);
  selectedPlacementIdsRef.current = selectedPlacementIds;
  const editingFrameIdRef = useRef(editingFrameId);
  editingFrameIdRef.current = editingFrameId;
  const editingEdgeIdRef = useRef(editingEdgeId);
  editingEdgeIdRef.current = editingEdgeId;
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
      void patchBoard([{ op: "upsertFrame", pageId: page.id, frame }], (prev) =>
        mapBoardPage(prev, page.id, (p) => ({ ...p, frames: [...p.frames, frame] }))
      );
      setEditingEdgeId(null);
      setEditingPlacementId(null);
      setEditingFrameId(frame.id);
    },
    [page.frames, page.id, patchBoard, setEditingEdgeId, setEditingFrameId, setEditingPlacementId]
  );

  const handleWrapSelectedInFrame = useCallback(() => {
    const selectedSet = new Set(selectedPlacementIdsRef.current);
    const targets = page.placements.filter((p) => selectedSet.has(p.id));
    if (targets.length === 0) return;
    const bounds = computeBoundingFrameForPlacements(targets);
    createFrameAt(bounds.position, { size: bounds.size });
  }, [createFrameAt, page.placements]);

  const handleUpdateFrame = useCallback(
    (frameId: string, patch: { title?: string; color?: BookCardColor }) => {
      const existing = page.frames.find((f) => f.id === frameId);
      if (!existing) return;
      const updated: StoryCanvasFrame = {
        ...existing,
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.color !== undefined ? { color: patch.color } : {})
      };
      void patchBoard([{ op: "upsertFrame", pageId: page.id, frame: updated }], (prev) =>
        mapBoardPage(prev, page.id, (p) => ({
          ...p,
          frames: p.frames.map((f) => (f.id === frameId ? updated : f))
        }))
      );
    },
    [page.frames, page.id, patchBoard]
  );

  const handleDeleteFrame = useCallback(
    (frameId: string) => {
      if (editingFrameIdRef.current === frameId) setEditingFrameId(null);
      void patchBoard([{ op: "deleteFrame", pageId: page.id, id: frameId }], (prev) =>
        mapBoardPage(prev, page.id, (p) => ({
          ...p,
          frames: p.frames.filter((f) => f.id !== frameId)
        }))
      );
    },
    [page.id, patchBoard, setEditingFrameId]
  );

  const handleResizeFrameEnd = useCallback(
    (frameId: string, width: number, height: number, x: number, y: number) => {
      const existing = page.frames.find((f) => f.id === frameId);
      if (!existing) return;
      const updated: StoryCanvasFrame = { ...existing, position: { x, y }, size: { width, height } };
      void patchBoard([{ op: "upsertFrame", pageId: page.id, frame: updated }], (prev) =>
        mapBoardPage(prev, page.id, (p) => ({
          ...p,
          frames: p.frames.map((f) => (f.id === frameId ? updated : f))
        }))
      );
    },
    [page.frames, page.id, patchBoard]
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
      void patchBoard([{ op: "upsertEdge", pageId: page.id, edge: newEdge }], (prev) =>
        mapBoardPage(prev, page.id, (p) => ({ ...p, edges: [...p.edges, newEdge] }))
      );
    },
    [page.edges, page.id, page.placements, patchBoard]
  );

  const handleUpdateEdge = useCallback(
    (nextEdge: StoryBoardEdge) => {
      void patchBoard([{ op: "upsertEdge", pageId: page.id, edge: nextEdge }], (prev) =>
        mapBoardPage(prev, page.id, (p) => ({
          ...p,
          edges: p.edges.map((e) => (e.id === nextEdge.id ? nextEdge : e))
        }))
      );
    },
    [page.id, patchBoard]
  );

  const handleDeleteEdge = useCallback(
    (edgeId: string) => {
      if (editingEdgeIdRef.current === edgeId) setEditingEdgeId(null);
      void patchBoard([{ op: "deleteEdge", pageId: page.id, id: edgeId }], (prev) =>
        mapBoardPage(prev, page.id, (p) => ({
          ...p,
          edges: p.edges.filter((e) => e.id !== edgeId)
        }))
      );
    },
    [page.id, patchBoard, setEditingEdgeId]
  );

  return useMemo(
    () => ({
      createFrameAt,
      handleWrapSelectedInFrame,
      handleUpdateFrame,
      handleDeleteFrame,
      handleResizeFrameEnd,
      handleConnect,
      handleUpdateEdge,
      handleDeleteEdge
    }),
    [
      createFrameAt,
      handleWrapSelectedInFrame,
      handleUpdateFrame,
      handleDeleteFrame,
      handleResizeFrameEnd,
      handleConnect,
      handleUpdateEdge,
      handleDeleteEdge
    ]
  );
}

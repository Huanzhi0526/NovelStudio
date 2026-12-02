import type {
  BookCard,
  BookCardUpsertInput,
  OutlinePresetData,
  OutlinePresetDirItem,
  OutlinePresetFileItem,
  OutlinePresetTreeItem,
  StoryBoardEdge,
  StoryCanvasCardPlacement,
  StoryCanvasFrame,
  StoryCanvasPage
} from "../../shared/types";
import {
  computeBoundingFrameForPlacements,
  createUniqueBoardItemId,
  getPlacementSize,
  STICKY_CARD_HEIGHT,
  STICKY_CARD_WIDTH
} from "./board-utils";

const OUTLINE_GAP_X = 48;
const OUTLINE_STEP_X = STICKY_CARD_WIDTH + OUTLINE_GAP_X;

function collectFilesFlat(items: readonly OutlinePresetTreeItem[]): OutlinePresetFileItem[] {
  const out: OutlinePresetFileItem[] = [];
  for (const item of items) {
    if (item.kind === "file") {
      out.push(item);
    } else {
      out.push(...collectFilesFlat(item.children));
    }
  }
  return out;
}

export interface ImportOutlineIntoPageParams {
  presetData: OutlinePresetData;
  page: StoryCanvasPage;
  existingCards: readonly BookCard[];
  upsertCard: (input: BookCardUpsertInput) => Promise<BookCard | null>;
  isStillValid: () => boolean;
}

export interface ImportOutlineIntoPageResult {
  frames: StoryCanvasFrame[];
  placements: StoryCanvasCardPlacement[];
  edges: StoryBoardEdge[];
  importedCount: number;
}

/**
 * One-shot outline import: creates/reuses `doc-whole` BookCards for `大纲/` files,
 * wraps sub-folders in free-resize `StoryCanvasFrame`s, and connects placements sequentially.
 */
export async function buildImportedOutlinePageContent({
  presetData,
  page,
  existingCards,
  upsertCard,
  isStillValid
}: ImportOutlineIntoPageParams): Promise<ImportOutlineIntoPageResult | null> {
  let startY = 80;
  for (const pl of page.placements) {
    const size = getPlacementSize(pl);
    startY = Math.max(startY, pl.position.y + size.height + 64);
  }
  for (const fr of page.frames) {
    startY = Math.max(startY, fr.position.y + fr.size.height + 64);
  }

  const existingDocCardByRel = new Map<string, BookCard>();
  for (const card of existingCards) {
    if (card.origin.kind === "doc-whole" && !existingDocCardByRel.has(card.origin.relPath)) {
      existingDocCardByRel.set(card.origin.relPath, card);
    }
  }

  const newFrames: StoryCanvasFrame[] = [];
  const newPlacements: StoryCanvasCardPlacement[] = [];
  const newEdges: StoryBoardEdge[] = [];
  const usedPlacementIds = new Set(page.placements.map((pl) => pl.id));
  const usedFrameIds = new Set(page.frames.map((fr) => fr.id));
  const usedEdgeIds = new Set(page.edges.map((ed) => ed.id));

  const ensureCardForItem = async (item: OutlinePresetFileItem): Promise<string | null> => {
    const existing = existingDocCardByRel.get(item.bookRelPath);
    if (existing) return existing.id;
    const synopsis =
      item.synopsis.trim() || presetData.summariesByRelPath[item.bookRelPath]?.trim() || "";
    const created = await upsertCard({
      title: item.title,
      content: synopsis,
      color: "blue",
      origin: { kind: "doc-whole", relPath: item.bookRelPath }
    });
    if (!created) return null;
    existingDocCardByRel.set(item.bookRelPath, created);
    return created.id;
  };

  let cursorX = 80;
  const chainPlacements: StoryCanvasCardPlacement[] = [];

  const appendDirGroup = async (dir: OutlinePresetDirItem, rowY: number) => {
    const files = collectFilesFlat(dir.children);
    if (files.length === 0) return;
    const dirStartX = cursorX;
    const dirPlacements: StoryCanvasCardPlacement[] = [];

    for (const file of files) {
      const cardId = await ensureCardForItem(file);
      if (!isStillValid()) return;
      if (!cardId) continue;
      const plId = createUniqueBoardItemId("pl", usedPlacementIds);
      usedPlacementIds.add(plId);
      const pl: StoryCanvasCardPlacement = {
        id: plId,
        cardId,
        position: { x: cursorX, y: rowY },
        size: { width: STICKY_CARD_WIDTH, height: STICKY_CARD_HEIGHT }
      };
      newPlacements.push(pl);
      dirPlacements.push(pl);
      chainPlacements.push(pl);
      cursorX += OUTLINE_STEP_X;
    }

    if (dirPlacements.length > 0) {
      const frameBounds = computeBoundingFrameForPlacements(dirPlacements, {
        x: 24,
        top: 44,
        bottom: 22
      });
      const frameId = createUniqueBoardItemId("frame", usedFrameIds);
      usedFrameIds.add(frameId);
      newFrames.push({
        id: frameId,
        title: dir.name,
        color: "blue",
        position: { x: dirStartX - 24, y: frameBounds.position.y },
        size: frameBounds.size
      });
      cursorX += 32;
    }
  };

  for (const item of presetData.tree) {
    if (!isStillValid()) return null;
    if (item.kind === "file") {
      const cardId = await ensureCardForItem(item);
      if (!isStillValid()) return null;
      if (!cardId) continue;
      const plId = createUniqueBoardItemId("pl", usedPlacementIds);
      usedPlacementIds.add(plId);
      const pl: StoryCanvasCardPlacement = {
        id: plId,
        cardId,
        position: { x: cursorX, y: startY },
        size: { width: STICKY_CARD_WIDTH, height: STICKY_CARD_HEIGHT }
      };
      newPlacements.push(pl);
      chainPlacements.push(pl);
      cursorX += OUTLINE_STEP_X;
    } else {
      await appendDirGroup(item, startY);
    }
  }

  if (!isStillValid() || newPlacements.length === 0) return null;

  for (let i = 1; i < chainPlacements.length; i++) {
    const edgeId = createUniqueBoardItemId("edge", usedEdgeIds);
    usedEdgeIds.add(edgeId);
    newEdges.push({
      id: edgeId,
      source: chainPlacements[i - 1].id,
      target: chainPlacements[i].id
    });
  }

  return {
    frames: [...page.frames, ...newFrames],
    placements: [...page.placements, ...newPlacements],
    edges: [...page.edges, ...newEdges],
    importedCount: newPlacements.length
  };
}

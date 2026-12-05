import {
  normalizeCardColor,
  type BoardPatchOp,
  type BookVisualBoard,
  type StoryCanvasCardPlacement,
  type StoryCanvasPage
} from "../../shared/types";
import { validateBoard } from "./board-schema";
import { BookConfigValidationError } from "./book-config-validators";

function upsertById<T extends { id: string }>(list: T[], item: T): void {
  const idx = list.findIndex((entry) => entry.id === item.id);
  if (idx >= 0) {
    list[idx] = item;
  } else {
    list.push(item);
  }
}

function resolveTargetPage(board: BookVisualBoard, pageId?: string): StoryCanvasPage {
  const targetId = pageId ?? board.activePageId;
  const found = board.pages.find((p) => p.id === targetId);
  if (found) return found;
  if (!pageId && board.pages.length > 0) return board.pages[0];
  throw new BookConfigValidationError("PAGE_NOT_FOUND", `Canvas page not found: ${targetId}`);
}

function removePlacementFromPage(page: StoryCanvasPage, placementId: string): void {
  page.placements = page.placements.filter((p) => p.id !== placementId);
  page.edges = page.edges.filter((e) => e.source !== placementId && e.target !== placementId);
}

function rebuildCurvePageOrderEdges(page: StoryCanvasPage): void {
  const ordered = [...page.placements].sort((a, b) => a.position.x - b.position.x);
  page.edges = [];
  for (let i = 1; i < ordered.length; i++) {
    page.edges.push({
      id: `edge-${page.id}-${i}`,
      source: ordered[i - 1].id,
      target: ordered[i].id
    });
  }
}

export function applyBoardPatch(
  board: BookVisualBoard,
  ops: ReadonlyArray<BoardPatchOp>
): BookVisualBoard {
  if (!Array.isArray(ops) || ops.length === 0) {
    throw new BookConfigValidationError("INVALID_BOARD_PATCH", "patchBoard requires a non-empty array of operations");
  }
  const next: BookVisualBoard = structuredClone(board);

  for (const op of ops) {
    if (!op || typeof op !== "object") {
      throw new BookConfigValidationError("INVALID_BOARD_PATCH", "Invalid patch operation");
    }
    switch (op.op) {
      case "upsertPage":
        upsertById(next.pages, op.page);
        break;
      case "deletePage":
        if (next.pages.length <= 1) {
          throw new BookConfigValidationError("INVALID_BOARD_PATCH", "Cannot delete the last remaining canvas page");
        }
        next.pages = next.pages.filter((p) => p.id !== op.id);
        if (next.activePageId === op.id) {
          next.activePageId = next.pages[0].id;
        }
        break;
      case "setActivePage":
        resolveTargetPage(next, op.id);
        next.activePageId = op.id;
        break;
      case "upsertPlacement": {
        const page = resolveTargetPage(next, op.pageId);
        upsertById(page.placements, op.placement);
        break;
      }
      case "deletePlacement": {
        const page = resolveTargetPage(next, op.pageId);
        removePlacementFromPage(page, op.id);
        break;
      }
      case "upsertFrame": {
        const page = resolveTargetPage(next, op.pageId);
        upsertById(page.frames, op.frame);
        break;
      }
      case "deleteFrame": {
        const page = resolveTargetPage(next, op.pageId);
        page.frames = page.frames.filter((f) => f.id !== op.id);
        break;
      }
      case "upsertEdge": {
        const page = resolveTargetPage(next, op.pageId);
        upsertById(page.edges, op.edge);
        break;
      }
      case "deleteEdge": {
        const page = resolveTargetPage(next, op.pageId);
        page.edges = page.edges.filter((e) => e.id !== op.id);
        break;
      }
      case "replacePageContent": {
        const page = resolveTargetPage(next, op.pageId);
        page.frames = op.frames;
        page.placements = op.placements;
        page.edges = op.edges;
        if (op.name !== undefined) page.name = op.name;
        if (op.edgeStyle !== undefined) page.edgeStyle = op.edgeStyle;
        break;
      }
      /* Legacy v2 / v1 compatibility mappings */
      case "upsertNode": {
        const page = resolveTargetPage(next, op.pageId);
        if (op.node.kind === "group") {
          upsertById(page.frames, {
            id: op.node.id,
            title: op.node.title,
            ...(op.node.color ? { color: normalizeCardColor(op.node.color) } : {}),
            position: op.node.position,
            size: op.node.expandedSize ?? { width: 420, height: 260 }
          });
        } else {
          upsertById(page.placements, {
            id: op.node.id,
            cardId: op.node.id,
            position: op.node.position,
            ...(op.node.expandedSize ? { size: op.node.expandedSize } : {})
          });
        }
        break;
      }
      case "deleteNode": {
        const page = resolveTargetPage(next, op.pageId);
        page.frames = page.frames.filter((f) => f.id !== op.id);
        removePlacementFromPage(page, op.id);
        break;
      }
      case "upsertScratchCard":
      case "deleteScratchCard":
      case "upsertLane":
      case "deleteLane":
      case "setCurveRange":
      case "setOutlineMode":
      case "upsertOutlineNode":
      case "deleteOutlineNode":
        break;
      case "upsertCard": {
        const page = resolveTargetPage(next);
        upsertById(page.placements, {
          id: op.card.id,
          cardId: op.card.id,
          position: op.card.position
        });
        break;
      }
      case "deleteCard": {
        for (const page of next.pages) {
          removePlacementFromPage(page, op.id);
        }
        break;
      }
      case "upsertSeries": {
        const pageId = `page-curve-${op.series.id}`;
        const sorted = [...op.series.points].sort((a, b) => a.order - b.order);
        const placements: StoryCanvasCardPlacement[] = sorted.map((pt, idx) => ({
          id: `curve-${pt.id}`,
          cardId: `curve-${pt.id}`,
          position: { x: 80 + idx * 270, y: Math.round(420 - pt.value * 30) }
        }));
        const page: StoryCanvasPage = {
          id: pageId,
          name: op.series.name || "节奏曲线",
          edgeStyle: "polyline",
          frames: [],
          placements,
          edges: []
        };
        rebuildCurvePageOrderEdges(page);
        upsertById(next.pages, page);
        break;
      }
      case "deleteSeries": {
        const pageId = `page-curve-${op.id}`;
        if (next.pages.length > 1) {
          next.pages = next.pages.filter((p) => p.id !== pageId);
          if (next.activePageId === pageId) {
            next.activePageId = next.pages[0].id;
          }
        }
        break;
      }
      case "upsertPoint": {
        const pageId = `page-curve-${op.seriesId}`;
        let page = next.pages.find((p) => p.id === pageId);
        if (!page) {
          page = {
            id: pageId,
            name: op.seriesId,
            edgeStyle: "polyline",
            frames: [],
            placements: [],
            edges: []
          };
          next.pages.push(page);
        }
        upsertById(page.placements, {
          id: `curve-${op.point.id}`,
          cardId: `curve-${op.point.id}`,
          position: {
            x: 80 + Math.max(0, op.point.order) * 270,
            y: Math.round(420 - op.point.value * 30)
          }
        });
        rebuildCurvePageOrderEdges(page);
        break;
      }
      case "deletePoint": {
        const pageId = `page-curve-${op.seriesId}`;
        const page = next.pages.find((p) => p.id === pageId);
        if (page) {
          removePlacementFromPage(page, `curve-${op.pointId}`);
          rebuildCurvePageOrderEdges(page);
        }
        break;
      }
      default:
        throw new BookConfigValidationError("INVALID_BOARD_PATCH", "Unknown board patch operation");
    }
  }

  next.updatedAt = new Date().toISOString();
  return validateBoard(next);
}

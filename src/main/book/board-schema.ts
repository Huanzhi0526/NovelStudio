import {
  isBookCardColor,
  type BookVisualBoard,
  type StoryBoardEdge,
  type StoryCanvasCardPlacement,
  type StoryCanvasFrame,
  type StoryCanvasPage
} from "../../shared/types";
import {
  DEFAULT_MAIN_PAGE_ID,
  DEFAULT_MAIN_PAGE_NAME,
  migrateBoardV1ToV2,
  migrateBoardV2ToV3
} from "./board-v1-v2-migration";
import { validateBoardV1, validateBoardV2, validateStoryEdge } from "./board-legacy-schema";
import {
  assertFiniteNumber,
  assertNonEmptyString,
  BookConfigValidationError,
  isPlainRecord
} from "./book-config-validators";

function validateSizeObject(
  raw: unknown,
  field: string
): { width: number; height: number } {
  if (!isPlainRecord(raw)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `${field} must be an object`);
  }
  const width = assertFiniteNumber(raw.width, `${field}.width`);
  const height = assertFiniteNumber(raw.height, `${field}.height`);
  if (width <= 0 || height <= 0) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `${field} dimensions must be > 0`);
  }
  return { width, height };
}

function validatePlacementV3(
  raw: unknown,
  pageIdx: number,
  idx: number
): StoryCanvasCardPlacement {
  if (!isPlainRecord(raw)) {
    throw new BookConfigValidationError(
      "INVALID_BOARD_SCHEMA",
      `pages[${pageIdx}].placements[${idx}] must be an object`
    );
  }
  if (!isPlainRecord(raw.position)) {
    throw new BookConfigValidationError(
      "INVALID_BOARD_SCHEMA",
      `pages[${pageIdx}].placements[${idx}].position must be an object`
    );
  }
  const size =
    raw.size !== undefined
      ? validateSizeObject(raw.size, `pages[${pageIdx}].placements[${idx}].size`)
      : undefined;

  return {
    id: assertNonEmptyString(raw.id, `pages[${pageIdx}].placements[${idx}].id`),
    cardId: assertNonEmptyString(raw.cardId, `pages[${pageIdx}].placements[${idx}].cardId`),
    position: {
      x: assertFiniteNumber(raw.position.x, `pages[${pageIdx}].placements[${idx}].position.x`),
      y: assertFiniteNumber(raw.position.y, `pages[${pageIdx}].placements[${idx}].position.y`)
    },
    ...(size ? { size } : {})
  };
}

function validateFrameV3(
  raw: unknown,
  pageIdx: number,
  idx: number
): StoryCanvasFrame {
  if (!isPlainRecord(raw)) {
    throw new BookConfigValidationError(
      "INVALID_BOARD_SCHEMA",
      `pages[${pageIdx}].frames[${idx}] must be an object`
    );
  }
  if (!isPlainRecord(raw.position)) {
    throw new BookConfigValidationError(
      "INVALID_BOARD_SCHEMA",
      `pages[${pageIdx}].frames[${idx}].position must be an object`
    );
  }
  let color: StoryCanvasFrame["color"] | undefined;
  if (raw.color !== undefined) {
    if (!isBookCardColor(raw.color)) {
      throw new BookConfigValidationError(
        "INVALID_BOARD_SCHEMA",
        `pages[${pageIdx}].frames[${idx}].color must be a valid BookCardColor`
      );
    }
    color = raw.color;
  }

  return {
    id: assertNonEmptyString(raw.id, `pages[${pageIdx}].frames[${idx}].id`),
    title: assertNonEmptyString(raw.title, `pages[${pageIdx}].frames[${idx}].title`),
    ...(color ? { color } : {}),
    position: {
      x: assertFiniteNumber(raw.position.x, `pages[${pageIdx}].frames[${idx}].position.x`),
      y: assertFiniteNumber(raw.position.y, `pages[${pageIdx}].frames[${idx}].position.y`)
    },
    size: validateSizeObject(raw.size, `pages[${pageIdx}].frames[${idx}].size`)
  };
}

function validateCanvasPageV3(raw: unknown, idx: number): StoryCanvasPage {
  if (!isPlainRecord(raw)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `pages[${idx}] must be an object`);
  }
  if (raw.edgeStyle !== "polyline" && raw.edgeStyle !== "smooth") {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `pages[${idx}].edgeStyle must be 'polyline' or 'smooth'`);
  }
  if (!Array.isArray(raw.frames) || !Array.isArray(raw.placements) || !Array.isArray(raw.edges)) {
    throw new BookConfigValidationError(
      "INVALID_BOARD_SCHEMA",
      `pages[${idx}].frames, placements, and edges must be arrays`
    );
  }

  const rawFrames = raw.frames.map((frame, fIdx) => validateFrameV3(frame, idx, fIdx));
  const seenFrameIds = new Set<string>();
  const frames: StoryCanvasFrame[] = [];
  for (const frame of rawFrames) {
    if (seenFrameIds.has(frame.id)) {
      throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `pages[${idx}] duplicate frame id: ${frame.id}`);
    }
    seenFrameIds.add(frame.id);
    frames.push(frame);
  }

  const rawPlacements = raw.placements.map((placement, pIdx) => validatePlacementV3(placement, idx, pIdx));
  const seenPlacementIds = new Set<string>();
  const placements: StoryCanvasCardPlacement[] = [];
  for (const placement of rawPlacements) {
    if (seenPlacementIds.has(placement.id)) {
      throw new BookConfigValidationError(
        "INVALID_BOARD_SCHEMA",
        `pages[${idx}] duplicate placement id: ${placement.id}`
      );
    }
    seenPlacementIds.add(placement.id);
    placements.push(placement);
  }

  const rawEdges = raw.edges.map((edge, eIdx) => validateStoryEdge(edge, idx, eIdx));
  const seenEdgeIds = new Set<string>();
  const edges: StoryBoardEdge[] = [];
  for (const edge of rawEdges) {
    if (!seenPlacementIds.has(edge.source) || !seenPlacementIds.has(edge.target)) {
      continue;
    }
    if (seenEdgeIds.has(edge.id)) {
      continue;
    }
    seenEdgeIds.add(edge.id);
    edges.push(edge);
  }

  return {
    id: assertNonEmptyString(raw.id, `pages[${idx}].id`),
    name: assertNonEmptyString(raw.name, `pages[${idx}].name`),
    edgeStyle: raw.edgeStyle,
    frames,
    placements,
    edges
  };
}

export function createEmptyBoard(nowIso = new Date().toISOString()): BookVisualBoard {
  return {
    version: 3,
    updatedAt: nowIso,
    activePageId: DEFAULT_MAIN_PAGE_ID,
    pages: [
      {
        id: DEFAULT_MAIN_PAGE_ID,
        name: DEFAULT_MAIN_PAGE_NAME,
        edgeStyle: "polyline",
        frames: [],
        placements: [],
        edges: []
      }
    ]
  };
}

export function validateBoardV3(input: unknown): BookVisualBoard {
  if (!isPlainRecord(input)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", "board.json root must be an object");
  }
  if (input.version !== 3) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", "board.json version must be 3");
  }

  const updatedAt = assertNonEmptyString(input.updatedAt, "updatedAt");
  if (!Array.isArray(input.pages) || input.pages.length === 0) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", "pages must be a non-empty array");
  }
  const pages = input.pages.map((page, idx) => validateCanvasPageV3(page, idx));
  const pageIds = new Set<string>();
  for (const page of pages) {
    if (pageIds.has(page.id)) {
      throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `Duplicate page id: ${page.id}`);
    }
    pageIds.add(page.id);
  }

  const activePageId = assertNonEmptyString(input.activePageId, "activePageId");
  if (!pageIds.has(activePageId)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `activePageId not found in pages: ${activePageId}`);
  }

  return {
    version: 3,
    updatedAt,
    activePageId,
    pages
  };
}

export function validateBoard(input: unknown): BookVisualBoard {
  if (!isPlainRecord(input)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", "board.json root must be an object");
  }
  if (input.version === 1) {
    const v1 = validateBoardV1(input);
    const v2 = migrateBoardV1ToV2(v1);
    return migrateBoardV2ToV3(v2).board;
  }
  if (input.version === 2) {
    const v2 = validateBoardV2(input);
    return migrateBoardV2ToV3(v2).board;
  }
  if (input.version !== 3) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", "board.json version must be 1, 2, or 3");
  }
  return validateBoardV3(input);
}

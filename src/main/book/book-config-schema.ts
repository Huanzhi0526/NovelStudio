import { isAbsolute } from "node:path";
import {
  isBookCardColor,
  isThemeMode,
  MAX_STORY_GROUP_DEPTH,
  normalizeCardColor,
  type BoardPatchOp,
  type BookOrderConfig,
  type BookPreferences,
  type BookVisualBoard,
  type BookVisualBoardV1,
  type BookVisualBoardV2,
  type CurvePoint,
  type CurveSeries,
  type OutlineTreeNode,
  type StoryBoardEdge,
  type StoryBoardNode,
  type StoryCanvasCardPlacement,
  type StoryCanvasFrame,
  type StoryCanvasPage,
  type StoryCanvasPageV2,
  type StoryScratchCard,
  type StorylineCard,
  type StorylineEdge,
  type StorylineLane,
  type ThemeMode
} from "../../shared/types";
import {
  DEFAULT_MAIN_PAGE_ID,
  DEFAULT_MAIN_PAGE_NAME,
  migrateBoardV1ToV2,
  migrateBoardV2ToV3
} from "./board-migration";

export class BookConfigValidationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "BookConfigValidationError";
    this.code = code;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `${field} must be a non-empty string`);
  }
  return value;
}

function assertOptionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.includes("\0")) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `${field} must be a valid string`);
  }
  return value;
}

function assertFiniteNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `${field} must be a finite number`);
  }
  return value;
}

/**
 * Validates and normalizes a book-relative Markdown path used in board/card/foreshadow links.
 */
export function validateLinkedRelPath(raw: unknown, field = "linkedRelPath"): string {
  if (typeof raw !== "string" || !raw.trim() || raw.includes("\0")) {
    throw new BookConfigValidationError("INVALID_LINKED_PATH", `${field} is invalid`);
  }
  if (isAbsolute(raw) || raw.startsWith("/") || raw.startsWith("\\") || /^[A-Za-z]:/.test(raw)) {
    throw new BookConfigValidationError("INVALID_LINKED_PATH", `${field} must be a relative path`);
  }
  const parts = raw.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0 || parts.includes(".") || parts.includes("..")) {
    throw new BookConfigValidationError("INVALID_LINKED_PATH", `${field} contains forbidden path traversal`);
  }
  if (parts.some((p) => p.startsWith("."))) {
    throw new BookConfigValidationError("INVALID_LINKED_PATH", `${field} cannot reference hidden directories`);
  }
  if (!parts[parts.length - 1].toLowerCase().endsWith(".md")) {
    throw new BookConfigValidationError("INVALID_LINKED_PATH", `${field} must reference a .md file`);
  }
  return parts.join("/");
}

function validateOptionalRelDir(raw: unknown, field: string): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || !raw.trim() || raw.includes("\0")) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `${field} must be a valid relative directory`);
  }
  if (isAbsolute(raw) || raw.startsWith("/") || raw.startsWith("\\") || /^[A-Za-z]:/.test(raw)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `${field} must be relative`);
  }
  const parts = raw.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0 || parts.includes(".") || parts.includes("..") || parts.some((p) => p.startsWith("."))) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `${field} contains forbidden directory segment`);
  }
  return parts.join("/");
}

/* ---------- Legacy v1 validation for safe v1 -> v2 -> v3 migration ---------- */

function validateV1Lane(raw: unknown, idx: number): StorylineLane {
  if (!isPlainRecord(raw)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `storylineBoard.lanes[${idx}] must be an object`);
  }
  return {
    id: assertNonEmptyString(raw.id, `lanes[${idx}].id`),
    name: assertNonEmptyString(raw.name, `lanes[${idx}].name`),
    color: assertNonEmptyString(raw.color, `lanes[${idx}].color`)
  };
}

function validateV1Card(raw: unknown, idx: number): StorylineCard {
  if (!isPlainRecord(raw)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `storylineBoard.cards[${idx}] must be an object`);
  }
  if (!isPlainRecord(raw.position)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `cards[${idx}].position must be an object`);
  }
  const width = raw.width === undefined ? undefined : assertFiniteNumber(raw.width, `cards[${idx}].width`);
  return {
    id: assertNonEmptyString(raw.id, `cards[${idx}].id`),
    title: assertNonEmptyString(raw.title, `cards[${idx}].title`),
    ...(raw.summary !== undefined ? { summary: assertOptionalString(raw.summary, `cards[${idx}].summary`) } : {}),
    ...(raw.laneId !== undefined ? { laneId: assertOptionalString(raw.laneId, `cards[${idx}].laneId`) } : {}),
    ...(raw.linkedRelPath !== undefined
      ? { linkedRelPath: validateLinkedRelPath(raw.linkedRelPath, `cards[${idx}].linkedRelPath`) }
      : {}),
    position: {
      x: assertFiniteNumber(raw.position.x, `cards[${idx}].position.x`),
      y: assertFiniteNumber(raw.position.y, `cards[${idx}].position.y`)
    },
    ...(width !== undefined ? { width } : {})
  };
}

function validateV1Edge(raw: unknown, idx: number): StorylineEdge {
  if (!isPlainRecord(raw)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `storylineBoard.edges[${idx}] must be an object`);
  }
  if (raw.dashed !== undefined && typeof raw.dashed !== "boolean") {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `edges[${idx}].dashed must be boolean`);
  }
  return {
    id: assertNonEmptyString(raw.id, `edges[${idx}].id`),
    source: assertNonEmptyString(raw.source, `edges[${idx}].source`),
    target: assertNonEmptyString(raw.target, `edges[${idx}].target`),
    ...(raw.label !== undefined ? { label: assertOptionalString(raw.label, `edges[${idx}].label`) } : {}),
    ...(raw.dashed !== undefined ? { dashed: raw.dashed } : {})
  };
}

function validateV1Point(raw: unknown, sIdx: number, pIdx: number): CurvePoint {
  if (!isPlainRecord(raw)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `curveChart.series[${sIdx}].points[${pIdx}] must be an object`);
  }
  return {
    id: assertNonEmptyString(raw.id, `series[${sIdx}].points[${pIdx}].id`),
    order: assertFiniteNumber(raw.order, `series[${sIdx}].points[${pIdx}].order`),
    label: assertNonEmptyString(raw.label, `series[${sIdx}].points[${pIdx}].label`),
    value: assertFiniteNumber(raw.value, `series[${sIdx}].points[${pIdx}].value`),
    ...(raw.note !== undefined ? { note: assertOptionalString(raw.note, `series[${sIdx}].points[${pIdx}].note`) } : {}),
    ...(raw.linkedRelPath !== undefined
      ? { linkedRelPath: validateLinkedRelPath(raw.linkedRelPath, `series[${sIdx}].points[${pIdx}].linkedRelPath`) }
      : {})
  };
}

function validateV1Series(raw: unknown, idx: number): CurveSeries {
  if (!isPlainRecord(raw)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `curveChart.series[${idx}] must be an object`);
  }
  if (typeof raw.visible !== "boolean") {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `series[${idx}].visible must be boolean`);
  }
  if (!Array.isArray(raw.points)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `series[${idx}].points must be an array`);
  }
  return {
    id: assertNonEmptyString(raw.id, `series[${idx}].id`),
    name: assertNonEmptyString(raw.name, `series[${idx}].name`),
    color: assertNonEmptyString(raw.color, `series[${idx}].color`),
    visible: raw.visible,
    points: raw.points.map((pt, pIdx) => validateV1Point(pt, idx, pIdx))
  };
}

function validateV1OutlineNode(raw: unknown, idx: number): OutlineTreeNode {
  if (!isPlainRecord(raw)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `outlineTree.nodes[${idx}] must be an object`);
  }
  const parentId = raw.parentId === null ? null : assertNonEmptyString(raw.parentId, `nodes[${idx}].parentId`);
  return {
    id: assertNonEmptyString(raw.id, `nodes[${idx}].id`),
    parentId,
    title: assertNonEmptyString(raw.title, `nodes[${idx}].title`),
    ...(raw.synopsis !== undefined ? { synopsis: assertOptionalString(raw.synopsis, `nodes[${idx}].synopsis`) } : {}),
    ...(raw.linkedRelPath !== undefined
      ? { linkedRelPath: validateLinkedRelPath(raw.linkedRelPath, `nodes[${idx}].linkedRelPath`) }
      : {}),
    order: assertFiniteNumber(raw.order, `nodes[${idx}].order`)
  };
}

export function validateBoardV1(input: Record<string, unknown>): BookVisualBoardV1 {
  const updatedAt = assertNonEmptyString(input.updatedAt, "updatedAt");
  if (!isPlainRecord(input.storylineBoard)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", "storylineBoard must be an object");
  }
  const sb = input.storylineBoard;
  if (!Array.isArray(sb.lanes) || !Array.isArray(sb.cards) || !Array.isArray(sb.edges)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", "storylineBoard lanes, cards, edges must be arrays");
  }
  if (!isPlainRecord(input.curveChart)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", "curveChart must be an object");
  }
  const cc = input.curveChart;
  const yMin = assertFiniteNumber(cc.yMin, "curveChart.yMin");
  const yMax = assertFiniteNumber(cc.yMax, "curveChart.yMax");
  if (yMin >= yMax) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", "curveChart.yMin must be less than curveChart.yMax");
  }
  if (!Array.isArray(cc.series)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", "curveChart.series must be an array");
  }
  if (!isPlainRecord(input.outlineTree)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", "outlineTree must be an object");
  }
  const ot = input.outlineTree;
  if (ot.mode !== "auto_from_files" && ot.mode !== "custom") {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", "outlineTree.mode must be 'auto_from_files' or 'custom'");
  }
  if (!Array.isArray(ot.nodes)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", "outlineTree.nodes must be an array");
  }

  return {
    version: 1,
    updatedAt,
    storylineBoard: {
      lanes: sb.lanes.map((lane, i) => validateV1Lane(lane, i)),
      cards: sb.cards.map((card, i) => validateV1Card(card, i)),
      edges: sb.edges.map((edge, i) => validateV1Edge(edge, i))
    },
    curveChart: {
      yMin,
      yMax,
      series: cc.series.map((series, i) => validateV1Series(series, i))
    },
    outlineTree: {
      mode: ot.mode,
      nodes: ot.nodes.map((node, i) => validateV1OutlineNode(node, i))
    }
  };
}

/* ---------- Legacy v2 validation for safe v2 -> v3 migration ---------- */

function validateStoryNodeV2(raw: unknown, pageIdx: number, nodeIdx: number): StoryBoardNode {
  if (!isPlainRecord(raw)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `pages[${pageIdx}].nodes[${nodeIdx}] must be an object`);
  }
  if (raw.kind !== "card" && raw.kind !== "group") {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `nodes[${nodeIdx}].kind must be 'card' or 'group'`);
  }
  if (!isPlainRecord(raw.position)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `nodes[${nodeIdx}].position must be an object`);
  }

  let expandedSize: { width: number; height: number } | undefined;
  if (raw.expandedSize !== undefined) {
    if (!isPlainRecord(raw.expandedSize)) {
      throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `nodes[${nodeIdx}].expandedSize must be an object`);
    }
    const width = assertFiniteNumber(raw.expandedSize.width, `nodes[${nodeIdx}].expandedSize.width`);
    const height = assertFiniteNumber(raw.expandedSize.height, `nodes[${nodeIdx}].expandedSize.height`);
    if (width <= 0 || height <= 0) {
      throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `nodes[${nodeIdx}].expandedSize dimensions must be > 0`);
    }
    expandedSize = { width, height };
  }

  for (const flag of ["collapsed", "autoGeneratedByPreset", "userModified"] as const) {
    if (raw[flag] !== undefined && typeof raw[flag] !== "boolean") {
      throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `nodes[${nodeIdx}].${flag} must be boolean`);
    }
  }

  const parentId = raw.parentId !== undefined ? assertNonEmptyString(raw.parentId, `nodes[${nodeIdx}].parentId`) : undefined;

  return {
    id: assertNonEmptyString(raw.id, `nodes[${nodeIdx}].id`),
    kind: raw.kind,
    ...(parentId !== undefined ? { parentId } : {}),
    title: assertNonEmptyString(raw.title, `nodes[${nodeIdx}].title`),
    ...(raw.summary !== undefined ? { summary: assertOptionalString(raw.summary, `nodes[${nodeIdx}].summary`) } : {}),
    ...(raw.linkedRelPath !== undefined
      ? { linkedRelPath: validateLinkedRelPath(raw.linkedRelPath, `nodes[${nodeIdx}].linkedRelPath`) }
      : {}),
    ...(raw.color !== undefined ? { color: assertOptionalString(raw.color, `nodes[${nodeIdx}].color`) } : {}),
    position: {
      x: assertFiniteNumber(raw.position.x, `nodes[${nodeIdx}].position.x`),
      y: assertFiniteNumber(raw.position.y, `nodes[${nodeIdx}].position.y`)
    },
    ...(expandedSize ? { expandedSize } : {}),
    ...(raw.collapsed !== undefined ? { collapsed: raw.collapsed as boolean } : {}),
    ...(raw.autoGeneratedByPreset !== undefined ? { autoGeneratedByPreset: raw.autoGeneratedByPreset as boolean } : {}),
    ...(raw.userModified !== undefined ? { userModified: raw.userModified as boolean } : {})
  };
}

function validateStoryNodeHierarchy(nodes: ReadonlyArray<StoryBoardNode>, pageIdx: number): void {
  const byId = new Map<string, StoryBoardNode>();
  for (const node of nodes) {
    if (byId.has(node.id)) {
      throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `pages[${pageIdx}] duplicate node id: ${node.id}`);
    }
    byId.set(node.id, node);
  }

  for (const node of nodes) {
    if (!node.parentId) continue;
    let cursorId: string | undefined = node.parentId;
    const visited = new Set<string>([node.id]);
    let groupChainDepth = 0;

    while (cursorId) {
      if (visited.has(cursorId)) {
        throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `pages[${pageIdx}] cyclic parentId detected at ${cursorId}`);
      }
      visited.add(cursorId);
      const parent = byId.get(cursorId);
      if (!parent) {
        throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `pages[${pageIdx}] parentId not found: ${cursorId}`);
      }
      if (parent.kind !== "group") {
        throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `pages[${pageIdx}] parentId ${cursorId} must refer to a group node`);
      }
      groupChainDepth += 1;
      cursorId = parent.parentId;
    }

    const totalGroupDepth = node.kind === "group" ? groupChainDepth + 1 : groupChainDepth;
    if (totalGroupDepth > MAX_STORY_GROUP_DEPTH) {
      throw new BookConfigValidationError(
        "INVALID_BOARD_SCHEMA",
        `pages[${pageIdx}] nesting depth ${totalGroupDepth} exceeds maximum ${MAX_STORY_GROUP_DEPTH}`
      );
    }
  }
}

function validateStoryEdge(raw: unknown, pageIdx: number, edgeIdx: number): StoryBoardEdge {
  if (!isPlainRecord(raw)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `pages[${pageIdx}].edges[${edgeIdx}] must be an object`);
  }
  if (raw.dashed !== undefined && typeof raw.dashed !== "boolean") {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `pages[${pageIdx}].edges[${edgeIdx}].dashed must be boolean`);
  }
  return {
    id: assertNonEmptyString(raw.id, `pages[${pageIdx}].edges[${edgeIdx}].id`),
    source: assertNonEmptyString(raw.source, `pages[${pageIdx}].edges[${edgeIdx}].source`),
    target: assertNonEmptyString(raw.target, `pages[${pageIdx}].edges[${edgeIdx}].target`),
    ...(raw.label !== undefined ? { label: assertOptionalString(raw.label, `edges[${edgeIdx}].label`) } : {}),
    ...(raw.dashed !== undefined ? { dashed: raw.dashed } : {})
  };
}

function validateCanvasPageV2(raw: unknown, idx: number): StoryCanvasPageV2 {
  if (!isPlainRecord(raw)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `pages[${idx}] must be an object`);
  }
  if (raw.edgeStyle !== "polyline" && raw.edgeStyle !== "smooth") {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `pages[${idx}].edgeStyle must be 'polyline' or 'smooth'`);
  }
  if (typeof raw.showPacingGuides !== "boolean") {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `pages[${idx}].showPacingGuides must be boolean`);
  }
  if (typeof raw.presetEnabled !== "boolean") {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `pages[${idx}].presetEnabled must be boolean`);
  }
  if (!Array.isArray(raw.nodes) || !Array.isArray(raw.edges)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `pages[${idx}].nodes and edges must be arrays`);
  }

  const nodes = raw.nodes.map((node, nIdx) => validateStoryNodeV2(node, idx, nIdx));
  validateStoryNodeHierarchy(nodes, idx);
  const nodeIdSet = new Set(nodes.map((n) => n.id));
  const rawEdges = raw.edges.map((edge, eIdx) => validateStoryEdge(edge, idx, eIdx));
  const seenEdgeIds = new Set<string>();
  const edges: StoryBoardEdge[] = [];
  for (const edge of rawEdges) {
    if (!nodeIdSet.has(edge.source) || !nodeIdSet.has(edge.target)) {
      continue;
    }
    if (seenEdgeIds.has(edge.id)) {
      continue;
    }
    seenEdgeIds.add(edge.id);
    edges.push(edge);
  }
  const presetSourceDir = validateOptionalRelDir(raw.presetSourceDir, `pages[${idx}].presetSourceDir`);

  return {
    id: assertNonEmptyString(raw.id, `pages[${idx}].id`),
    name: assertNonEmptyString(raw.name, `pages[${idx}].name`),
    edgeStyle: raw.edgeStyle,
    showPacingGuides: raw.showPacingGuides,
    presetEnabled: raw.presetEnabled,
    ...(presetSourceDir ? { presetSourceDir } : {}),
    nodes,
    edges
  };
}

function validateScratchCardV2(raw: unknown, idx: number): StoryScratchCard {
  if (!isPlainRecord(raw)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `scratchpad[${idx}] must be an object`);
  }
  return {
    id: assertNonEmptyString(raw.id, `scratchpad[${idx}].id`),
    title: assertNonEmptyString(raw.title, `scratchpad[${idx}].title`),
    ...(raw.summary !== undefined ? { summary: assertOptionalString(raw.summary, `scratchpad[${idx}].summary`) } : {}),
    ...(raw.linkedRelPath !== undefined
      ? { linkedRelPath: validateLinkedRelPath(raw.linkedRelPath, `scratchpad[${idx}].linkedRelPath`) }
      : {}),
    ...(raw.color !== undefined ? { color: assertOptionalString(raw.color, `scratchpad[${idx}].color`) } : {})
  };
}

export function validateBoardV2(input: Record<string, unknown>): BookVisualBoardV2 {
  const updatedAt = assertNonEmptyString(input.updatedAt, "updatedAt");
  if (!Array.isArray(input.pages) || input.pages.length === 0) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", "pages must be a non-empty array");
  }
  const pages = input.pages.map((page, idx) => validateCanvasPageV2(page, idx));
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

  if (!Array.isArray(input.scratchpad)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", "scratchpad must be an array");
  }
  const rawScratchpad = input.scratchpad.map((card, idx) => validateScratchCardV2(card, idx));
  const seenScratchIds = new Set<string>();
  const scratchpad: StoryScratchCard[] = [];
  for (const card of rawScratchpad) {
    if (seenScratchIds.has(card.id)) continue;
    seenScratchIds.add(card.id);
    scratchpad.push(card);
  }

  return {
    version: 2,
    updatedAt,
    activePageId,
    pages,
    scratchpad
  };
}

/* ---------- v3 validation ---------- */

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

export function createEmptyOrder(nowIso = new Date().toISOString()): BookOrderConfig {
  return {
    version: 1,
    updatedAt: nowIso,
    orderByDir: {}
  };
}

export function validateOrderConfig(input: unknown): BookOrderConfig {
  if (!isPlainRecord(input)) {
    throw new BookConfigValidationError("INVALID_ORDER_SCHEMA", "order.json root must be an object");
  }
  if (input.version !== 1) {
    throw new BookConfigValidationError("INVALID_ORDER_SCHEMA", "order.json version must be 1");
  }
  const updatedAt = assertNonEmptyString(input.updatedAt, "updatedAt");
  if (!isPlainRecord(input.orderByDir)) {
    throw new BookConfigValidationError("INVALID_ORDER_SCHEMA", "orderByDir must be an object");
  }

  const normalizedMap: Record<string, string[]> = {};
  for (const [rawDir, rawItems] of Object.entries(input.orderByDir)) {
    if (rawDir.includes("\0") || isAbsolute(rawDir)) {
      throw new BookConfigValidationError("INVALID_ORDER_SCHEMA", `Invalid directory key: ${rawDir}`);
    }
    const parts = rawDir === "." || rawDir === "" ? [] : rawDir.split(/[\\/]+/).filter(Boolean);
    if (parts.includes("..") || parts.some((p) => p.startsWith("."))) {
      throw new BookConfigValidationError("INVALID_ORDER_SCHEMA", `Forbidden directory key: ${rawDir}`);
    }
    if (!Array.isArray(rawItems)) {
      throw new BookConfigValidationError("INVALID_ORDER_SCHEMA", `orderByDir["${rawDir}"] must be an array`);
    }
    const items: string[] = [];
    for (const entry of rawItems) {
      if (
        typeof entry !== "string" ||
        !entry.trim() ||
        entry.includes("\0") ||
        entry.includes("/") ||
        entry.includes("\\") ||
        entry === ".." ||
        entry === "." ||
        entry.startsWith(".")
      ) {
        throw new BookConfigValidationError("INVALID_ORDER_SCHEMA", `Invalid order entry: ${String(entry)}`);
      }
      items.push(entry);
    }
    normalizedMap[parts.length === 0 ? "." : parts.join("/")] = items;
  }

  return {
    version: 1,
    updatedAt,
    orderByDir: normalizedMap
  };
}

export function createDefaultBookPrefs(): BookPreferences {
  return {
    version: 1,
    dailyWordGoal: 4000,
    firstLineIndent: true,
    entityHighlightEnabled: true,
    typewriterMode: false
  };
}

export function validateBookPrefs(input: unknown): BookPreferences {
  if (!isPlainRecord(input)) {
    throw new BookConfigValidationError("INVALID_BOOK_PREFS_SCHEMA", "book.json root must be an object");
  }
  if (input.version !== 1) {
    throw new BookConfigValidationError("INVALID_BOOK_PREFS_SCHEMA", "book.json version must be 1");
  }
  const dailyWordGoal = assertFiniteNumber(input.dailyWordGoal, "dailyWordGoal");
  if (dailyWordGoal < 0) {
    throw new BookConfigValidationError("INVALID_BOOK_PREFS_SCHEMA", "dailyWordGoal must be >= 0");
  }
  if (
    typeof input.firstLineIndent !== "boolean" ||
    typeof input.entityHighlightEnabled !== "boolean" ||
    typeof input.typewriterMode !== "boolean"
  ) {
    throw new BookConfigValidationError("INVALID_BOOK_PREFS_SCHEMA", "BookPreferences flags must be booleans");
  }

  let theme: ThemeMode | undefined;
  if (input.theme !== undefined) {
    if (!isThemeMode(input.theme)) {
      throw new BookConfigValidationError(
        "INVALID_BOOK_PREFS_SCHEMA",
        "theme must be cornflower, bamboo, iris, light, sepia, or dark"
      );
    }
    theme = input.theme;
  }

  let coverPresetId: string | undefined;
  if (input.coverPresetId !== undefined) {
    if (
      typeof input.coverPresetId !== "string" ||
      !/^[a-z0-9][a-z0-9_-]{0,47}$/i.test(input.coverPresetId.trim())
    ) {
      throw new BookConfigValidationError(
        "INVALID_BOOK_PREFS_SCHEMA",
        "coverPresetId must be a valid preset identifier"
      );
    }
    coverPresetId = input.coverPresetId.trim();
  }

  return {
    version: 1,
    dailyWordGoal,
    firstLineIndent: input.firstLineIndent,
    entityHighlightEnabled: input.entityHighlightEnabled,
    typewriterMode: input.typewriterMode,
    ...(theme ? { theme } : {}),
    ...(coverPresetId ? { coverPresetId } : {})
  };
}

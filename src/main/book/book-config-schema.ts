import { isAbsolute } from "node:path";
import {
  isThemeMode,
  MAX_STORY_GROUP_DEPTH,
  type BoardPatchOp,
  type BookOrderConfig,
  type BookPreferences,
  type BookVisualBoard,
  type BookVisualBoardV1,
  type CurvePoint,
  type CurveSeries,
  type OutlineTreeNode,
  type StoryBoardEdge,
  type StoryBoardNode,
  type StoryCanvasPage,
  type StoryScratchCard,
  type StorylineCard,
  type StorylineEdge,
  type StorylineLane,
  type ThemeMode
} from "../../shared/types";
import {
  DEFAULT_MAIN_PAGE_ID,
  DEFAULT_MAIN_PAGE_NAME,
  migrateBoardV1ToV2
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
 * Validates and normalizes a book-relative Markdown path used in board links.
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

/* ---------- Legacy v1 validation for safe v1 -> v2 migration ---------- */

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

function validateBoardV1(input: Record<string, unknown>): BookVisualBoardV1 {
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

/* ---------- v2 validation ---------- */

function validateStoryNode(raw: unknown, pageIdx: number, nodeIdx: number): StoryBoardNode {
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

function validateCanvasPage(raw: unknown, idx: number): StoryCanvasPage {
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

  const nodes = raw.nodes.map((node, nIdx) => validateStoryNode(node, idx, nIdx));
  validateStoryNodeHierarchy(nodes, idx);
  const nodeIdSet = new Set(nodes.map((n) => n.id));
  const rawEdges = raw.edges.map((edge, eIdx) => validateStoryEdge(edge, idx, eIdx));
  const seenEdgeIds = new Set<string>();
  const edges: StoryBoardEdge[] = [];
  for (const edge of rawEdges) {
    if (!nodeIdSet.has(edge.source) || !nodeIdSet.has(edge.target)) {
      // Drop dangling edges referencing non-existent nodes cleanly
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

function validateScratchCard(raw: unknown, idx: number): StoryScratchCard {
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

export function createEmptyBoard(nowIso = new Date().toISOString()): BookVisualBoard {
  return {
    version: 2,
    updatedAt: nowIso,
    activePageId: DEFAULT_MAIN_PAGE_ID,
    pages: [
      {
        id: DEFAULT_MAIN_PAGE_ID,
        name: DEFAULT_MAIN_PAGE_NAME,
        edgeStyle: "polyline",
        showPacingGuides: false,
        presetEnabled: false,
        nodes: [],
        edges: []
      }
    ],
    scratchpad: []
  };
}

export function validateBoard(input: unknown): BookVisualBoard {
  if (!isPlainRecord(input)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", "board.json root must be an object");
  }
  if (input.version === 1) {
    const v1 = validateBoardV1(input);
    return validateBoard(migrateBoardV1ToV2(v1));
  }
  if (input.version !== 2) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", "board.json version must be 1 or 2");
  }

  const updatedAt = assertNonEmptyString(input.updatedAt, "updatedAt");
  if (!Array.isArray(input.pages) || input.pages.length === 0) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", "pages must be a non-empty array");
  }
  const pages = input.pages.map((page, idx) => validateCanvasPage(page, idx));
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
  const rawScratchpad = input.scratchpad.map((card, idx) => validateScratchCard(card, idx));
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

function removeNodeFromPage(page: StoryCanvasPage, nodeId: string): void {
  const removed = page.nodes.find((n) => n.id === nodeId);
  page.nodes = page.nodes.filter((n) => n.id !== nodeId);
  page.edges = page.edges.filter((e) => e.source !== nodeId && e.target !== nodeId);
  if (removed) {
    for (const child of page.nodes) {
      if (child.parentId === nodeId) {
        child.parentId = removed.parentId;
        child.position = {
          x: child.position.x + removed.position.x,
          y: child.position.y + removed.position.y
        };
      }
    }
  }
}

function rebuildCurvePageOrderEdges(page: StoryCanvasPage): void {
  const cardNodes = page.nodes.filter((n) => n.kind === "card");
  cardNodes.sort((a, b) => a.position.x - b.position.x);
  page.edges = [];
  for (let i = 1; i < cardNodes.length; i++) {
    page.edges.push({
      id: `edge-${page.id}-${i}`,
      source: cardNodes[i - 1].id,
      target: cardNodes[i].id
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
      case "upsertNode": {
        const page = resolveTargetPage(next, op.pageId);
        upsertById(page.nodes, op.node);
        break;
      }
      case "deleteNode": {
        const page = resolveTargetPage(next, op.pageId);
        removeNodeFromPage(page, op.id);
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
      case "upsertScratchCard":
        upsertById(next.scratchpad, op.card);
        break;
      case "deleteScratchCard":
        next.scratchpad = next.scratchpad.filter((c) => c.id !== op.id);
        break;
      case "replacePageContent": {
        const page = resolveTargetPage(next, op.pageId);
        page.nodes = op.nodes;
        page.edges = op.edges;
        if (op.name !== undefined) page.name = op.name;
        if (op.edgeStyle !== undefined) page.edgeStyle = op.edgeStyle;
        if (op.showPacingGuides !== undefined) page.showPacingGuides = op.showPacingGuides;
        if (op.presetEnabled !== undefined) page.presetEnabled = op.presetEnabled;
        if (op.presetSourceDir !== undefined) page.presetSourceDir = op.presetSourceDir;
        break;
      }
      /* Legacy v1 compatibility mappings */
      case "upsertLane":
      case "deleteLane":
      case "setCurveRange":
      case "setOutlineMode":
        break;
      case "upsertCard": {
        const page = resolveTargetPage(next);
        upsertById(page.nodes, {
          id: op.card.id,
          kind: "card",
          title: op.card.title,
          ...(op.card.summary !== undefined ? { summary: op.card.summary } : {}),
          ...(op.card.linkedRelPath !== undefined ? { linkedRelPath: op.card.linkedRelPath } : {}),
          position: op.card.position
        });
        break;
      }
      case "deleteCard": {
        for (const page of next.pages) {
          removeNodeFromPage(page, op.id);
        }
        break;
      }
      case "upsertSeries": {
        const pageId = `page-curve-${op.series.id}`;
        const sorted = [...op.series.points].sort((a, b) => a.order - b.order);
        const nodes: StoryBoardNode[] = sorted.map((pt, idx) => ({
          id: `curve-${pt.id}`,
          kind: "card",
          title: pt.label,
          ...(pt.note !== undefined ? { summary: pt.note } : {}),
          ...(pt.linkedRelPath !== undefined ? { linkedRelPath: pt.linkedRelPath } : {}),
          ...(op.series.color ? { color: op.series.color } : {}),
          position: { x: 80 + idx * 270, y: Math.round(420 - pt.value * 30) }
        }));
        const page: StoryCanvasPage = {
          id: pageId,
          name: op.series.name || "节奏曲线",
          edgeStyle: "polyline",
          showPacingGuides: true,
          presetEnabled: false,
          nodes,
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
            showPacingGuides: true,
            presetEnabled: false,
            nodes: [],
            edges: []
          };
          next.pages.push(page);
        }
        upsertById(page.nodes, {
          id: `curve-${op.point.id}`,
          kind: "card",
          title: op.point.label,
          ...(op.point.note !== undefined ? { summary: op.point.note } : {}),
          ...(op.point.linkedRelPath !== undefined ? { linkedRelPath: op.point.linkedRelPath } : {}),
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
          removeNodeFromPage(page, `curve-${op.pointId}`);
          rebuildCurvePageOrderEdges(page);
        }
        break;
      }
      case "upsertOutlineNode":
        upsertById(next.scratchpad, {
          id: `outline-${op.node.id}`,
          title: op.node.title,
          ...(op.node.synopsis !== undefined ? { summary: op.node.synopsis } : {}),
          ...(op.node.linkedRelPath !== undefined ? { linkedRelPath: op.node.linkedRelPath } : {})
        });
        break;
      case "deleteOutlineNode":
        next.scratchpad = next.scratchpad.filter(
          (c) => c.id !== op.id && c.id !== `outline-${op.id}`
        );
        break;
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

  return {
    version: 1,
    dailyWordGoal,
    firstLineIndent: input.firstLineIndent,
    entityHighlightEnabled: input.entityHighlightEnabled,
    typewriterMode: input.typewriterMode,
    ...(theme ? { theme } : {})
  };
}

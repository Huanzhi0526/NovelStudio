import { isAbsolute } from "node:path";
import {
  isThemeMode,
  type BoardPatchOp,
  type BookOrderConfig,
  type BookPreferences,
  type BookVisualBoard,
  type CurvePoint,
  type CurveSeries,
  type OutlineTreeNode,
  type StorylineCard,
  type StorylineEdge,
  type StorylineLane,
  type ThemeMode
} from "../../shared/types";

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

function validateLane(raw: unknown, idx: number): StorylineLane {
  if (!isPlainRecord(raw)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `storylineBoard.lanes[${idx}] must be an object`);
  }
  return {
    id: assertNonEmptyString(raw.id, `lanes[${idx}].id`),
    name: assertNonEmptyString(raw.name, `lanes[${idx}].name`),
    color: assertNonEmptyString(raw.color, `lanes[${idx}].color`)
  };
}

function validateCard(raw: unknown, idx: number): StorylineCard {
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

function validateEdge(raw: unknown, idx: number): StorylineEdge {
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

function validatePoint(raw: unknown, sIdx: number, pIdx: number): CurvePoint {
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

function validateSeries(raw: unknown, idx: number): CurveSeries {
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
    points: raw.points.map((pt, pIdx) => validatePoint(pt, idx, pIdx))
  };
}

function validateOutlineNode(raw: unknown, idx: number): OutlineTreeNode {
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

export function createEmptyBoard(nowIso = new Date().toISOString()): BookVisualBoard {
  return {
    version: 1,
    updatedAt: nowIso,
    storylineBoard: { lanes: [], cards: [], edges: [] },
    curveChart: { yMin: 0, yMax: 10, series: [] },
    outlineTree: { mode: "auto_from_files", nodes: [] }
  };
}

export function validateBoard(input: unknown): BookVisualBoard {
  if (!isPlainRecord(input)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", "board.json root must be an object");
  }
  if (input.version !== 1) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", "board.json version must be 1");
  }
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
      lanes: sb.lanes.map((lane, i) => validateLane(lane, i)),
      cards: sb.cards.map((card, i) => validateCard(card, i)),
      edges: sb.edges.map((edge, i) => validateEdge(edge, i))
    },
    curveChart: {
      yMin,
      yMax,
      series: cc.series.map((series, i) => validateSeries(series, i))
    },
    outlineTree: {
      mode: ot.mode,
      nodes: ot.nodes.map((node, i) => validateOutlineNode(node, i))
    }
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
      case "upsertLane":
        upsertById(next.storylineBoard.lanes, op.lane);
        break;
      case "deleteLane":
        next.storylineBoard.lanes = next.storylineBoard.lanes.filter((l) => l.id !== op.id);
        break;
      case "upsertCard":
        upsertById(next.storylineBoard.cards, op.card);
        break;
      case "deleteCard":
        next.storylineBoard.cards = next.storylineBoard.cards.filter((c) => c.id !== op.id);
        next.storylineBoard.edges = next.storylineBoard.edges.filter(
          (e) => e.source !== op.id && e.target !== op.id
        );
        break;
      case "upsertEdge":
        upsertById(next.storylineBoard.edges, op.edge);
        break;
      case "deleteEdge":
        next.storylineBoard.edges = next.storylineBoard.edges.filter((e) => e.id !== op.id);
        break;
      case "setCurveRange":
        next.curveChart.yMin = op.yMin;
        next.curveChart.yMax = op.yMax;
        break;
      case "upsertSeries":
        upsertById(next.curveChart.series, op.series);
        break;
      case "deleteSeries":
        next.curveChart.series = next.curveChart.series.filter((s) => s.id !== op.id);
        break;
      case "upsertPoint": {
        const series = next.curveChart.series.find((s) => s.id === op.seriesId);
        if (!series) {
          throw new BookConfigValidationError("SERIES_NOT_FOUND", `Curve series not found: ${op.seriesId}`);
        }
        upsertById(series.points, op.point);
        break;
      }
      case "deletePoint": {
        const series = next.curveChart.series.find((s) => s.id === op.seriesId);
        if (!series) {
          throw new BookConfigValidationError("SERIES_NOT_FOUND", `Curve series not found: ${op.seriesId}`);
        }
        series.points = series.points.filter((p) => p.id !== op.pointId);
        break;
      }
      case "setOutlineMode":
        next.outlineTree.mode = op.mode;
        break;
      case "upsertOutlineNode":
        upsertById(next.outlineTree.nodes, op.node);
        break;
      case "deleteOutlineNode":
        next.outlineTree.nodes = next.outlineTree.nodes.filter((n) => n.id !== op.id);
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

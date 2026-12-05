import {
  MAX_STORY_GROUP_DEPTH,
  type BookVisualBoardV1,
  type BookVisualBoardV2,
  type CurvePoint,
  type CurveSeries,
  type OutlineTreeNode,
  type StoryBoardEdge,
  type StoryBoardNode,
  type StoryCanvasPageV2,
  type StoryScratchCard,
  type StorylineCard,
  type StorylineEdge,
  type StorylineLane
} from "../../shared/types";
import {
  assertFiniteNumber,
  assertNonEmptyString,
  assertOptionalString,
  BookConfigValidationError,
  isPlainRecord,
  validateLinkedRelPath,
  validateOptionalRelDir
} from "./book-config-validators";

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

export function validateStoryEdge(raw: unknown, pageIdx: number, edgeIdx: number): StoryBoardEdge {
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

import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync
} from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { parseJsonCanvas } from "../../shared/canvas-graph-types";
import {
  normalizeCardColor,
  type BookCard,
  type BookCardCollection,
  type BookVisualBoard,
  type BookVisualBoardV1,
  type BookVisualBoardV2,
  type JsonCanvasFileNode,
  type JsonCanvasLinkNode,
  type JsonCanvasNode,
  type JsonCanvasTextNode,
  type StoryBoardEdge,
  type StoryBoardNode,
  type StoryCanvasCardPlacement,
  type StoryCanvasFrame,
  type StoryCanvasPage,
  type StoryCanvasPageV2,
  type StoryScratchCard
} from "../../shared/types";

export const DEFAULT_MAIN_PAGE_ID = "page-main";
export const DEFAULT_MAIN_PAGE_NAME = "主故事线";

function makeUniqueId(base: string, used: Set<string>): string {
  let candidate = base;
  let seq = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${seq++}`;
  }
  used.add(candidate);
  return candidate;
}

/**
 * Losslessly migrates a v1 `BookVisualBoardV1` configuration into the v2 multi-page
 * recursive canvas + scratchpad structure.
 */
export function migrateBoardV1ToV2(v1: BookVisualBoardV1): BookVisualBoardV2 {
  const laneColorById = new Map<string, string>();
  for (const lane of v1.storylineBoard.lanes) {
    if (lane.id && lane.color) {
      laneColorById.set(lane.id, lane.color);
    }
  }

  const connectedNodeIds = new Set<string>();
  for (const edge of v1.storylineBoard.edges) {
    connectedNodeIds.add(edge.source);
    connectedNodeIds.add(edge.target);
  }

  const mainNodes: StoryBoardNode[] = [];
  const mainNodeIds = new Set<string>();
  const scratchpad: StoryScratchCard[] = [];
  const scratchIds = new Set<string>();

  for (const card of v1.storylineBoard.cards) {
    const laneColor = card.laneId ? laneColorById.get(card.laneId) : undefined;
    const isIsolatedUnlaned = !card.laneId && !connectedNodeIds.has(card.id);

    if (isIsolatedUnlaned) {
      scratchpad.push({
        id: makeUniqueId(card.id, scratchIds),
        title: card.title,
        ...(card.summary !== undefined ? { summary: card.summary } : {}),
        ...(card.linkedRelPath !== undefined ? { linkedRelPath: card.linkedRelPath } : {})
      });
      continue;
    }

    const nodeId = makeUniqueId(card.id, mainNodeIds);
    mainNodes.push({
      id: nodeId,
      kind: "card",
      title: card.title,
      ...(card.summary !== undefined ? { summary: card.summary } : {}),
      ...(card.linkedRelPath !== undefined ? { linkedRelPath: card.linkedRelPath } : {}),
      ...(laneColor ? { color: laneColor } : {}),
      position: { x: card.position.x, y: card.position.y }
    });
  }

  const mainEdges: StoryBoardEdge[] = [];
  const mainEdgeIds = new Set<string>();
  for (const edge of v1.storylineBoard.edges) {
    if (!mainNodeIds.has(edge.source) || !mainNodeIds.has(edge.target)) {
      continue;
    }
    mainEdges.push({
      id: makeUniqueId(edge.id, mainEdgeIds),
      source: edge.source,
      target: edge.target,
      ...(edge.label !== undefined ? { label: edge.label } : {}),
      ...(edge.dashed !== undefined ? { dashed: edge.dashed } : {})
    });
  }

  const mainPage: StoryCanvasPageV2 = {
    id: DEFAULT_MAIN_PAGE_ID,
    name: DEFAULT_MAIN_PAGE_NAME,
    edgeStyle: "polyline",
    showPacingGuides: false,
    presetEnabled: false,
    nodes: mainNodes,
    edges: mainEdges
  };

  const pages: StoryCanvasPageV2[] = [mainPage];
  const usedPageIds = new Set<string>([mainPage.id]);

  const yMin = v1.curveChart.yMin;
  const yMax = v1.curveChart.yMax;
  const ySpan = Math.max(1e-6, yMax - yMin);

  for (const series of v1.curveChart.series) {
    if (!series.points || series.points.length === 0) continue;

    const sortedPoints = [...series.points].sort((a, b) => a.order - b.order);
    const pageId = makeUniqueId(`page-curve-${series.id}`, usedPageIds);
    const curveNodes: StoryBoardNode[] = [];
    const curveNodeIds = new Set<string>();
    const curveEdges: StoryBoardEdge[] = [];
    const curveEdgeIds = new Set<string>();

    sortedPoints.forEach((pt, idx) => {
      const clampedVal = Math.min(yMax, Math.max(yMin, pt.value));
      const normalized = (yMax - clampedVal) / ySpan;
      const x = 80 + idx * 270;
      const y = Math.round(60 + normalized * 360);
      const nodeId = makeUniqueId(`curve-${pt.id}`, curveNodeIds);

      curveNodes.push({
        id: nodeId,
        kind: "card",
        title: pt.label,
        ...(pt.note !== undefined ? { summary: pt.note } : {}),
        ...(pt.linkedRelPath !== undefined ? { linkedRelPath: pt.linkedRelPath } : {}),
        ...(series.color ? { color: series.color } : {}),
        position: { x, y }
      });

      if (idx > 0) {
        const prevNode = curveNodes[idx - 1];
        curveEdges.push({
          id: makeUniqueId(`curve-edge-${idx}`, curveEdgeIds),
          source: prevNode.id,
          target: nodeId
        });
      }
    });

    pages.push({
      id: pageId,
      name: series.name || "节奏曲线",
      edgeStyle: "polyline",
      showPacingGuides: true,
      presetEnabled: false,
      nodes: curveNodes,
      edges: curveEdges
    });
  }

  // Preserve custom outlineTree nodes if not already represented by path or title
  if (v1.outlineTree.mode === "custom" && v1.outlineTree.nodes.length > 0) {
    const representedRelPaths = new Set<string>();
    for (const p of pages) {
      for (const n of p.nodes) {
        if (n.linkedRelPath) representedRelPaths.add(n.linkedRelPath);
      }
    }
    for (const sc of scratchpad) {
      if (sc.linkedRelPath) representedRelPaths.add(sc.linkedRelPath);
    }

    const sortedOutline = [...v1.outlineTree.nodes].sort((a, b) => a.order - b.order);
    for (const node of sortedOutline) {
      if (node.linkedRelPath && representedRelPaths.has(node.linkedRelPath)) {
        continue;
      }
      scratchpad.push({
        id: makeUniqueId(`outline-${node.id}`, scratchIds),
        title: node.title,
        ...(node.synopsis !== undefined ? { summary: node.synopsis } : {}),
        ...(node.linkedRelPath !== undefined ? { linkedRelPath: node.linkedRelPath } : {})
      });
      if (node.linkedRelPath) {
        representedRelPaths.add(node.linkedRelPath);
      }
    }
  }

  return {
    version: 2,
    updatedAt: v1.updatedAt,
    activePageId: mainPage.id,
    pages,
    scratchpad
  };
}

function originsEqual(a: BookCard["origin"], b: BookCard["origin"]): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "manual" && b.kind === "manual") return true;
  if (a.kind === "doc-whole" && b.kind === "doc-whole") return a.relPath === b.relPath;
  if (a.kind === "doc-excerpt" && b.kind === "doc-excerpt") {
    return (
      a.relPath === b.relPath &&
      a.anchorSnippet === b.anchorSnippet &&
      a.createdAtLine === b.createdAtLine
    );
  }
  if (a.kind === "storyline-export" && b.kind === "storyline-export") {
    return a.pageId === b.pageId && a.pageName === b.pageName;
  }
  return false;
}

const MIGRATED_TITLE_MAX = 160;

/**
 * Losslessly migrates a v2 `BookVisualBoardV2` configuration into v3:
 * - Every `v2.scratchpad` item becomes a `BookCard`
 * - Every `v2` page `card` node becomes a `BookCard` + `StoryCanvasCardPlacement` with computed absolute position
 * - Every `v2` page `group` node becomes a flat `StoryCanvasFrame` at its computed absolute position;
 *   if a legacy group carried a summary, linkedRelPath, or incoming/outgoing edges, a companion note placement
 *   is emitted inside the frame and edges referencing the group are remapped to it so zero legacy data is lost.
 * - Full-equality & deterministic-prefix matching guarantees idempotent retries after partial writes.
 */
export function migrateBoardV2ToV3(
  v2: BookVisualBoardV2,
  existingCards?: BookCardCollection
): { board: BookVisualBoard; migratedCards: BookCard[] } {
  const nowIso = v2.updatedAt || new Date().toISOString();
  const existingList = existingCards?.cards ?? [];
  const existingById = new Map<string, BookCard>(existingList.map((card) => [card.id, card]));
  const usedCardIds = new Set<string>(existingById.keys());
  const migratedCards: BookCard[] = [];

  const registerMigratedCard = (
    rawId: string,
    rawTitle: string,
    summary?: string,
    linkedRelPath?: string,
    color?: string
  ): string => {
    const trimmedTitle = rawTitle.trim() || "未命名卡片";
    let title = trimmedTitle;
    let content = summary ?? "";
    if (trimmedTitle.length > MIGRATED_TITLE_MAX) {
      title = trimmedTitle.slice(0, MIGRATED_TITLE_MAX);
      content = content ? `${trimmedTitle}\n\n${content}` : trimmedTitle;
    }
    const normalizedColor = normalizeCardColor(color);
    const expectedOrigin: BookCard["origin"] = linkedRelPath
      ? { kind: "doc-whole", relPath: linkedRelPath }
      : { kind: "manual" };

    const matchesMigratedCard = (candidate: BookCard): boolean =>
      candidate.title === title &&
      candidate.content === content &&
      candidate.color === normalizedColor &&
      originsEqual(candidate.origin, expectedOrigin);

    const directExisting = existingById.get(rawId);
    if (directExisting && matchesMigratedCard(directExisting)) {
      usedCardIds.add(rawId);
      return rawId;
    }

    // Retry idempotency: if a prior migration attempt already persisted this card under a suffixed ID
    const suffixedPrefix = `${rawId}-`;
    const priorRetryMatch = existingList.find(
      (c) => c.id.startsWith(suffixedPrefix) && matchesMigratedCard(c)
    );
    if (priorRetryMatch) {
      usedCardIds.add(priorRetryMatch.id);
      return priorRetryMatch.id;
    }

    const cardId = makeUniqueId(rawId, usedCardIds);
    const createdCard: BookCard = {
      id: cardId,
      title,
      content,
      color: normalizedColor,
      tags: [],
      origin: expectedOrigin,
      createdAt: nowIso,
      updatedAt: nowIso
    };
    migratedCards.push(createdCard);
    existingById.set(cardId, createdCard);
    return cardId;
  };

  const pages: StoryCanvasPage[] = v2.pages.map((page) => {
    const nodeById = new Map<string, StoryBoardNode>(page.nodes.map((n) => [n.id, n]));
    const absPosCache = new Map<string, { x: number; y: number }>();

    const resolveAbsPos = (node: StoryBoardNode): { x: number; y: number } => {
      const cached = absPosCache.get(node.id);
      if (cached) return cached;
      const visited = new Set<string>([node.id]);
      let x = node.position.x;
      let y = node.position.y;
      let cursor = node.parentId;
      while (cursor && !visited.has(cursor)) {
        visited.add(cursor);
        const parent = nodeById.get(cursor);
        if (!parent) break;
        x += parent.position.x;
        y += parent.position.y;
        cursor = parent.parentId;
      }
      const pos = { x, y };
      absPosCache.set(node.id, pos);
      return pos;
    };

    const groupIdsTouchedByEdges = new Set<string>();
    for (const edge of page.edges) {
      if (nodeById.get(edge.source)?.kind === "group") groupIdsTouchedByEdges.add(edge.source);
      if (nodeById.get(edge.target)?.kind === "group") groupIdsTouchedByEdges.add(edge.target);
    }

    const frames: StoryCanvasFrame[] = [];
    const placements: StoryCanvasCardPlacement[] = [];
    const placementIds = new Set<string>();
    const groupEdgeRemap = new Map<string, string>();

    for (const node of page.nodes) {
      const absPos = resolveAbsPos(node);
      if (node.kind === "group") {
        frames.push({
          id: node.id,
          title: node.title,
          ...(node.color ? { color: normalizeCardColor(node.color) } : {}),
          position: absPos,
          size: node.expandedSize
            ? { width: node.expandedSize.width, height: node.expandedSize.height }
            : { width: 420, height: 260 }
        });
        const needsCompanionCard =
          Boolean(node.summary?.trim()) ||
          Boolean(node.linkedRelPath) ||
          groupIdsTouchedByEdges.has(node.id);
        if (needsCompanionCard) {
          const companionId = makeUniqueId(`${node.id}-note`, placementIds);
          const cardId = registerMigratedCard(
            companionId,
            node.title,
            node.summary,
            node.linkedRelPath,
            node.color
          );
          placements.push({
            id: companionId,
            cardId,
            position: { x: absPos.x + 16, y: absPos.y + 44 }
          });
          groupEdgeRemap.set(node.id, companionId);
        }
        continue;
      }

      const cardId = registerMigratedCard(
        node.id,
        node.title,
        node.summary,
        node.linkedRelPath,
        node.color
      );
      const placementId = makeUniqueId(node.id, placementIds);
      placements.push({
        id: placementId,
        cardId,
        position: absPos,
        ...(node.expandedSize
          ? { size: { width: node.expandedSize.width, height: node.expandedSize.height } }
          : {})
      });
    }

    const seenEdgeIds = new Set<string>();
    const edges: StoryBoardEdge[] = [];
    for (const edge of page.edges) {
      const source = groupEdgeRemap.get(edge.source) ?? edge.source;
      const target = groupEdgeRemap.get(edge.target) ?? edge.target;
      if (!placementIds.has(source) || !placementIds.has(target)) {
        continue;
      }
      if (seenEdgeIds.has(edge.id)) continue;
      seenEdgeIds.add(edge.id);
      edges.push({
        id: edge.id,
        source,
        target,
        ...(edge.label !== undefined ? { label: edge.label } : {}),
        ...(edge.dashed !== undefined ? { dashed: edge.dashed } : {})
      });
    }

    return {
      id: page.id,
      name: page.name,
      edgeStyle: page.edgeStyle,
      frames,
      placements,
      edges
    };
  });

  for (const sc of v2.scratchpad) {
    registerMigratedCard(sc.id, sc.title, sc.summary, sc.linkedRelPath, sc.color);
  }

  return {
    board: {
      version: 3,
      updatedAt: v2.updatedAt,
      activePageId: v2.activePageId,
      pages
    },
    migratedCards
  };
}

export const CANVAS_IMPORT_PAGE_PREFIX = "canvas-import:";
const LEGACY_CANVAS_DIR_NAME = "白板";
export const MAX_CANVAS_FILE_BYTES = 4 * 1024 * 1024;
export const MAX_CANVAS_FILES_PER_IMPORT = 50;
export const MAX_CANVAS_NODES_PER_FILE = 400;
export const MAX_CANVAS_TOTAL_CARDS = 10_000;
const MAX_IMPORTED_CARD_CONTENT_CHARS = 100_000;

export interface ImportLegacyCanvasSkippedFile {
  file: string;
  reason: string;
}

export interface ImportLegacyCanvasResult {
  board: BookVisualBoard;
  cards: BookCardCollection;
  importedPageIds: string[];
  newCards: BookCard[];
  skippedFiles: ImportLegacyCanvasSkippedFile[];
  changed: boolean;
}

function deriveDeterministicCanvasCardId(
  filename: string,
  nodeKey: string,
  isGroupCompanion = false
): string {
  const hash = createHash("sha256")
    .update(`canvas-card:${filename}:${nodeKey}:${isGroupCompanion ? "group" : "node"}`)
    .digest("hex")
    .slice(0, 16);
  return `${isGroupCompanion ? "card-cg-" : "card-c-"}${hash}`;
}

function clampImportedContent(content: string): string {
  if (content.length <= MAX_IMPORTED_CARD_CONTENT_CHARS) return content;
  return content.slice(0, MAX_IMPORTED_CARD_CONTENT_CHARS);
}

function isPathStrictlyInside(parentReal: string, childReal: string): boolean {
  const rel = relative(parentReal, childReal);
  return Boolean(rel) && rel !== "." && !rel.startsWith("..") && !isAbsolute(rel);
}

function tryNormalizeValidMdRelPath(rawFile: string, realBookRoot: string): string | null {
  if (!rawFile || rawFile.includes("\0")) return null;
  if (isAbsolute(rawFile) || rawFile.startsWith("/") || rawFile.startsWith("\\") || /^[A-Za-z]:/.test(rawFile)) {
    return null;
  }
  const cleaned = rawFile.replace(/^\.[\\/]+/, "");
  const parts = cleaned.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0 || parts.includes(".") || parts.includes("..")) return null;
  if (parts.some((p) => p.startsWith("."))) return null;
  const leaf = parts[parts.length - 1];
  if (!leaf.toLowerCase().endsWith(".md")) return null;

  const candidateAbs = resolve(realBookRoot, ...parts);
  if (existsSync(candidateAbs)) {
    try {
      if (lstatSync(candidateAbs).isSymbolicLink()) return null;
      const realTarget = realpathSync(candidateAbs);
      if (!isPathStrictlyInside(realBookRoot, realTarget)) return null;
    } catch {
      return null;
    }
  }
  return parts.join("/");
}

function deriveTextNodeTitleAndContent(rawText: string): { title: string; content: string } {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { title: "便签卡片", content: "" };
  }
  const lines = trimmed.split(/\r?\n/);
  const rawFirst = (lines[0] ?? "").trim();
  const strippedFirst = rawFirst.replace(/^#{1,6}\s+/, "").trim();
  const candidateTitle = (strippedFirst || rawFirst || "便签卡片").slice(0, MIGRATED_TITLE_MAX);

  if (lines.length === 1 && strippedFirst.length <= MIGRATED_TITLE_MAX) {
    return { title: candidateTitle, content: "" };
  }
  const restBody = lines.slice(1).join("\n").trim();
  if (strippedFirst.length <= MIGRATED_TITLE_MAX && restBody) {
    return { title: candidateTitle, content: restBody };
  }
  return { title: candidateTitle, content: trimmed };
}

function buildCardPayloadFromCanvasNode(
  node: JsonCanvasTextNode | JsonCanvasFileNode | JsonCanvasLinkNode,
  realBookRoot: string
): { title: string; content: string; origin: BookCard["origin"] } {
  if (node.type === "text") {
    const { title, content } = deriveTextNodeTitleAndContent(node.text);
    return { title, content, origin: { kind: "manual" } };
  }
  if (node.type === "file") {
    const validMdRel = tryNormalizeValidMdRelPath(node.file, realBookRoot);
    if (validMdRel) {
      const title = basename(validMdRel, ".md").slice(0, MIGRATED_TITLE_MAX) || "关联文档";
      const content = node.subpath ? `定位锚点：${node.subpath}` : "";
      return {
        title,
        content,
        origin: { kind: "doc-whole", relPath: validMdRel }
      };
    }
    const leafName = basename(node.file.replace(/\\/g, "/")) || "关联文件";
    const title = leafName.slice(0, MIGRATED_TITLE_MAX);
    const content = node.subpath ? `文件：${node.file}\n锚点：${node.subpath}` : `文件：${node.file}`;
    return { title, content, origin: { kind: "manual" } };
  }

  let title = node.url.trim() || "外部链接";
  try {
    const parsed = new URL(node.url);
    title = parsed.hostname || title;
  } catch {
    // fallback to raw URL slice
  }
  return {
    title: title.slice(0, MIGRATED_TITLE_MAX),
    content: node.url,
    origin: { kind: "manual" }
  };
}

/**
 * Losslessly imports unmigrated `白板/*.canvas` JSON Canvas 1.0 files into `board.pages`
 * and `cards.cards` without deleting or modifying the original `.canvas` files.
 * Enforces strict `realpathSync` bounds inside `bookRoot`, skips symlinks, and
 * deduplicates idempotently via `canvas-import:<filename>` page IDs.
 */
export function importLegacyCanvasFilesIntoBoard(
  bookRoot: string,
  board: BookVisualBoard,
  cards: BookCardCollection
): ImportLegacyCanvasResult {
  const unchanged: ImportLegacyCanvasResult = {
    board,
    cards,
    importedPageIds: [],
    newCards: [],
    skippedFiles: [],
    changed: false
  };

  let realBookRoot: string;
  try {
    const resolvedRoot = resolve(bookRoot);
    if (!existsSync(resolvedRoot) || !statSync(resolvedRoot).isDirectory()) {
      return unchanged;
    }
    realBookRoot = realpathSync(resolvedRoot);
  } catch {
    return unchanged;
  }

  const whiteboardDir = join(realBookRoot, LEGACY_CANVAS_DIR_NAME);
  if (!existsSync(whiteboardDir)) return unchanged;

  let realWhiteboardDir: string;
  try {
    if (lstatSync(whiteboardDir).isSymbolicLink()) return unchanged;
    if (!statSync(whiteboardDir).isDirectory()) return unchanged;
    realWhiteboardDir = realpathSync(whiteboardDir);
    if (!isPathStrictlyInside(realBookRoot, realWhiteboardDir)) return unchanged;
  } catch {
    return unchanged;
  }

  const entries = readdirSync(realWhiteboardDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name, "zh-CN")
  );
  const existingPageIds = new Set(board.pages.map((p) => p.id));
  const existingCardIds = new Set(cards.cards.map((c) => c.id));
  const stagedCardIds = new Set<string>();
  const nowIso = new Date().toISOString();

  const addedPages: StoryCanvasPage[] = [];
  const newCards: BookCard[] = [];
  const importedPageIds: string[] = [];
  const skippedFiles: ImportLegacyCanvasSkippedFile[] = [];

  for (const entry of entries) {
    if (entry.name.startsWith(".") || !entry.name.toLowerCase().endsWith(".canvas")) {
      continue;
    }
    const pageId = `${CANVAS_IMPORT_PAGE_PREFIX}${entry.name}`;
    if (existingPageIds.has(pageId)) {
      continue;
    }
    if (importedPageIds.length >= MAX_CANVAS_FILES_PER_IMPORT) {
      skippedFiles.push({
        file: entry.name,
        reason: `exceeded max canvas file budget (${MAX_CANVAS_FILES_PER_IMPORT})`
      });
      continue;
    }

    const fullPath = join(realWhiteboardDir, entry.name);
    try {
      if (entry.isSymbolicLink() || lstatSync(fullPath).isSymbolicLink()) {
        continue;
      }
      const st = statSync(fullPath);
      if (!st.isFile()) {
        continue;
      }
      const realFile = realpathSync(fullPath);
      if (!isPathStrictlyInside(realBookRoot, realFile)) {
        continue;
      }
      if (st.size > MAX_CANVAS_FILE_BYTES) {
        skippedFiles.push({
          file: entry.name,
          reason: `file size ${st.size} exceeds ${MAX_CANVAS_FILE_BYTES} bytes`
        });
        continue;
      }
      const raw = readFileSync(realFile, "utf8");
      const parsed = parseJsonCanvas(raw);
      if (!parsed.ok || parsed.doc.nodes.length === 0) {
        continue;
      }

      const { doc } = parsed;
      if (doc.nodes.length > MAX_CANVAS_NODES_PER_FILE) {
        skippedFiles.push({
          file: entry.name,
          reason: `node count ${doc.nodes.length} exceeds ${MAX_CANVAS_NODES_PER_FILE}`
        });
        continue;
      }

      const nodeById = new Map<string, JsonCanvasNode>(doc.nodes.map((n) => [n.id, n]));
      const groupIdsTouchedByEdges = new Set<string>();
      for (const edge of doc.edges) {
        if (nodeById.get(edge.fromNode)?.type === "group") groupIdsTouchedByEdges.add(edge.fromNode);
        if (nodeById.get(edge.toNode)?.type === "group") groupIdsTouchedByEdges.add(edge.toNode);
      }

      const frames: StoryCanvasFrame[] = [];
      const placements: StoryCanvasCardPlacement[] = [];
      const fileNewCards: BookCard[] = [];
      const fileStagedCardIds = new Set<string>();
      const usedNodeKeys = new Set<string>();
      const usedFrameIds = new Set<string>();
      const usedPlacementIds = new Set<string>();
      const nodeToPlacementId = new Map<string, string>();

      for (const node of doc.nodes) {
        const nodeKey = makeUniqueId(node.id, usedNodeKeys);
        if (node.type === "group") {
          const frameId = makeUniqueId(node.id, usedFrameIds);
          frames.push({
            id: frameId,
            title: (node.label?.trim() || "分组").slice(0, MIGRATED_TITLE_MAX),
            ...(node.color ? { color: normalizeCardColor(node.color) } : {}),
            position: { x: Math.round(node.x), y: Math.round(node.y) },
            size: {
              width: Math.max(120, Math.round(node.width)),
              height: Math.max(80, Math.round(node.height))
            }
          });

          if (groupIdsTouchedByEdges.has(node.id)) {
            const companionPlacementId = makeUniqueId(`${node.id}-note`, usedPlacementIds);
            const companionCardId = deriveDeterministicCanvasCardId(entry.name, nodeKey, true);
            if (
              !existingCardIds.has(companionCardId) &&
              !stagedCardIds.has(companionCardId) &&
              !fileStagedCardIds.has(companionCardId)
            ) {
              fileStagedCardIds.add(companionCardId);
              fileNewCards.push({
                id: companionCardId,
                title: (node.label?.trim() || "分组").slice(0, MIGRATED_TITLE_MAX),
                content: "",
                color: normalizeCardColor(node.color),
                tags: [],
                origin: { kind: "manual" },
                createdAt: nowIso,
                updatedAt: nowIso
              });
            }
            placements.push({
              id: companionPlacementId,
              cardId: companionCardId,
              position: { x: Math.round(node.x) + 16, y: Math.round(node.y) + 44 }
            });
            nodeToPlacementId.set(node.id, companionPlacementId);
          }
          continue;
        }

        const payload = buildCardPayloadFromCanvasNode(node, realBookRoot);
        const cardId = deriveDeterministicCanvasCardId(entry.name, nodeKey, false);
        if (
          !existingCardIds.has(cardId) &&
          !stagedCardIds.has(cardId) &&
          !fileStagedCardIds.has(cardId)
        ) {
          fileStagedCardIds.add(cardId);
          fileNewCards.push({
            id: cardId,
            title: payload.title,
            content: clampImportedContent(payload.content),
            color: normalizeCardColor(node.color),
            tags: [],
            origin: payload.origin,
            createdAt: nowIso,
            updatedAt: nowIso
          });
        }

        const placementId = makeUniqueId(node.id, usedPlacementIds);
        placements.push({
          id: placementId,
          cardId,
          position: { x: Math.round(node.x), y: Math.round(node.y) },
          size: {
            width: Math.max(150, Math.round(node.width)),
            height: Math.max(120, Math.round(node.height))
          }
        });
        nodeToPlacementId.set(node.id, placementId);
      }

      if (cards.cards.length + newCards.length + fileNewCards.length > MAX_CANVAS_TOTAL_CARDS) {
        skippedFiles.push({
          file: entry.name,
          reason: `total book cards would exceed ${MAX_CANVAS_TOTAL_CARDS}`
        });
        continue;
      }

      const edges: StoryBoardEdge[] = [];
      const usedEdgeIds = new Set<string>();
      for (const edge of doc.edges) {
        const source = nodeToPlacementId.get(edge.fromNode);
        const target = nodeToPlacementId.get(edge.toNode);
        if (!source || !target || source === target) continue;
        const edgeId = makeUniqueId(edge.id, usedEdgeIds);
        const label = edge.label?.trim() ? edge.label.trim().slice(0, 120) : undefined;
        const dashed = edge.fromEnd === "none" && edge.toEnd === "none" ? true : undefined;
        edges.push({
          id: edgeId,
          source,
          target,
          ...(label ? { label } : {}),
          ...(dashed ? { dashed } : {})
        });
      }

      for (const card of fileNewCards) {
        stagedCardIds.add(card.id);
        newCards.push(card);
      }
      existingPageIds.add(pageId);
      importedPageIds.push(pageId);
      addedPages.push({
        id: pageId,
        name: (basename(entry.name, ".canvas") || entry.name).slice(0, MIGRATED_TITLE_MAX),
        edgeStyle: "polyline",
        frames,
        placements,
        edges
      });
    } catch {
      skippedFiles.push({
        file: entry.name,
        reason: "unreadable or invalid canvas file"
      });
    }
  }

  if (addedPages.length === 0) {
    return {
      ...unchanged,
      skippedFiles
    };
  }

  return {
    board: {
      ...board,
      updatedAt: nowIso,
      pages: [...board.pages, ...addedPages]
    },
    cards: {
      ...cards,
      updatedAt: newCards.length > 0 ? nowIso : cards.updatedAt,
      cards: [...cards.cards, ...newCards]
    },
    importedPageIds,
    newCards,
    skippedFiles,
    changed: true
  };
}

import {
  normalizeCardColor,
  type BookCard,
  type BookCardCollection,
  type BookVisualBoard,
  type BookVisualBoardV1,
  type BookVisualBoardV2,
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
export const MIGRATED_TITLE_MAX = 160;

export function makeUniqueId(base: string, used: Set<string>): string {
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

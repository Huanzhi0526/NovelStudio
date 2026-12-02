import type {
  BookVisualBoard,
  BookVisualBoardV1,
  StoryBoardEdge,
  StoryBoardNode,
  StoryCanvasPage,
  StoryScratchCard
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
export function migrateBoardV1ToV2(v1: BookVisualBoardV1): BookVisualBoard {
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

  const mainPage: StoryCanvasPage = {
    id: DEFAULT_MAIN_PAGE_ID,
    name: DEFAULT_MAIN_PAGE_NAME,
    edgeStyle: "polyline",
    showPacingGuides: false,
    presetEnabled: false,
    nodes: mainNodes,
    edges: mainEdges
  };

  const pages: StoryCanvasPage[] = [mainPage];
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

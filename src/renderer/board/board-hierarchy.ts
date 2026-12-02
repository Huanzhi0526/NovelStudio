import {
  MAX_STORY_GROUP_DEPTH,
  type StoryBoardEdge,
  type StoryBoardNode,
  type StoryCanvasPage
} from "../../shared/types";

export const CARD_WIDTH = 228;
export const CARD_HEIGHT = 112;
export const GROUP_PAD_X = 24;
export const GROUP_PAD_TOP = 44;
export const GROUP_PAD_BOTTOM = 24;

export function getNodeGroupDepth(
  nodeId: string,
  nodeById: ReadonlyMap<string, StoryBoardNode>
): number {
  let depth = 0;
  let cursor = nodeById.get(nodeId);
  const visited = new Set<string>();
  while (cursor?.parentId) {
    if (visited.has(cursor.id)) return Infinity;
    visited.add(cursor.id);
    const parent = nodeById.get(cursor.parentId);
    if (!parent || parent.kind !== "group") break;
    depth += 1;
    cursor = parent;
  }
  return depth;
}

export function getMaxSubtreeGroupHeight(
  rootId: string,
  nodes: ReadonlyArray<StoryBoardNode>
): number {
  const childrenMap = new Map<string, StoryBoardNode[]>();
  for (const n of nodes) {
    if (!n.parentId) continue;
    const arr = childrenMap.get(n.parentId) ?? [];
    arr.push(n);
    childrenMap.set(n.parentId, arr);
  }
  const walk = (id: string, visited: Set<string>): number => {
    if (visited.has(id)) return 0;
    visited.add(id);
    const kids = childrenMap.get(id) ?? [];
    let maxChild = 0;
    for (const k of kids) {
      if (k.kind === "group") {
        maxChild = Math.max(maxChild, 1 + walk(k.id, visited));
      }
    }
    return maxChild;
  };
  const root = nodes.find((n) => n.id === rootId);
  if (!root || root.kind !== "group") return 0;
  return 1 + walk(rootId, new Set<string>());
}

export function canAssignParent(
  nodeId: string,
  targetParentId: string | undefined,
  nodes: ReadonlyArray<StoryBoardNode>
): boolean {
  if (!targetParentId) return true;
  if (nodeId === targetParentId) return false;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const target = byId.get(targetParentId);
  if (!target || target.kind !== "group") return false;

  let cursor: StoryBoardNode | undefined = target;
  const visited = new Set<string>();
  while (cursor?.parentId) {
    if (cursor.parentId === nodeId) return false;
    if (visited.has(cursor.id)) return false;
    visited.add(cursor.id);
    cursor = byId.get(cursor.parentId);
  }

  const parentGroupDepth = 1 + getNodeGroupDepth(targetParentId, byId);
  const movingNode = byId.get(nodeId);
  const subtreeGroupLevels = movingNode?.kind === "group" ? getMaxSubtreeGroupHeight(nodeId, nodes) : 0;
  return parentGroupDepth + subtreeGroupLevels <= MAX_STORY_GROUP_DEPTH;
}

export function getWorldPosition(
  node: StoryBoardNode,
  nodeById: ReadonlyMap<string, StoryBoardNode>
): { x: number; y: number } {
  let x = node.position.x;
  let y = node.position.y;
  let parentId = node.parentId;
  const visited = new Set<string>([node.id]);
  while (parentId) {
    if (visited.has(parentId)) break;
    visited.add(parentId);
    const parent = nodeById.get(parentId);
    if (!parent) break;
    x += parent.position.x;
    y += parent.position.y;
    parentId = parent.parentId;
  }
  return { x, y };
}

export function sortNodesParentsFirst(nodes: ReadonlyArray<StoryBoardNode>): StoryBoardNode[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const depthCache = new Map<string, number>();

  const computeDepth = (id: string, stack = new Set<string>()): number => {
    if (depthCache.has(id)) return depthCache.get(id)!;
    const node = byId.get(id);
    if (!node || !node.parentId || stack.has(id)) {
      depthCache.set(id, 0);
      return 0;
    }
    stack.add(id);
    const d = 1 + computeDepth(node.parentId, stack);
    depthCache.set(id, d);
    return d;
  };

  return [...nodes].sort((a, b) => computeDepth(a.id) - computeDepth(b.id));
}

export interface SparklineGeometry {
  points: Array<{ x: number; y: number }>;
  polylinePoints: string;
}

/**
 * Generates normalized SVG coordinates for a collapsed group's miniature pacing sparkline
 * based on descendant cards' world Y coordinates ordered left-to-right by world X.
 */
export function buildGroupSparkline(
  groupId: string,
  nodes: ReadonlyArray<StoryBoardNode>,
  svgWidth = 188,
  svgHeight = 34
): SparklineGeometry | null {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const isDescendant = (node: StoryBoardNode): boolean => {
    let cursor = node.parentId;
    const visited = new Set<string>();
    while (cursor) {
      if (cursor === groupId) return true;
      if (visited.has(cursor)) return false;
      visited.add(cursor);
      cursor = byId.get(cursor)?.parentId;
    }
    return false;
  };

  const leafCards = nodes
    .filter((n) => n.kind === "card" && isDescendant(n))
    .map((n) => ({ node: n, world: getWorldPosition(n, byId) }))
    .sort((a, b) => a.world.x - b.world.x || a.world.y - b.world.y);

  if (leafCards.length === 0) return null;

  const padX = 8;
  const padY = 6;
  const usableW = Math.max(1, svgWidth - padX * 2);
  const usableH = Math.max(1, svgHeight - padY * 2);

  if (leafCards.length === 1) {
    const pt = { x: Math.round(svgWidth / 2), y: Math.round(svgHeight / 2) };
    return { points: [pt], polylinePoints: `${pt.x},${pt.y}` };
  }

  let minY = Infinity;
  let maxY = -Infinity;
  for (const item of leafCards) {
    if (item.world.y < minY) minY = item.world.y;
    if (item.world.y > maxY) maxY = item.world.y;
  }
  const ySpan = maxY - minY;

  const points = leafCards.map((item, idx) => {
    const x = padX + (idx / (leafCards.length - 1)) * usableW;
    const y = ySpan < 1e-3 ? svgHeight / 2 : padY + ((item.world.y - minY) / ySpan) * usableH;
    return { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 };
  });

  return {
    points,
    polylinePoints: points.map((p) => `${p.x},${p.y}`).join(" ")
  };
}

export interface ProjectedBoardFlow {
  visibleNodes: StoryBoardNode[];
  hiddenNodeIds: Set<string>;
  redirectedEdges: Array<StoryBoardEdge & { redirected: boolean }>;
}

/**
 * Projects a `StoryCanvasPage` for rendering:
 * - Hides descendants of any collapsed group
 * - Redirects cross-group/boundary edges onto the outermost collapsed ancestor group
 * - Suppresses edges whose endpoints collapse onto the same group and deduplicates merged links
 */
export function projectPageForCollapsedGroups(page: StoryCanvasPage): ProjectedBoardFlow {
  const byId = new Map(page.nodes.map((n) => [n.id, n]));
  const hiddenNodeIds = new Set<string>();
  const visibleEndpointCache = new Map<string, string>();

  const resolveVisibleEndpoint = (nodeId: string): string => {
    if (visibleEndpointCache.has(nodeId)) return visibleEndpointCache.get(nodeId)!;
    const chain: StoryBoardNode[] = [];
    let cursor = byId.get(nodeId);
    const visited = new Set<string>();
    while (cursor) {
      if (visited.has(cursor.id)) break;
      visited.add(cursor.id);
      chain.push(cursor);
      cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
    }

    let collapsedAncestorId: string | null = null;
    for (let i = chain.length - 1; i >= 1; i--) {
      if (chain[i].kind === "group" && chain[i].collapsed) {
        collapsedAncestorId = chain[i].id;
        break;
      }
    }
    const resolved = collapsedAncestorId ?? nodeId;
    visibleEndpointCache.set(nodeId, resolved);
    if (collapsedAncestorId) {
      hiddenNodeIds.add(nodeId);
    }
    return resolved;
  };

  for (const node of page.nodes) {
    resolveVisibleEndpoint(node.id);
  }

  const visibleNodes = sortNodesParentsFirst(
    page.nodes.filter((n) => !hiddenNodeIds.has(n.id))
  );

  const redirectedEdges: Array<StoryBoardEdge & { redirected: boolean }> = [];
  const seenPairs = new Set<string>();

  for (const edge of page.edges) {
    if (!byId.has(edge.source) || !byId.has(edge.target)) continue;
    const effSource = resolveVisibleEndpoint(edge.source);
    const effTarget = resolveVisibleEndpoint(edge.target);
    if (effSource === effTarget) continue;

    const redirected = effSource !== edge.source || effTarget !== edge.target;
    const pairKey = `${effSource}=>${effTarget}`;
    if (redirected && seenPairs.has(pairKey)) continue;
    seenPairs.add(pairKey);

    redirectedEdges.push({
      ...edge,
      source: effSource,
      target: effTarget,
      redirected
    });
  }

  return { visibleNodes, hiddenNodeIds, redirectedEdges };
}

/**
 * Packs selected sibling/top-level nodes into a newly created group node,
 * preserving world coordinates and checking the 3-level nesting limit.
 */
export function packNodesIntoNewGroup(
  page: StoryCanvasPage,
  selectedIds: ReadonlyArray<string>,
  groupId: string,
  groupTitle = "新建分组"
): { nodes: StoryBoardNode[]; ok: boolean; reason?: string } {
  const selectedSet = new Set(selectedIds);
  const byId = new Map(page.nodes.map((n) => [n.id, n]));
  const hasSelectedAncestor = (node: StoryBoardNode): boolean => {
    let cursor = node.parentId;
    const seen = new Set<string>();
    while (cursor) {
      if (selectedSet.has(cursor)) return true;
      if (seen.has(cursor)) break;
      seen.add(cursor);
      cursor = byId.get(cursor)?.parentId;
    }
    return false;
  };
  const targets = page.nodes.filter((n) => selectedSet.has(n.id) && !hasSelectedAncestor(n));
  if (targets.length === 0) {
    return { nodes: page.nodes, ok: false, reason: "请先选择至少一个卡片或分组" };
  }

  const firstParent = targets[0].parentId;
  const commonParent = targets.every((t) => t.parentId === firstParent) ? firstParent : undefined;

  const parentGroupDepth = commonParent ? 1 + getNodeGroupDepth(commonParent, byId) : 0;
  let maxSelectedSubtreeLevels = 0;
  for (const t of targets) {
    if (t.kind === "group") {
      maxSelectedSubtreeLevels = Math.max(
        maxSelectedSubtreeLevels,
        getMaxSubtreeGroupHeight(t.id, page.nodes)
      );
    }
  }
  if (parentGroupDepth + 1 + maxSelectedSubtreeLevels > MAX_STORY_GROUP_DEPTH) {
    return {
      nodes: page.nodes,
      ok: false,
      reason: `同画布分组最多嵌套 ${MAX_STORY_GROUP_DEPTH} 层`
    };
  }

  const targetCoords = targets.map((n) => {
    const pos = commonParent ? n.position : getWorldPosition(n, byId);
    const w = n.kind === "group" && !n.collapsed ? (n.expandedSize?.width ?? 360) : CARD_WIDTH;
    const h = n.kind === "group" && !n.collapsed ? (n.expandedSize?.height ?? 220) : CARD_HEIGHT;
    return { id: n.id, x: pos.x, y: pos.y, w, h };
  });

  const minX = Math.min(...targetCoords.map((c) => c.x)) - GROUP_PAD_X;
  const minY = Math.min(...targetCoords.map((c) => c.y)) - GROUP_PAD_TOP;
  const maxX = Math.max(...targetCoords.map((c) => c.x + c.w)) + GROUP_PAD_X;
  const maxY = Math.max(...targetCoords.map((c) => c.y + c.h)) + GROUP_PAD_BOTTOM;

  const newGroup: StoryBoardNode = {
    id: groupId,
    kind: "group",
    ...(commonParent ? { parentId: commonParent } : {}),
    title: groupTitle,
    position: { x: Math.round(minX), y: Math.round(minY) },
    expandedSize: {
      width: Math.max(280, Math.round(maxX - minX)),
      height: Math.max(180, Math.round(maxY - minY))
    },
    collapsed: false
  };

  const coordById = new Map(targetCoords.map((c) => [c.id, c]));
  const nextNodes = page.nodes.map((n) => {
    const coord = coordById.get(n.id);
    if (!coord) return n;
    return {
      ...n,
      parentId: groupId,
      position: {
        x: Math.round(coord.x - minX),
        y: Math.round(coord.y - minY)
      },
      ...(n.autoGeneratedByPreset ? { userModified: true } : {})
    };
  });

  nextNodes.push(newGroup);
  return { nodes: sortNodesParentsFirst(nextNodes), ok: true };
}

export function unpackGroupFromNodes(
  nodes: ReadonlyArray<StoryBoardNode>,
  groupId: string
): StoryBoardNode[] {
  const group = nodes.find((n) => n.id === groupId && n.kind === "group");
  if (!group) return [...nodes];

  const nextNodes = nodes
    .filter((n) => n.id !== groupId)
    .map((n) => {
      if (n.parentId !== groupId) return n;
      const updated: StoryBoardNode = {
        ...n,
        position: {
          x: n.position.x + group.position.x,
          y: n.position.y + group.position.y
        },
        ...(n.autoGeneratedByPreset ? { userModified: true } : {})
      };
      if (group.parentId) {
        updated.parentId = group.parentId;
      } else {
        delete updated.parentId;
      }
      return updated;
    });

  return sortNodesParentsFirst(nextNodes);
}

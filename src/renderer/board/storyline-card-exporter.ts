import type {
  BookCard,
  BookCardUpsertInput,
  StoryCanvasCardPlacement,
  StoryCanvasPage
} from "../../shared/types";

export interface BuildExportedStorylineCardParams {
  page: StoryCanvasPage;
  cardsById: Record<string, BookCard>;
  selectedPlacementIds?: readonly string[];
}

function comparePlacementsByPosition(
  a: StoryCanvasCardPlacement,
  b: StoryCanvasCardPlacement
): number {
  return (
    a.position.x - b.position.x ||
    a.position.y - b.position.y ||
    a.id.localeCompare(b.id)
  );
}

/**
 * Orders placements topologically along directed edges within the subset.
 * Breaks ties by horizontal canvas position (`position.x`, then `position.y`)
 * and resolves cycles gracefully without dropping nodes.
 */
export function sortPlacementsTopologically(
  subset: readonly StoryCanvasCardPlacement[],
  edges: StoryCanvasPage["edges"]
): StoryCanvasCardPlacement[] {
  if (subset.length <= 1) return [...subset];

  const byId = new Map<string, StoryCanvasCardPlacement>();
  for (const placement of subset) {
    byId.set(placement.id, placement);
  }

  const adj = new Map<string, Set<string>>();
  const inDegree = new Map<string, number>();
  for (const placement of subset) {
    adj.set(placement.id, new Set());
    inDegree.set(placement.id, 0);
  }

  for (const edge of edges) {
    if (edge.source === edge.target) continue;
    if (!byId.has(edge.source) || !byId.has(edge.target)) continue;
    const targets = adj.get(edge.source)!;
    if (!targets.has(edge.target)) {
      targets.add(edge.target);
      inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1);
    }
  }

  const remaining = new Set<string>(byId.keys());
  const ordered: StoryCanvasCardPlacement[] = [];

  while (remaining.size > 0) {
    const zeroCandidates: StoryCanvasCardPlacement[] = [];
    for (const id of remaining) {
      if ((inDegree.get(id) ?? 0) === 0) {
        zeroCandidates.push(byId.get(id)!);
      }
    }

    let picked: StoryCanvasCardPlacement;
    if (zeroCandidates.length > 0) {
      zeroCandidates.sort(comparePlacementsByPosition);
      picked = zeroCandidates[0];
    } else {
      // Cyclic fallback: pick minimum remaining in-degree, breaking ties by position.x
      const fallback = Array.from(remaining, (id) => byId.get(id)!).sort((a, b) => {
        const degDiff = (inDegree.get(a.id) ?? 0) - (inDegree.get(b.id) ?? 0);
        return degDiff !== 0 ? degDiff : comparePlacementsByPosition(a, b);
      });
      picked = fallback[0];
    }

    ordered.push(picked);
    remaining.delete(picked.id);

    for (const nextId of adj.get(picked.id) ?? []) {
      if (!remaining.has(nextId)) continue;
      inDegree.set(nextId, Math.max(0, (inDegree.get(nextId) ?? 0) - 1));
    }
  }

  return ordered;
}

/**
 * Normalizes ordered placements' vertical coordinates into mini SVG sparkline points
 * (`x` in `8..180`, `y` in `6..30`), preserving relative vertical rise & fall.
 */
export function buildStorylineSparklinePoints(
  ordered: readonly StoryCanvasCardPlacement[]
): Array<{ x: number; y: number }> {
  if (ordered.length === 0) return [];
  if (ordered.length === 1) {
    return [{ x: 94, y: 18 }];
  }

  const minX = 8;
  const maxX = 180;
  const minOutY = 6;
  const maxOutY = 30;
  const midY = (minOutY + maxOutY) / 2;

  let minY = Infinity;
  let maxY = -Infinity;
  for (const placement of ordered) {
    if (placement.position.y < minY) minY = placement.position.y;
    if (placement.position.y > maxY) maxY = placement.position.y;
  }
  const ySpan = maxY - minY;

  return ordered.map((placement, idx) => {
    const x = minX + (idx / (ordered.length - 1)) * (maxX - minX);
    const y =
      ySpan < 1e-3
        ? midY
        : minOutY + ((placement.position.y - minY) / ySpan) * (maxOutY - minOutY);
    return {
      x: Math.round(x * 10) / 10,
      y: Math.round(y * 10) / 10
    };
  });
}

function formatSingleLineDigest(text: string | undefined): string {
  return (text ?? "").trim().replace(/\s+/g, " ");
}

/**
 * Converts a full storyline canvas page or a marquee-selected subset of placements
 * into a composite `BookCardUpsertInput` ready to persist into `cards.json`.
 */
export function buildExportedStorylineCard({
  page,
  cardsById,
  selectedPlacementIds
}: BuildExportedStorylineCardParams): BookCardUpsertInput | null {
  const isSubset = Boolean(selectedPlacementIds && selectedPlacementIds.length > 0);
  let targetPlacements: StoryCanvasCardPlacement[];

  if (isSubset) {
    const selectedSet = new Set(selectedPlacementIds);
    targetPlacements = page.placements.filter((p) => selectedSet.has(p.id));
  } else {
    targetPlacements = [...page.placements];
  }

  if (targetPlacements.length === 0) {
    return null;
  }

  const ordered = sortPlacementsTopologically(targetPlacements, page.edges);
  const resolveTitle = (placement: StoryCanvasCardPlacement): string =>
    cardsById[placement.cardId]?.title?.trim() || "未命名卡片";

  const firstTitle = resolveTitle(ordered[0]);
  const lastTitle = resolveTitle(ordered[ordered.length - 1]);
  const title = isSubset
    ? ordered.length === 1
      ? firstTitle
      : `${firstTitle} → ${lastTitle}`
    : `${page.name}（剧情汇总）`;

  const digestLines = ordered.map((placement, idx) => {
    const card = cardsById[placement.cardId];
    const beatTitle = resolveTitle(placement);
    const body = formatSingleLineDigest(card?.content);
    return body ? `${idx + 1}. ${beatTitle}：${body}` : `${idx + 1}. ${beatTitle}`;
  });

  const sparklinePoints = buildStorylineSparklinePoints(ordered);

  return {
    title,
    content: digestLines.join("\n"),
    color: "blue",
    tags: [],
    origin: {
      kind: "storyline-export",
      pageId: page.id,
      pageName: page.name,
      nodeIds: ordered.map((p) => p.id),
      sparklinePoints
    }
  };
}

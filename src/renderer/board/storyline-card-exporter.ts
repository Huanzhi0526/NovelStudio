import { DEFAULT_MATERIAL_FOLDERS, MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import { compareNaturalZhNames } from "../../shared/natural-zh-sort";
import type {
  BookCard,
  BookCardUpsertInput,
  BookContextInfo,
  FileTreeNode,
  StoryCanvasCardPlacement,
  StoryCanvasPage,
  WorkspaceSnapshot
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
 * Normalizes ordered placements' coordinates into 0..1 sparkline space
 * (`x` in `0..1`, `y` in `0..1`, where larger `y` means higher tension / smaller canvas Y).
 */
export function buildStorylineSparklinePoints(
  ordered: readonly StoryCanvasCardPlacement[]
): Array<{ x: number; y: number }> {
  if (ordered.length === 0) return [];
  if (ordered.length === 1) {
    return [{ x: 0.5, y: 0.5 }];
  }

  let minY = Infinity;
  let maxY = -Infinity;
  for (const placement of ordered) {
    if (placement.position.y < minY) minY = placement.position.y;
    if (placement.position.y > maxY) maxY = placement.position.y;
  }
  const ySpan = maxY - minY;

  return ordered.map((placement, idx) => {
    const x = idx / (ordered.length - 1);
    const y =
      ySpan < 1e-3
        ? 0.5
        : (maxY - placement.position.y) / ySpan;
    return {
      x: Math.round(x * 1000) / 1000,
      y: Math.round(y * 1000) / 1000
    };
  });
}

function formatPreservedMultilineBody(text: string | undefined): string {
  return (text ?? "").replace(/\r\n?/g, "\n").trim();
}

interface OrderedStorylineExportData {
  title: string;
  ordered: StoryCanvasCardPlacement[];
  sections: string[];
  sparklinePoints: Array<{ x: number; y: number }>;
}

function buildOrderedStorylineExportData({
  page,
  cardsById,
  selectedPlacementIds
}: BuildExportedStorylineCardParams): OrderedStorylineExportData | null {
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

  const sections = ordered.map((placement, idx) => {
    const card = cardsById[placement.cardId];
    const beatTitle = resolveTitle(placement);
    const body = formatPreservedMultilineBody(card?.content);
    const heading = `### ${idx + 1}. ${beatTitle}`;
    return body ? `${heading}\n\n${body}` : heading;
  });

  const sparklinePoints = buildStorylineSparklinePoints(ordered);
  return { title, ordered, sections, sparklinePoints };
}

/**
 * Converts a full storyline canvas page or a marquee-selected subset of placements
 * into a composite `BookCardUpsertInput` ready to persist into `cards.json`,
 * preserving multi-line section formatting for each source card.
 */
export function buildExportedStorylineCard(
  params: BuildExportedStorylineCardParams
): BookCardUpsertInput | null {
  const data = buildOrderedStorylineExportData(params);
  if (!data) return null;

  return {
    title: data.title,
    content: data.sections.join("\n\n"),
    color: "blue",
    tags: [],
    origin: {
      kind: "storyline-export",
      pageId: params.page.id,
      pageName: params.page.name,
      nodeIds: data.ordered.map((p) => p.id),
      sparklinePoints: data.sparklinePoints
    }
  };
}

export interface StorylineMarkdownExportDraft {
  title: string;
  content: string;
  nodeIds: string[];
}

/**
 * Builds structured multi-section Markdown from selected storyline placements
 * (or the entire canvas page) for direct export into a `.md` document.
 */
export function buildMarkdownFromStorylineSelection(
  params: BuildExportedStorylineCardParams
): StorylineMarkdownExportDraft | null {
  const data = buildOrderedStorylineExportData(params);
  if (!data) return null;

  return {
    title: data.title,
    content: data.sections.join("\n\n"),
    nodeIds: data.ordered.map((p) => p.id)
  };
}

const ALLOWED_MATERIAL_TOP_SET = new Set<string>(DEFAULT_MATERIAL_FOLDERS);

function stripBookPrefix(
  activeBook: BookContextInfo,
  mode: WorkspaceSnapshot["mode"],
  workspaceRelPath: string
): string {
  const clean = workspaceRelPath.replace(/\\/g, "/");
  if (mode === "vault" && activeBook.id !== ".") {
    const prefix = `${activeBook.id}/`;
    if (clean === activeBook.id) return "";
    if (clean.startsWith(prefix)) return clean.slice(prefix.length);
  }
  return clean;
}

/**
 * Scans the active book's directory tree for valid non-manuscript, non-hidden
 * material directories suitable for exporting cards to `.md`.
 */
export function collectExportableBookDirectories(
  snapshot: WorkspaceSnapshot | null,
  activeBook: BookContextInfo | null
): string[] {
  if (!snapshot || !activeBook) return ["大纲"];
  const dirs = new Set<string>();

  const walk = (nodes: readonly FileTreeNode[]) => {
    for (const node of nodes) {
      if (node.kind !== "folder") continue;
      if (
        snapshot.mode === "vault" &&
        !node.relPath.includes("/") &&
        node.bookId !== activeBook.id
      ) {
        continue;
      }
      if (snapshot.mode === "vault" && node.bookId && node.bookId !== activeBook.id) {
        continue;
      }

      const bookRel = stripBookPrefix(activeBook, snapshot.mode, node.relPath);
      const segments = bookRel.split("/").filter(Boolean);
      if (segments.length === 0) {
        if (node.children) walk(node.children);
        continue;
      }

      const hasHidden = segments.some((seg) => seg.startsWith("."));
      const hasManuscript = segments.some(
        (seg) => seg.toLowerCase() === MANUSCRIPT_DIR_NAME.toLowerCase()
      );
      if (hasHidden || hasManuscript || !ALLOWED_MATERIAL_TOP_SET.has(segments[0])) {
        continue;
      }

      dirs.add(segments.join("/"));
      if (node.children) {
        walk(node.children);
      }
    }
  };

  walk(snapshot.tree);
  if (!dirs.has("大纲")) {
    dirs.add("大纲");
  }

  return Array.from(dirs).sort((a, b) => compareNaturalZhNames(a, b));
}

export function pickDefaultExportDirectory(dirs: readonly string[]): string {
  if (dirs.includes("大纲/卷纲一")) return "大纲/卷纲一";
  if (dirs.includes("大纲")) return "大纲";
  return dirs[0] || "大纲";
}

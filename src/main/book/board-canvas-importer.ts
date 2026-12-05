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
  type JsonCanvasFileNode,
  type JsonCanvasLinkNode,
  type JsonCanvasNode,
  type JsonCanvasTextNode,
  type StoryBoardEdge,
  type StoryCanvasCardPlacement,
  type StoryCanvasFrame,
  type StoryCanvasPage
} from "../../shared/types";
import { validateBoardV3 } from "./board-schema";
import { makeUniqueId, MIGRATED_TITLE_MAX } from "./board-v1-v2-migration";
import { validateCardCollection } from "./card-store";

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
  hasMoreBudgetFiles: boolean;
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
    hasMoreBudgetFiles: false,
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
  let hasMoreBudgetFiles = false;

  for (const entry of entries) {
    if (entry.name.startsWith(".") || !entry.name.toLowerCase().endsWith(".canvas")) {
      continue;
    }
    const pageId = `${CANVAS_IMPORT_PAGE_PREFIX}${entry.name}`;
    if (existingPageIds.has(pageId)) {
      continue;
    }
    if (importedPageIds.length >= MAX_CANVAS_FILES_PER_IMPORT) {
      hasMoreBudgetFiles = true;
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

      const rawStem = basename(entry.name, ".canvas").trim();
      const pageName = (rawStem || entry.name.trim() || "导入白板").slice(0, MIGRATED_TITLE_MAX);
      const candidatePage: StoryCanvasPage = {
        id: pageId,
        name: pageName,
        edgeStyle: "polyline",
        frames,
        placements,
        edges
      };
      // Validate each candidate file independently so one invalid file cannot poison valid siblings.
      validateBoardV3({ version: 3, updatedAt: nowIso, activePageId: pageId, pages: [candidatePage] });
      if (fileNewCards.length > 0) {
        validateCardCollection({ version: 1, updatedAt: nowIso, cards: fileNewCards });
      }

      for (const card of fileNewCards) {
        stagedCardIds.add(card.id);
        newCards.push(card);
      }
      existingPageIds.add(pageId);
      importedPageIds.push(pageId);
      addedPages.push(candidatePage);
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
      skippedFiles,
      hasMoreBudgetFiles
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
    hasMoreBudgetFiles,
    changed: true
  };
}

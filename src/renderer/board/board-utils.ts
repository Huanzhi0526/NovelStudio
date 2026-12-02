import type {
  BookCardColor,
  BookContextInfo,
  FileTreeNode,
  StoryCanvasCardPlacement,
  StoryCanvasFrame,
  WorkspaceMode,
  WorkspaceSnapshot
} from "../../shared/types";
import { openWorkspaceTab } from "../layout/dockview-bridge";
import { toBookRelPath, toWorkspaceRelPath } from "../stores/board-store";
import { useWorkspaceStore } from "../stores/workspace-store";

export interface BookMdChoice {
  bookRelPath: string;
  workspaceRelPath: string;
  label: string;
}

export const STICKY_CARD_WIDTH = 188;
export const STICKY_CARD_HEIGHT = 172;
export const DEFAULT_FRAME_WIDTH = 440;
export const DEFAULT_FRAME_HEIGHT = 280;

export interface CardPaletteOption {
  id: BookCardColor;
  name: string;
  bgVar: string;
  borderVar: string;
}

export const CARD_PALETTE_OPTIONS: readonly CardPaletteOption[] = [
  { id: "yellow", name: "暖黄", bgVar: "var(--card-yellow-bg)", borderVar: "var(--card-yellow-border)" },
  { id: "blue", name: "天蓝", bgVar: "var(--card-blue-bg)", borderVar: "var(--card-blue-border)" },
  { id: "green", name: "竹青", bgVar: "var(--card-green-bg)", borderVar: "var(--card-green-border)" },
  { id: "pink", name: "浅粉", bgVar: "var(--card-pink-bg)", borderVar: "var(--card-pink-border)" },
  { id: "purple", name: "暮紫", bgVar: "var(--card-purple-bg)", borderVar: "var(--card-purple-border)" },
  { id: "gray", name: "素灰", bgVar: "var(--card-gray-bg)", borderVar: "var(--card-gray-border)" }
] as const;

export const FILE_DND_MIME = "application/x-novel-studio-file";

export interface DraggedBookFilePayload {
  relPath: string;
  bookRelPath: string;
  name: string;
}

export function createBoardItemId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function createUniqueBoardItemId(prefix: string, existingIds: ReadonlySet<string>): string {
  let candidate = createBoardItemId(prefix);
  while (existingIds.has(candidate)) {
    candidate = createBoardItemId(prefix);
  }
  return candidate;
}

export function getPlacementSize(placement: StoryCanvasCardPlacement): {
  width: number;
  height: number;
} {
  return {
    width: placement.size?.width ?? STICKY_CARD_WIDTH,
    height: placement.size?.height ?? STICKY_CARD_HEIGHT
  };
}

export function isPlacementCenterInsideFrame(
  placement: StoryCanvasCardPlacement,
  frame: StoryCanvasFrame
): boolean {
  const { width, height } = getPlacementSize(placement);
  const cx = placement.position.x + width / 2;
  const cy = placement.position.y + height / 2;
  return (
    cx >= frame.position.x &&
    cx <= frame.position.x + frame.size.width &&
    cy >= frame.position.y &&
    cy <= frame.position.y + frame.size.height
  );
}

export function findPlacementsInsideFrame(
  placements: readonly StoryCanvasCardPlacement[],
  frame: StoryCanvasFrame
): StoryCanvasCardPlacement[] {
  return placements.filter((placement) => isPlacementCenterInsideFrame(placement, frame));
}

export function computeBoundingFrameForPlacements(
  placements: readonly StoryCanvasCardPlacement[],
  padding = { x: 28, top: 46, bottom: 24 }
): { position: { x: number; y: number }; size: { width: number; height: number } } {
  if (placements.length === 0) {
    return {
      position: { x: 60, y: 60 },
      size: { width: DEFAULT_FRAME_WIDTH, height: DEFAULT_FRAME_HEIGHT }
    };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const placement of placements) {
    const { width, height } = getPlacementSize(placement);
    minX = Math.min(minX, placement.position.x);
    minY = Math.min(minY, placement.position.y);
    maxX = Math.max(maxX, placement.position.x + width);
    maxY = Math.max(maxY, placement.position.y + height);
  }
  const x = Math.round(minX - padding.x);
  const y = Math.round(minY - padding.top);
  const width = Math.max(240, Math.round(maxX - minX + padding.x * 2));
  const height = Math.max(180, Math.round(maxY - minY + padding.top + padding.bottom));
  return { position: { x, y }, size: { width, height } };
}

/**
 * Strips YAML frontmatter and Markdown syntax from a document to produce a clean card snippet.
 */
export function extractDocSummarySnippet(markdown: string, maxChars = 180): string {
  const strippedFrontmatter = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  const lines = strippedFrontmatter
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^#{1,6}\s+/, "")
        .replace(/^>\s?/, "")
        .replace(/^[-*+]\s+/, "")
        .replace(/^\d+\.\s+/, "")
        .replace(/[*_`~]/g, "")
        .trim()
    )
    .filter(Boolean);
  const joined = lines.join(" ").replace(/\s+/g, " ").trim();
  if (joined.length <= maxChars) return joined;
  return `${joined.slice(0, maxChars - 1)}…`;
}

export function collectBookMdChoices(
  snapshot: WorkspaceSnapshot | null,
  activeBook: BookContextInfo | null
): BookMdChoice[] {
  if (!snapshot || !activeBook) return [];
  const choices: BookMdChoice[] = [];

  const walk = (nodes: readonly FileTreeNode[]) => {
    for (const node of nodes) {
      if (node.kind === "folder" && node.children) {
        if (snapshot.mode === "vault" && !node.relPath.includes("/") && node.bookId !== activeBook.id) {
          continue;
        }
        walk(node.children);
      } else if (node.kind === "file" && node.extension === ".md") {
        if (snapshot.mode === "vault" && node.bookId !== activeBook.id) continue;
        const bookRelPath = toBookRelPath(activeBook, snapshot.mode, node.relPath);
        choices.push({
          bookRelPath,
          workspaceRelPath: node.relPath,
          label: bookRelPath
        });
      }
    }
  };

  walk(snapshot.tree);
  return choices;
}

export async function openBoardLinkedFile(
  book: Pick<BookContextInfo, "id"> | null,
  mode: WorkspaceMode,
  bookRelPath: string,
  isPopoutWindow = false,
  workspaceRoot?: string
): Promise<void> {
  const workspaceRelPath = toWorkspaceRelPath(book, mode, bookRelPath);
  if (!workspaceRelPath) return;
  if (isPopoutWindow && window.novelApi) {
    const wsRoot = workspaceRoot ?? useWorkspaceStore.getState().snapshot?.workspaceRoot;
    const res = await window.novelApi.window.focusMainAndOpenFile(workspaceRelPath, wsRoot);
    if (!res.ok) {
      useWorkspaceStore.getState().flashStatus(res.error);
    }
    return;
  }
  await openWorkspaceTab(workspaceRelPath);
}

export function isBoardLinkActiveFile(
  activeRelPath: string | null,
  book: Pick<BookContextInfo, "id"> | null,
  mode: WorkspaceMode,
  linkedRelPath?: string
): boolean {
  if (!activeRelPath || !linkedRelPath) return false;
  const targetWsRel = toWorkspaceRelPath(book, mode, linkedRelPath);
  return activeRelPath === targetWsRel;
}

export function isBrokenBoardLink(
  linkedRelPath: string | undefined,
  mdChoices: ReadonlyArray<BookMdChoice>
): boolean {
  if (!linkedRelPath || mdChoices.length === 0) return false;
  return !mdChoices.some((ch) => ch.bookRelPath === linkedRelPath);
}

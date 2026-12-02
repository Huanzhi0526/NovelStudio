import type {
  BookContextInfo,
  BookVisualBoard,
  FileTreeNode,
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

const BOARD_COLOR_VARS: Record<string, string> = {
  "1": "var(--canvas-color-1)",
  "2": "var(--canvas-color-2)",
  "3": "var(--canvas-color-3)",
  "4": "var(--canvas-color-4)",
  "5": "var(--canvas-color-5)",
  "6": "var(--canvas-color-6)"
};

export const BOARD_PALETTE_COLORS: ReadonlyArray<{ id: string; name: string; cssVar: string }> = [
  { id: "1", name: "绯红", cssVar: "var(--canvas-color-1)" },
  { id: "2", name: "琥珀", cssVar: "var(--canvas-color-2)" },
  { id: "3", name: "鎏金", cssVar: "var(--canvas-color-3)" },
  { id: "4", name: "松石绿", cssVar: "var(--canvas-color-4)" },
  { id: "5", name: "矢车菊蓝", cssVar: "var(--canvas-color-5)" },
  { id: "6", name: "暮紫", cssVar: "var(--canvas-color-6)" }
];

export function resolveBoardColor(color?: string): string | undefined {
  if (!color) return undefined;
  return BOARD_COLOR_VARS[color] ?? color;
}

export const FILE_DND_MIME = "application/x-novel-studio-file";
export const SCRATCH_DND_MIME = "application/x-novel-studio-scratch";

export interface DraggedBookFilePayload {
  relPath: string;
  bookRelPath: string;
  name: string;
}

export interface DraggedScratchCardPayload {
  scratchId: string;
}

export function createBoardItemId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function collectBoardLinkedRelPaths(board: BookVisualBoard | null): string[] {
  if (!board) return [];
  const set = new Set<string>();
  for (const page of board.pages) {
    for (const node of page.nodes) {
      if (node.linkedRelPath) set.add(node.linkedRelPath);
    }
  }
  for (const card of board.scratchpad) {
    if (card.linkedRelPath) set.add(card.linkedRelPath);
  }
  return Array.from(set);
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

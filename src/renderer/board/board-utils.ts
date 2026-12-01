import type {
  BookContextInfo,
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

export const BOARD_PALETTE_COLORS: ReadonlyArray<{ name: string; color: string }> = [
  { name: "琥珀棕", color: "#8b5c2e" },
  { name: "深海蓝", color: "#2563eb" },
  { name: "松石绿", color: "#1f7a4c" },
  { name: "绯红", color: "#c43b3b" },
  { name: "暮紫", color: "#7c3aed" },
  { name: "鎏金", color: "#d97706" }
];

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

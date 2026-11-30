import { countNovelNetWords } from "../../shared/markdown-clean";
import type {
  AppSettings,
  BookContextInfo,
  ExpansionSyntaxOptions,
  FileTreeNode,
  ReferenceSourceKind,
  ThemeMode,
  WorkspaceChangeEvent,
  WorkspaceSearchMatch,
  WorkspaceSnapshot
} from "../../shared/types";

export interface OpenFileBuffer {
  relPath: string;
  name: string;
  extension: string;
  content: string;
  savedContent: string;
  contentHash?: string;
  dirty: boolean;
  loading: boolean;
  saving: boolean;
  error?: string;
}

export type SidebarTab = "files" | "search";
export type BottomBoardTab = "storyline" | "curve" | "outline";

export type PromptDialogState =
  | {
      kind: "input";
      title: string;
      placeholder: string;
      defaultValue: string;
      confirmLabel: string;
      onSubmit: (value: string) => Promise<void> | void;
    }
  | {
      kind: "confirm";
      title: string;
      message: string;
      confirmLabel: string;
      danger?: boolean;
      onConfirm: () => Promise<void> | void;
    };

export interface EvidenceReaderTarget {
  workId: string;
  volumeId: string;
  source: ReferenceSourceKind;
  startOrdinal: number;
  endOrdinal: number;
  workTitle?: string;
  chapterTitle?: string;
}

export interface WorkspaceState {
  initialized: boolean;
  theme: ThemeMode;
  settings: AppSettings | null;
  snapshot: WorkspaceSnapshot | null;
  activeBookId: string | null;
  bookLocked: boolean;
  openFiles: Record<string, OpenFileBuffer>;
  activeRelPath: string | null;
  sidebarTab: SidebarTab;
  leftSidebarOpen: boolean;
  leftSidebarWidth: number;
  rightSidebarOpen: boolean;
  rightSidebarWidth: number;
  bottomDrawerOpen: boolean;
  bottomDrawerHeight: number;
  bottomDrawerMaximized: boolean;
  bottomBoardTab: BottomBoardTab;
  focusMode: boolean;
  commandPaletteOpen: boolean;
  exportModalOpen: boolean;
  evidenceReaderTarget: EvidenceReaderTarget | null;
  searchQuery: string;
  searchResults: WorkspaceSearchMatch[];
  searchLoading: boolean;
  searchOnlyActiveBook: boolean;
  statusMessage: string | null;
  errorMessage: string | null;
  promptDialog: PromptDialogState | null;

  init(): Promise<void>;
  setTheme(theme: ThemeMode): Promise<void>;
  applyThemeLocal(theme: ThemeMode): void;
  pickAndOpenFolder(): Promise<void>;
  openWorkspace(path?: string): Promise<void>;
  createDemoVault(): Promise<void>;
  refreshWorkspace(): Promise<void>;
  closeWorkspace(): Promise<void>;
  removeRecentWorkspace(path: string): Promise<void>;

  setActiveBook(bookId: string | null): void;
  toggleBookLock(): void;
  syncActiveBookFromFile(relPath: string): void;

  openFile(relPath: string, forceReload?: boolean): Promise<boolean>;
  syncExternalFileChange(relPath: string): Promise<void>;
  setActiveRelPath(relPath: string | null): void;
  updateFileContent(relPath: string, content: string): void;
  syncRestoredFileContent(relPath: string, content: string, contentHash?: string): void;
  saveFile(relPath: string): Promise<boolean>;
  closeFileBuffer(relPath: string): void;
  handleWorkspaceChanged(events: WorkspaceChangeEvent[]): Promise<void>;

  createFile(relPath: string, content?: string): Promise<boolean>;
  createFolder(relPath: string): Promise<boolean>;
  createBook(title: string): Promise<BookContextInfo | null>;
  renameEntry(relPath: string, newName: string): Promise<string | null>;
  deleteEntry(relPath: string): Promise<boolean>;
  reorderDirectory(bookRoot: string, dirRelPath: string, orderedNames: string[]): Promise<void>;
  normalizeChapters(bookRoot: string, dirRelPath: string): Promise<void>;

  setSidebarTab(tab: SidebarTab): void;
  setSearchQuery(query: string): void;
  setSearchOnlyActiveBook(onlyActive: boolean): void;
  runSearch(query?: string): Promise<void>;

  toggleLeftSidebar(): void;
  setLeftSidebarWidth(width: number): void;
  toggleRightSidebar(): void;
  setRightSidebarWidth(width: number): void;
  toggleBottomDrawer(): void;
  setBottomDrawerOpen(open: boolean): void;
  setBottomDrawerHeight(height: number): void;
  toggleBottomDrawerMaximized(): void;
  setBottomBoardTab(tab: BottomBoardTab): void;
  toggleFocusMode(): void;
  setCommandPaletteOpen(open: boolean): void;
  setExportModalOpen(open: boolean): void;
  openEvidenceReader(target: EvidenceReaderTarget): void;
  closeEvidenceReader(): void;
  setPromptDialog(dialog: PromptDialogState | null): void;
  clearError(): void;
  flashStatus(msg: string): void;
}

export function resolveBookIdForRelPath(
  snapshot: WorkspaceSnapshot | null,
  relPath: string
): string | null {
  if (!snapshot) return null;
  if (snapshot.mode === "single-book") {
    return snapshot.books[0]?.id ?? ".";
  }
  const topSegment = relPath.split("/")[0];
  const matched = snapshot.books.find((b) => b.id === topSegment);
  return matched ? matched.id : null;
}

export function pickInitialBookId(
  snapshot: WorkspaceSnapshot | null,
  currentBookId: string | null
): string | null {
  if (!snapshot || snapshot.books.length === 0) return null;
  if (currentBookId && snapshot.books.some((b) => b.id === currentBookId)) {
    return currentBookId;
  }
  return snapshot.books[0].id;
}

export function flattenWorkspaceFiles(nodes: readonly FileTreeNode[]): FileTreeNode[] {
  const out: FileTreeNode[] = [];
  const walk = (list: readonly FileTreeNode[]) => {
    for (const node of list) {
      if (node.kind === "file") {
        out.push(node);
      } else if (node.children) {
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return out;
}

export function getActiveFileNetWords(
  state: Pick<WorkspaceState, "openFiles" | "activeRelPath">,
  expansionOptions?: ExpansionSyntaxOptions
): number {
  if (!state.activeRelPath) return 0;
  const buf = state.openFiles[state.activeRelPath];
  if (!buf || buf.extension !== ".md") return 0;
  return countNovelNetWords(buf.content, expansionOptions);
}

export function shiftOpenBuffersOnRename(
  openFiles: Record<string, OpenFileBuffer>,
  activeRelPath: string | null,
  oldRelPath: string,
  newRelPath: string
): { openFiles: Record<string, OpenFileBuffer>; activeRelPath: string | null } {
  const nextOpen: Record<string, OpenFileBuffer> = {};
  for (const [k, buf] of Object.entries(openFiles)) {
    if (k === oldRelPath) {
      const updatedName = newRelPath.split("/").pop() ?? newRelPath;
      nextOpen[newRelPath] = { ...buf, relPath: newRelPath, name: updatedName };
    } else if (k.startsWith(`${oldRelPath}/`)) {
      const shifted = `${newRelPath}${k.slice(oldRelPath.length)}`;
      nextOpen[shifted] = { ...buf, relPath: shifted };
    } else {
      nextOpen[k] = buf;
    }
  }
  const nextActive =
    activeRelPath === oldRelPath
      ? newRelPath
      : activeRelPath?.startsWith(`${oldRelPath}/`)
        ? `${newRelPath}${activeRelPath.slice(oldRelPath.length)}`
        : activeRelPath;

  return { openFiles: nextOpen, activeRelPath: nextActive };
}

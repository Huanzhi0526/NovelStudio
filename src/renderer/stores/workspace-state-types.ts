import { MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import type { DocCreateCategory } from "../../shared/doc-templates";
import { countNovelNetWords } from "../../shared/markdown-clean";
import type {
  AppSettings,
  BookContextInfo,
  BookshelfBookEntry,
  BookshelfCatalogState,
  DraftRecoveryEntry,
  ExpansionSyntaxOptions,
  FileTreeNode,
  KbDocKind,
  ReferenceSourceKind,
  ThemeMode,
  WorkspaceChangeEvent,
  WorkspaceRenamedPair,
  WorkspaceSearchMatch,
  WorkspaceSnapshot,
  WorkspaceViewState
} from "../../shared/types";

export type AppViewMode = "home" | "workbench";

export interface OpenBookTab {
  bookRoot: string;
  title: string;
  coverColorIndex?: number;
}

export type RightRailTab =
  | "assistant"
  | "cards"
  | "compare"
  | "kb"
  | "foreshadow"
  | "docked-doc";

export type PendingEditorJump = {
  relPath: string;
  snippet?: string;
  line?: number;
  ts: number;
};

export interface OpenFileBuffer {
  relPath: string;
  name: string;
  extension: string;
  content: string;
  savedContent: string;
  contentHash?: string;
  lastSavedAt?: string;
  recoveredFromDraft?: boolean;
  dirty: boolean;
  loading: boolean;
  saving: boolean;
  backgroundOnly?: boolean;
  error?: string;
}

export interface UnsavedChangesFileItem {
  relPath: string;
  name: string;
}

export type UnsavedChangesAction =
  | { kind: "close-tab"; relPath: string }
  | { kind: "open-workspace"; targetPath?: string }
  | { kind: "create-demo" }
  | { kind: "close-workspace" }
  | { kind: "open-bookshelf-book"; entry: BookshelfBookEntry }
  | { kind: "switch-book-tab"; bookRoot: string }
  | { kind: "close-book-tab"; bookRoot: string }
  | { kind: "close-book-to-home" }
  | { kind: "close-window"; requestId: string; reason: "close" | "quit" };

export interface UnsavedChangesRequest {
  title: string;
  message: string;
  saveLabel: string;
  discardLabel: string;
  files: UnsavedChangesFileItem[];
  action: UnsavedChangesAction;
  error?: string | null;
}

export interface CreateDocModalState {
  open: boolean;
  category: DocCreateCategory;
  targetDirRelPath?: string;
  targetBookId?: string;
  targetBookRoot?: string;
}

export type SidebarTab = "files" | "search" | "kb" | "foreshadow";

export interface KbReaderTarget {
  docId: string;
  title?: string;
  mountName?: string;
  relPath?: string;
  docKind?: KbDocKind;
  startOrdinal?: number;
  endOrdinal?: number;
}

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
  viewMode: AppViewMode;
  rightRailTab: RightRailTab;
  dockedDocRelPath: string | null;
  entityModalRelPath: string | null;
  compareRelPath: string | null;
  bookshelfCatalog: BookshelfCatalogState | null;
  bookshelfLoading: boolean;
  openBookTabs: OpenBookTab[];
  pendingEditorJump: PendingEditorJump | null;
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
  focusMode: boolean;
  commandPaletteOpen: boolean;
  exportModalOpen: boolean;
  evidenceReaderTarget: EvidenceReaderTarget | null;
  kbReaderTarget: KbReaderTarget | null;
  searchQuery: string;
  searchResults: WorkspaceSearchMatch[];
  searchLoading: boolean;
  searchOnlyActiveBook: boolean;
  statusMessage: string | null;
  errorMessage: string | null;
  promptDialog: PromptDialogState | null;
  unsavedModal: UnsavedChangesRequest | null;
  recoverableDrafts: DraftRecoveryEntry[];
  viewStates: Record<string, WorkspaceViewState>;
  restoringSession: boolean;
  quittingLocked: boolean;
  createDocModal: CreateDocModalState | null;
  lastCreatedBookId: string | null;

  init(options?: { restoreSession?: boolean; attachCurrentWorkspace?: boolean }): Promise<void>;
  loadBookshelfCatalog(): Promise<void>;
  enterHomeView(): void;
  returnToActiveBook(): void;
  openBookFromBookshelf(entry: BookshelfBookEntry): Promise<boolean>;
  switchBookTab(bookRoot: string): Promise<boolean>;
  closeBookTab(bookRoot: string, options?: { confirmUnsaved?: boolean }): Promise<void>;
  closeActiveBookToHome(options?: { confirmUnsaved?: boolean }): Promise<void>;
  setRightRailTab(tab: RightRailTab): void;
  openRightRailTab(tab: RightRailTab): void;
  openEntityDocModal(relPath: string): void;
  closeEntityDocModal(): void;
  dockEntityDocToSidebar(relPath: string): void;
  closeDockedDoc(): void;
  setCompareRelPath(relPath: string | null): void;
  jumpToDocumentLocation(
    relPath: string,
    opts?: { snippet?: string; line?: number }
  ): Promise<void>;
  clearPendingEditorJump(): void;
  setTheme(theme: ThemeMode): Promise<void>;
  applyThemeLocal(theme: ThemeMode): void;
  pickAndOpenFolder(): Promise<void>;
  openWorkspace(path?: string, options?: { confirmUnsaved?: boolean }): Promise<void>;
  createDemoVault(options?: { confirmUnsaved?: boolean }): Promise<void>;
  refreshWorkspace(): Promise<void>;
  closeWorkspace(options?: { confirmUnsaved?: boolean }): Promise<void>;
  removeRecentWorkspace(path: string): Promise<void>;

  setActiveBook(bookId: string | null): void;
  toggleBookLock(): void;
  syncActiveBookFromFile(relPath: string): void;

  openFile(
    relPath: string,
    forceReload?: boolean,
    options?: { activate?: boolean }
  ): Promise<boolean>;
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
  setLeftSidebarOpen(open: boolean): void;
  setLeftSidebarWidth(width: number): void;
  toggleRightSidebar(): void;
  setRightSidebarOpen(open: boolean): void;
  setRightSidebarWidth(width: number): void;
  toggleBottomDrawer(): void;
  setBottomDrawerOpen(open: boolean): void;
  setBottomDrawerHeight(height: number): void;
  toggleBottomDrawerMaximized(): void;
  toggleFocusMode(): void;
  setCommandPaletteOpen(open: boolean): void;
  setExportModalOpen(open: boolean): void;
  openEvidenceReader(target: EvidenceReaderTarget): void;
  closeEvidenceReader(): void;
  openKbReader(target: KbReaderTarget): void;
  closeKbReader(): void;
  setPromptDialog(dialog: PromptDialogState | null): void;
  setUnsavedModal(req: UnsavedChangesRequest | null): void;
  resolveUnsavedModal(choice: "save" | "discard" | "cancel"): Promise<void>;
  registerTabCloseHandler(relPath: string, handler: (() => void) | null): void;
  requestCloseTab(relPath: string): void;
  openCreateDocModal(opts?: {
    category?: DocCreateCategory;
    targetDirRelPath?: string;
    targetBookId?: string;
    targetBookRoot?: string;
  }): void;
  closeCreateDocModal(): void;
  setQuittingLocked(locked: boolean): void;
  clearLastCreatedBookId(): void;
  setViewState(relPath: string, viewState: WorkspaceViewState): void;
  saveWorkspaceSessionNow(): Promise<void>;
  restoreAllRecoverableDrafts(): Promise<void>;
  discardAllRecoverableDrafts(): Promise<void>;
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

function applyBatchRenamePairs(relPath: string, pairs: ReadonlyArray<WorkspaceRenamedPair>): string {
  for (const pair of pairs) {
    if (relPath === pair.from) return pair.to;
    if (relPath.startsWith(`${pair.from}/`)) {
      return `${pair.to}${relPath.slice(pair.from.length)}`;
    }
  }
  return relPath;
}

function allocatePreservedDraftKey(
  baseRelPath: string,
  occupied: ReadonlySet<string>
): string {
  const slashIdx = baseRelPath.lastIndexOf("/");
  const dir = slashIdx >= 0 ? baseRelPath.slice(0, slashIdx) : "";
  const fileName = slashIdx >= 0 ? baseRelPath.slice(slashIdx + 1) : baseRelPath;
  const dotIdx = fileName.lastIndexOf(".");
  const stem = dotIdx >= 0 ? fileName.slice(0, dotIdx) : fileName;
  const ext = dotIdx >= 0 ? fileName.slice(dotIdx) : "";

  for (let i = 1; i < 1000; i++) {
    const suffix = i === 1 ? "（未保存草稿）" : `（未保存草稿_${i}）`;
    const candidateName = `${stem}${suffix}${ext}`;
    const candidateRel = dir ? `${dir}/${candidateName}` : candidateName;
    if (!occupied.has(candidateRel)) return candidateRel;
  }
  return `${baseRelPath}.unsaved-${Date.now()}`;
}

export function shiftOpenBuffersBatch(
  openFiles: Record<string, OpenFileBuffer>,
  activeRelPath: string | null,
  pairs: ReadonlyArray<WorkspaceRenamedPair>
): {
  openFiles: Record<string, OpenFileBuffer>;
  activeRelPath: string | null;
  preservedDraftPaths: string[];
} {
  if (pairs.length === 0) {
    return { openFiles, activeRelPath, preservedDraftPaths: [] };
  }

  const moved: Array<{ oldKey: string; target: string; buf: OpenFileBuffer }> = [];
  const unmoved: Array<{ key: string; buf: OpenFileBuffer }> = [];

  for (const [k, buf] of Object.entries(openFiles)) {
    const target = applyBatchRenamePairs(k, pairs);
    if (target !== k) {
      moved.push({ oldKey: k, target, buf });
    } else {
      unmoved.push({ key: k, buf });
    }
  }

  const nextOpen: Record<string, OpenFileBuffer> = {};
  const occupied = new Set<string>();
  const preservedDraftPaths: string[] = [];

  for (const item of moved) {
    const updatedName = item.target.split("/").pop() ?? item.target;
    nextOpen[item.target] = {
      ...item.buf,
      relPath: item.target,
      name: updatedName,
      saving: false
    };
    occupied.add(item.target);
  }

  for (const item of unmoved) {
    if (!nextOpen[item.key]) {
      nextOpen[item.key] = item.buf;
      occupied.add(item.key);
    } else if (item.buf.dirty) {
      const preservedKey = allocatePreservedDraftKey(item.key, occupied);
      occupied.add(preservedKey);
      const preservedName = preservedKey.split("/").pop() ?? preservedKey;
      nextOpen[preservedKey] = {
        ...item.buf,
        relPath: preservedKey,
        name: preservedName,
        savedContent: "",
        contentHash: undefined,
        dirty: true,
        saving: false
      };
      preservedDraftPaths.push(preservedKey);
    }
  }

  const nextActive = activeRelPath ? applyBatchRenamePairs(activeRelPath, pairs) : null;
  return { openFiles: nextOpen, activeRelPath: nextActive, preservedDraftPaths };
}

export function shiftOpenBuffersOnRename(
  openFiles: Record<string, OpenFileBuffer>,
  activeRelPath: string | null,
  oldRelPath: string,
  newRelPath: string
): {
  openFiles: Record<string, OpenFileBuffer>;
  activeRelPath: string | null;
  preservedDraftPaths: string[];
} {
  return shiftOpenBuffersBatch(openFiles, activeRelPath, [{ from: oldRelPath, to: newRelPath }]);
}

export function sameWorkspacePath(
  a: string | null | undefined,
  b: string | null | undefined,
  platform?: NodeJS.Platform
): boolean {
  const norm = (v: string | null | undefined) =>
    String(v ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  const na = norm(a);
  const nb = norm(b);
  if (!na || !nb) return false;
  return platform === "win32" ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

export function findFirstChapterRelPath(
  snapshot: WorkspaceSnapshot,
  bookId: string
): string | null {
  const files = flattenWorkspaceFiles(snapshot.tree).filter((f) => {
    if ((f.extension ?? "").toLowerCase() !== ".md") return false;
    if (snapshot.mode === "single-book" || bookId === ".") return true;
    return f.relPath.startsWith(`${bookId}/`);
  });
  if (files.length === 0) return null;
  const manuscriptPrefix =
    snapshot.mode === "single-book" || bookId === "."
      ? `${MANUSCRIPT_DIR_NAME}/`
      : `${bookId}/${MANUSCRIPT_DIR_NAME}/`;
  const chapter = files.find((f) => f.relPath.startsWith(manuscriptPrefix));
  return (chapter ?? files[0]).relPath;
}

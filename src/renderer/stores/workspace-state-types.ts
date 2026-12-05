import type { DocCreateCategory } from "../../shared/doc-templates";
import type {
  AppSettings,
  BookContextInfo,
  BookshelfBookEntry,
  BookshelfCatalogState,
  DraftRecoveryEntry,
  KbDocKind,
  ReferenceSourceKind,
  ThemeMode,
  WorkspaceChangeEvent,
  WorkspaceSearchMatch,
  WorkspaceSnapshot,
  WorkspaceViewState
} from "../../shared/types";

export {
  findFirstChapterRelPath,
  flattenWorkspaceFiles,
  getActiveFileNetWords,
  pickInitialBookId,
  resolveBookIdForRelPath,
  sameWorkspacePath,
  shiftOpenBuffersBatch,
  shiftOpenBuffersOnRename
} from "./workspace-path-helpers";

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

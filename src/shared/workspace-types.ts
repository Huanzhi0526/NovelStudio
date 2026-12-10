import type {
  AcpToolPermissionMode,
  AiChannelTarget,
  ApiConnectionConfig,
  CustomCliConfig,
  ExpansionGlobalPreferences,
  HarnessId,
  ProviderCustomConfig,
  ProviderPresetId
} from "./agent-types";
import type { BookExportTitleMode } from "./m5-types";
import type { BookContextInfo, ThemeMode, WorkspaceMode } from "./types";
import type { UpdateChannelMode } from "./updater-types";

export interface FileTreeNode {
  id: string;
  name: string;
  relPath: string;
  kind: "folder" | "file";
  extension?: string;
  bookId?: string;
  children?: FileTreeNode[];
}

export interface WorkspaceSnapshot {
  workspaceRoot: string;
  workspaceName: string;
  mode: WorkspaceMode;
  books: BookContextInfo[];
  tree: FileTreeNode[];
}

export type WorkspaceSearchCategory = "manuscript" | "outline" | "lore" | "other";

export interface WorkspaceSearchMatch {
  relPath: string;
  bookId?: string;
  category: WorkspaceSearchCategory;
  lineNumber: number;
  lineText: string;
  matchStart: number;
  matchEnd: number;
}

export interface RecentWorkspaceEntry {
  path: string;
  name: string;
  mode: WorkspaceMode;
  lastOpenedAt: string;
}

export interface BookshelfBookEntry {
  id: string;
  title: string;
  bookRoot: string;
  workspaceRoot: string;
  workspaceMode: WorkspaceMode;
  source: "primary-vault" | "standalone";
  wordCount: number;
  chapterCount: number;
  updatedAt: string;
  coverDataUrl?: string;
  coverPresetId?: string;
  coverColorIndex: number;
}

export const DEFAULT_COVER_PRESET_IDS = [
  "poster-01",
  "poster-02",
  "poster-03",
  "poster-04",
  "poster-05",
  "poster-06",
  "poster-07",
  "poster-08"
] as const;

export type DefaultCoverPresetId = (typeof DEFAULT_COVER_PRESET_IDS)[number];

export interface BookshelfCatalogState {
  primaryVaultPath: string | null;
  primaryVaultName: string | null;
  defaultVaultPath?: string;
  defaultVaultName?: string;
  books: BookshelfBookEntry[];
}

export interface DeleteBookshelfBookResult {
  deleted: boolean;
  trashedPath: string;
  catalog: BookshelfCatalogState;
}

export interface WorkspaceChangeEvent {
  type: "add" | "change" | "unlink" | "addDir" | "unlinkDir";
  relPath: string;
  workspaceRoot?: string;
}

export interface AppSettings {
  version: 1;
  settingsSchemaVersion?: number;
  theme: ThemeMode;
  primaryVaultPath?: string | null;
  lastWorkspacePath: string | null;
  recentWorkspaces: RecentWorkspaceEntry[];
  activeProviderId: ProviderPresetId;
  providerConfigs: Partial<Record<ProviderPresetId, ProviderCustomConfig>>;
  apiConnections?: ApiConnectionConfig[];
  activeHarnessId: HarnessId;
  assistantTarget?: AiChannelTarget;
  expansionTarget?: AiChannelTarget;
  assistantModelByChannel?: Record<string, string>;
  expansionModelByChannel?: Record<string, string>;
  customClis?: CustomCliConfig[];
  webSearchEnabled: boolean;
  acpToolPermissionMode?: AcpToolPermissionMode;
  autoCheckUpdates?: boolean;
  updateChannelMode?: UpdateChannelMode;
  customUpdateBaseUrl?: string;
  customMirrorPrefix?: string;
  autoSaveEnabled?: boolean;
  exportTitleMode?: BookExportTitleMode;
  expansionPrefs?: ExpansionGlobalPreferences;
  externalReferenceDbPath?: string | null;
  kbPriorityEnabled?: boolean;
  kbBookScopeMigrated?: boolean;
  kbMountsScopeMigrated?: boolean;
  kbConnectorsScopeMigrated?: boolean;
  standaloneBookPaths?: string[];
  assistantDefaultModeId?: string;
}

export interface DraftRecoveryEntry {
  workspaceRoot: string;
  relPath: string;
  baseContentHash?: string;
  content: string;
  updatedAt: string;
}

export interface WorkspaceViewState {
  anchor: number;
  head: number;
  scrollTop: number;
}

export interface WorkspaceSessionState {
  workspaceRoot: string;
  activeBookId: string | null;
  openRelPaths: string[];
  activeRelPath: string | null;
  viewStates: Record<string, WorkspaceViewState>;
  updatedAt: string;
}

export interface WindowCloseCheckPayload {
  requestId: string;
  reason: "close" | "quit";
}

export interface WorkspaceTemplateItem {
  id: string;
  name: string;
  source: "builtin" | "workspace" | "book";
  category?: "chapter" | "character" | "setting" | "outline" | "canvas" | "all";
  content: string;
  relPath?: string;
}

export interface ReadWorkspaceFileResult {
  relPath: string;
  name: string;
  extension: string;
  content: string;
  contentHash: string;
  workspaceRoot?: string;
  mtimeMs: number;
  size: number;
}

export interface WriteWorkspaceFileResult {
  relPath: string;
  contentHash: string;
  mtimeMs: number;
  size: number;
}

export interface RenameWorkspaceEntryResult {
  oldRelPath: string;
  newRelPath: string;
  scaffolded: boolean;
}

export interface NormalizeChapterItem {
  from: string;
  to: string;
}

export interface NormalizeChaptersResult {
  dirRelPath: string;
  renamed: NormalizeChapterItem[];
}

export interface WorkspaceRenamedPair {
  from: string;
  to: string;
}

export interface WorkspaceEntriesRenamedEvent {
  workspaceRoot: string;
  pairs: WorkspaceRenamedPair[];
}

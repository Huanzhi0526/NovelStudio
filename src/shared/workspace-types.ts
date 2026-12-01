import type {
  ExpansionGlobalPreferences,
  HarnessId,
  ProviderCustomConfig,
  ProviderPresetId
} from "./agent-types";
import type { BookContextInfo, ThemeMode, WorkspaceMode } from "./types";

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

export interface WorkspaceChangeEvent {
  type: "add" | "change" | "unlink" | "addDir" | "unlinkDir";
  relPath: string;
  workspaceRoot?: string;
}

export interface AppSettings {
  version: 1;
  theme: ThemeMode;
  lastWorkspacePath: string | null;
  recentWorkspaces: RecentWorkspaceEntry[];
  activeProviderId: ProviderPresetId;
  providerConfigs: Partial<Record<ProviderPresetId, ProviderCustomConfig>>;
  activeHarnessId: HarnessId;
  webSearchEnabled: boolean;
  autoCheckUpdates?: boolean;
  expansionPrefs?: ExpansionGlobalPreferences;
  externalReferenceDbPath?: string | null;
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

export type KbDocFormat = "md" | "txt" | "epub" | "docx" | "canvas";

export type KbDocKind = "note" | "long_work";

export interface KbMountConfig {
  id: string;
  name: string;
  rootPath: string;
  enabledByDefault: boolean;
  bookScopes: Record<string, boolean>;
  createdAt: string;
  lastSyncedAt?: string | null;
  lastError?: string | null;
}

export interface KbMountStatus extends KbMountConfig {
  effectiveEnabled: boolean;
  /** Per-book explicit override for the requested bookKey: true/false, or null when inheriting global default */
  currentBookOverride?: boolean | null;
  docCount: number;
  noteCount: number;
  longWorkCount: number;
  chunkCount: number;
  syncing: boolean;
}

export interface KbSyncProgressEvent {
  mountId: string;
  mountName: string;
  phase: "scanning" | "indexing" | "cleaning" | "done" | "error";
  processedFiles: number;
  totalFiles: number;
  currentFile?: string;
  message?: string;
}

export interface KbDocSummary {
  docId: string;
  mountId: string;
  mountName: string;
  relPath: string;
  folderPath: string;
  title: string;
  format: KbDocFormat;
  docKind: KbDocKind;
  charCount: number;
  paragraphCount: number;
  tags: string[];
  aliases: string[];
  headings: string[];
  updatedAt: string;
}

export interface KbFolderSummary {
  mountId: string;
  mountName: string;
  folderPath: string;
  docCount: number;
}

export interface KbTreeResult {
  mounts: KbMountStatus[];
  folders: KbFolderSummary[];
  docs: KbDocSummary[];
  totalDocs: number;
}

export interface KbSearchHit {
  hitId: string;
  docId: string;
  mountId: string;
  mountName: string;
  relPath: string;
  title: string;
  format: KbDocFormat;
  docKind: KbDocKind;
  chapterTitle?: string;
  paragraphStart: number;
  paragraphEnd: number;
  snippet: string;
  score: number;
  tags: string[];
}

export interface KbSearchResult {
  available: boolean;
  query: string;
  hits: KbSearchHit[];
  totalCount: number;
  activeMountCount: number;
  message?: string;
}

export interface KbReadDocResult {
  docId: string;
  mountId: string;
  mountName: string;
  relPath: string;
  title: string;
  format: KbDocFormat;
  docKind: KbDocKind;
  charCount: number;
  paragraphCount: number;
  tags: string[];
  aliases: string[];
  headings: string[];
  content: string;
  truncated: boolean;
  guidance?: string;
  docSha256?: string;
}

export interface KbParagraphItem {
  ordinal: number;
  chapterTitle?: string;
  text: string;
}

export interface KbReadRangeResult {
  docId: string;
  mountId: string;
  mountName: string;
  relPath: string;
  title: string;
  docKind: KbDocKind;
  paragraphs: KbParagraphItem[];
  startOrdinal: number;
  endOrdinal: number;
  totalParagraphs: number;
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
  docSha256?: string;
}

export interface KbCitation {
  docId: string;
  mountId: string;
  mountName: string;
  relPath: string;
  title: string;
  docKind: KbDocKind;
  snippet: string;
  paragraphStart: number;
  paragraphEnd: number;
  source?: "auto_retrieved" | "tool_read";
  docSha256?: string;
}

export interface KbOverview {
  mounts: KbMountStatus[];
  totalDocs: number;
  totalNotes: number;
  totalLongWorks: number;
  activeMountCount: number;
}

export interface KbPickMountResult {
  canceled: boolean;
  mount?: KbMountStatus;
  overview: KbOverview;
}

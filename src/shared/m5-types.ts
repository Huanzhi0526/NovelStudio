export type ReferenceSourceKind = "local" | "external";

export interface ReferenceWorkInfo {
  workId: string;
  title: string;
  author: string;
  sourceFormat: "txt" | "epub" | "md" | "sqlite";
  chapterCount: number;
  paragraphCount: number;
  createdAt: string;
  source: ReferenceSourceKind;
}

export interface ReferenceSearchHit {
  hitId: string;
  source: ReferenceSourceKind;
  workId: string;
  workTitle: string;
  volumeId: string;
  volumeTitle: string;
  chapterTitle: string;
  startOrdinal: number;
  endOrdinal: number;
  snippet: string;
  score: number;
  category?: string;
  cardId?: string;
}

export interface ReferenceSearchResult {
  available: boolean;
  jobId: string;
  query: string;
  hits: ReferenceSearchHit[];
  totalCount: number;
  message?: string;
}

export interface ReferenceParagraphItem {
  ordinal: number;
  chapterTitle?: string;
  text: string;
}

export interface ReferenceReadRangeResult {
  workId: string;
  workTitle: string;
  volumeId: string;
  volumeTitle: string;
  paragraphs: ReferenceParagraphItem[];
  startOrdinal: number;
  endOrdinal: number;
  totalParagraphs: number;
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
  source: ReferenceSourceKind;
}

export interface ReferenceShelfOverview {
  works: ReferenceWorkInfo[];
  externalDbPath: string | null;
  externalWorksCount: number;
  externalDbError?: string;
}

export interface ReferenceImportDialogResult {
  canceled: boolean;
  imported: ReferenceWorkInfo[];
  overview: ReferenceShelfOverview;
}

export interface ReferencePickExternalDbResult {
  canceled: boolean;
  overview: ReferenceShelfOverview;
}

export type TimeMachineTrigger =
  | "auto_interval"
  | "blur"
  | "save"
  | "before_restore"
  | "ai_before_write"
  | "manual";

export interface TimeMachineSnapshotMeta {
  id: string;
  relPath: string;
  contentHash: string;
  wordCount: number;
  trigger: TimeMachineTrigger;
  createdAt: string;
}

export interface TimeMachineSnapshotDetail extends TimeMachineSnapshotMeta {
  content: string;
}

export interface TimeMachineRestoreResult {
  snapshot: TimeMachineSnapshotDetail;
  backupSnapshot: TimeMachineSnapshotMeta | null;
  restoredContent: string;
  relPath: string;
  contentHash?: string;
}

export type BookExportFormat = "txt" | "epub" | "docx";

export type BookExportTitleMode = "smart_dedupe" | "filename_strip_h1" | "body_only";

export interface BookVolumeChoice {
  name: string;
  relPath: string;
  chapterCount: number;
}

export interface BookExportRequest {
  bookId?: string;
  bookRoot: string;
  bookTitle: string;
  author?: string;
  format: BookExportFormat;
  volumeNames?: string[];
  outputPath?: string;
  titleMode?: BookExportTitleMode;
}

export interface BookExportPreviewChapter {
  relPath: string;
  bookRelPath: string;
  volumeTitle: string;
  title: string;
  wordCount: number;
  hasLeadingH1: boolean;
}

export interface BookExportPreviewResult {
  volumeCount: number;
  chapterCount: number;
  wordCount: number;
  chapters: BookExportPreviewChapter[];
}

export interface BookExportResult {
  outputPath: string;
  format: BookExportFormat;
  volumeCount: number;
  chapterCount: number;
  wordCount: number;
  canceled?: boolean;
}

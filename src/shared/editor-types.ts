import type { MaterialKind, ResolvedMaterial } from "./types";

export type BookNoteKind = MaterialKind | "chapter" | "memory" | "log" | "other";

export interface BookNoteIndexItem {
  relPath: string;
  bookRelPath: string;
  name: string;
  title: string;
  kind: BookNoteKind;
  aliases: string[];
  summary: string;
  outgoingLinks: string[];
}

export interface EntityDictionaryItem {
  term: string;
  relPath: string;
  bookRelPath: string;
  title: string;
  kind: MaterialKind;
  summary: string;
  aliases: string[];
}

export interface BacklinkHit {
  sourceRelPath: string;
  sourceTitle: string;
  lineNumber: number;
  snippet: string;
  source?: "wikilink" | "auto";
}

export interface OutgoingLinkHit {
  targetRelPath: string;
  targetBookRelPath: string;
  targetTitle: string;
  targetKind: BookNoteKind;
  term: string;
  lineNumber: number;
  snippet: string;
  source: "wikilink" | "auto";
}

export interface BookIndexData {
  bookId: string;
  notes: BookNoteIndexItem[];
  entities: EntityDictionaryItem[];
  backlinksByTarget: Record<string, BacklinkHit[]>;
  outgoingBySource?: Record<string, OutgoingLinkHit[]>;
}

export interface BookWritingStats {
  bookId: string;
  totalManuscriptWords: number;
  todayDelta: number;
  dailyWordGoal: number;
  progressPercent: number;
  date: string;
}

export type ExpansionTargetLength = "default" | "short" | "medium" | "long";

export interface ExpansionPromptMaterial {
  type: string;
  title: string;
  text: string;
}

export interface ExpansionGenerateRequest {
  requestId: string;
  bookId?: string;
  bookRoot?: string;
  workTitle?: string;
  chapterTitle: string;
  chapterRelPath?: string;
  chapterText: string;
  from: number;
  to: number;
  prompt: string;
  promptOverride?: string;
  extraInstruction?: string;
  stylePrompt?: string;
  targetLength?: ExpansionTargetLength;
  useMaterials: boolean;
  cleanBefore: string;
  cleanAfter: string;
  materials: ExpansionPromptMaterial[];
  /** Optional KB craft-card doc IDs resolved and scope-checked in main process */
  kbCardDocIds?: string[];
}

export interface ExpansionGenerateResponse {
  requestId: string;
  text: string;
  model?: string;
  provider?: string;
}

export interface ResolveExpansionMaterialsPayload {
  bookRoot: string;
  prompt: string;
  before: string;
  after: string;
  maxTotalChars?: number;
  maxNoteChars?: number;
  maxNotes?: number;
}

export interface ExpansionResolvedMaterialsResult {
  materials: ResolvedMaterial[];
}

export interface SelectionAttachment {
  id: string;
  relPath: string;
  startLine: number;
  endLine: number;
  text: string;
}

export interface SelectionQuickAction {
  id: string;
  label: string;
  prompt: string;
}

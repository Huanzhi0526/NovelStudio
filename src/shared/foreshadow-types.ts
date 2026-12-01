export type ForeshadowStatus = "open" | "resolved";

export interface ForeshadowItem {
  id: string;
  relPath: string;
  anchorText: string;
  contextBefore: string;
  contextAfter: string;
  note: string;
  status: ForeshadowStatus;
  resolvedRelPath?: string;
  createdAt: string;
  updatedAt: string;
}

export interface BookForeshadowStore {
  version: 1;
  updatedAt: string;
  items: ForeshadowItem[];
}

export interface ForeshadowUpsertInput {
  id?: string;
  relPath: string;
  anchorText: string;
  contextBefore?: string;
  contextAfter?: string;
  note?: string;
  status?: ForeshadowStatus;
  resolvedRelPath?: string;
}

export interface ForeshadowChangedEvent {
  bookRoot: string;
  bookId?: string;
  store: BookForeshadowStore;
}

import { randomUUID } from "node:crypto";
import { existsSync, realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { CARDS_CONFIG_FILENAME } from "../../shared/brand";
import {
  isBookCardColor,
  normalizeCardColor,
  type BookCard,
  type BookCardColor,
  type BookCardCollection,
  type BookCardUpsertInput,
  type FileWriteSnapshot,
  type WorkspaceRenamedPair
} from "../../shared/types";
import {
  isStrictlyInside,
  parseJsonConfigFile,
  resolveBookConfigFile,
  SandboxError,
  writeBookConfigJson
} from "./book-sandbox-fs";
import {
  assertValidString,
  CARDS_REL_PATH,
  createEmptyCardCollection,
  MAX_CARD_CONTENT_CHARS,
  MAX_CARD_TITLE_CHARS,
  MAX_CARDS,
  MAX_DIRECT_EXPORT_MD_CHARS,
  resolveRealBookDir,
  sanitizeCardTags,
  validateCardCollection,
  validateCardOrigin
} from "./card-validator";
import { normalizeRenamePairs, rewriteBookRelPath } from "./path-remapper";
import { type ExportBookCardToMdOptions, exportBookCardToMarkdown } from "./card-markdown-export";

export {
  CARDS_REL_PATH,
  createEmptyCardCollection,
  type ExportBookCardToMdOptions,
  exportBookCardToMarkdown,
  MAX_CARD_CONTENT_CHARS,
  MAX_CARD_TITLE_CHARS,
  MAX_CARDS,
  MAX_DIRECT_EXPORT_MD_CHARS,
  validateCardCollection
};

export function readBookCards(bookRoot: string): BookCardCollection {
  const realBookRoot = resolveRealBookDir(bookRoot);
  const targetAbs = resolveBookConfigFile(realBookRoot, CARDS_CONFIG_FILENAME);
  if (!existsSync(targetAbs)) {
    return createEmptyCardCollection();
  }
  if (!statSync(targetAbs).isFile()) {
    throw new SandboxError("NOT_A_FILE", `目标路径不是文件: ${CARDS_REL_PATH}`);
  }
  const realTarget = realpathSync(targetAbs);
  if (!isStrictlyInside(realBookRoot, realTarget)) {
    throw new SandboxError("PATH_TRAVERSAL", "cards.json 路径越界");
  }
  return validateCardCollection(parseJsonConfigFile(realTarget, CARDS_CONFIG_FILENAME));
}

export function listBookCards(bookRoot: string): BookCardCollection {
  return readBookCards(bookRoot);
}

export function writeBookCards(
  bookRoot: string,
  collection: unknown
): { collection: BookCardCollection; snapshot: FileWriteSnapshot } {
  const realBookRoot = resolveRealBookDir(bookRoot);
  const validated = validateCardCollection(collection);
  const snapshot = writeBookConfigJson(
    realBookRoot,
    CARDS_CONFIG_FILENAME,
    CARDS_REL_PATH,
    validated
  );
  return { collection: validated, snapshot };
}

export function upsertBookCard(
  bookRoot: string,
  input: BookCardUpsertInput
): { collection: BookCardCollection; card: BookCard; snapshot: FileWriteSnapshot } {
  const realBookRoot = resolveRealBookDir(bookRoot);
  const current = readBookCards(realBookRoot);
  const now = new Date().toISOString();

  const cleanInputId = typeof input.id === "string" && input.id.trim() ? input.id.trim() : undefined;
  const existingIdx = cleanInputId ? current.cards.findIndex((c) => c.id === cleanInputId) : -1;
  const existing = existingIdx >= 0 ? current.cards[existingIdx] : undefined;

  const title = assertValidString(input.title, "title").trim().slice(0, MAX_CARD_TITLE_CHARS);
  const content =
    input.content !== undefined
      ? assertValidString(input.content, "content", true).slice(0, MAX_CARD_CONTENT_CHARS)
      : (existing?.content ?? "");
  const color: BookCardColor =
    input.color !== undefined
      ? isBookCardColor(input.color)
        ? input.color
        : normalizeCardColor(input.color)
      : (existing?.color ?? "yellow");
  const tags =
    input.tags !== undefined ? sanitizeCardTags(input.tags, "tags") : [...(existing?.tags ?? [])];
  const pinnedTop =
    input.pinnedTop !== undefined ? Boolean(input.pinnedTop) : existing?.pinnedTop;
  const origin =
    input.origin !== undefined
      ? validateCardOrigin(input.origin, "origin")
      : (existing?.origin ?? { kind: "manual" });

  const card: BookCard = {
    id: existing?.id ?? (cleanInputId || `card-${randomUUID().slice(0, 8)}`),
    title,
    content,
    color,
    tags,
    ...(pinnedTop !== undefined ? { pinnedTop } : {}),
    origin,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now
  };

  const nextCards = [...current.cards];
  if (existingIdx >= 0) {
    nextCards[existingIdx] = card;
  } else {
    nextCards.unshift(card);
  }

  const nextCollection = validateCardCollection({
    version: 1,
    updatedAt: now,
    cards: nextCards
  });
  const snapshot = writeBookConfigJson(
    realBookRoot,
    CARDS_CONFIG_FILENAME,
    CARDS_REL_PATH,
    nextCollection
  );
  return { collection: nextCollection, card, snapshot };
}

export function deleteBookCard(
  bookRoot: string,
  id: string
): { collection: BookCardCollection; deleted: boolean; snapshot?: FileWriteSnapshot } {
  const realBookRoot = resolveRealBookDir(bookRoot);
  const current = readBookCards(realBookRoot);
  const cleanId = typeof id === "string" ? id.trim() : "";
  const nextCards = current.cards.filter((c) => c.id !== cleanId);
  if (nextCards.length === current.cards.length) {
    return { collection: current, deleted: false };
  }

  const nextCollection = validateCardCollection({
    version: 1,
    updatedAt: new Date().toISOString(),
    cards: nextCards
  });
  const snapshot = writeBookConfigJson(
    realBookRoot,
    CARDS_CONFIG_FILENAME,
    CARDS_REL_PATH,
    nextCollection
  );
  return { collection: nextCollection, deleted: true, snapshot };
}

export function remapCardOriginPaths(
  collection: BookCardCollection,
  pairs: readonly WorkspaceRenamedPair[],
  options?: { caseInsensitive?: boolean }
): { collection: BookCardCollection; changed: boolean } {
  const caseInsensitive = options?.caseInsensitive ?? process.platform === "win32";
  const normalizedPairs = normalizeRenamePairs(pairs);
  if (normalizedPairs.length === 0 || collection.cards.length === 0) {
    return { collection, changed: false };
  }

  let changed = false;
  const next: BookCardCollection = structuredClone(collection);
  for (const card of next.cards) {
    if (card.origin.kind === "doc-excerpt" || card.origin.kind === "doc-whole") {
      const res = rewriteBookRelPath(card.origin.relPath, normalizedPairs, caseInsensitive);
      if (res.changed) {
        card.origin.relPath = res.value;
        changed = true;
      }
    }
  }

  if (!changed) {
    return { collection, changed: false };
  }

  next.updatedAt = new Date().toISOString();
  return { collection: validateCardCollection(next), changed: true };
}

/**
 * Atomically updates `.novel-studio/cards.json` inside `bookRoot` when files or directories
 * are renamed or batch-normalized, preserving schema invariants and symlink boundaries.
 */
export function syncBookCardLinks(
  bookRoot: string,
  pairs: readonly WorkspaceRenamedPair[]
): { changed: boolean; collection?: BookCardCollection } {
  if (pairs.length === 0) return { changed: false };
  const resolved = resolve(bookRoot);
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
    return { changed: false };
  }
  const realBookRoot = realpathSync(resolved);
  const cardsAbs = resolveBookConfigFile(realBookRoot, CARDS_CONFIG_FILENAME);
  if (!existsSync(cardsAbs) || !statSync(cardsAbs).isFile()) {
    return { changed: false };
  }

  const current = readBookCards(realBookRoot);
  const { collection: updated, changed } = remapCardOriginPaths(current, pairs);
  if (!changed) {
    return { changed: false };
  }

  writeBookConfigJson(realBookRoot, CARDS_CONFIG_FILENAME, CARDS_REL_PATH, updated);
  return { changed: true, collection: updated };
}

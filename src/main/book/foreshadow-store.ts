import { randomUUID } from "node:crypto";
import { existsSync, realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { BOOK_CONFIG_DIR, FORESHADOWS_CONFIG_FILENAME } from "../../shared/brand";
import type {
  BookForeshadowStore,
  ForeshadowItem,
  ForeshadowStatus,
  ForeshadowUpsertInput,
  WorkspaceRenamedPair
} from "../../shared/types";
import { BookConfigValidationError, validateLinkedRelPath } from "./book-config-schema";
import {
  isStrictlyInside,
  parseJsonConfigFile,
  resolveBookConfigFile,
  SandboxError,
  writeBookConfigJson
} from "./book-sandbox-fs";

const FORESHADOWS_REL_PATH = `${BOOK_CONFIG_DIR}/${FORESHADOWS_CONFIG_FILENAME}`;
const MAX_FORESHADOW_ITEMS = 2_000;
const MAX_ANCHOR_CHARS = 500;
const MAX_NOTE_CHARS = 2_000;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function assertValidString(value: unknown, field: string, allowEmpty = false): string {
  if (typeof value !== "string" || value.includes("\0") || (!allowEmpty && !value.trim())) {
    throw new BookConfigValidationError(
      "INVALID_FORESHADOW_SCHEMA",
      `${field} must be a ${allowEmpty ? "valid" : "non-empty"} string`
    );
  }
  return value;
}

function resolveRealBookDir(bookRoot: string): string {
  const resolved = resolve(bookRoot);
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
    throw new SandboxError("BOOK_NOT_FOUND", `作品目录不存在: ${bookRoot}`);
  }
  return realpathSync(resolved);
}

function normalizeBookRel(raw: string): string {
  return raw
    .replace(/\\/g, "/")
    .split("/")
    .filter(Boolean)
    .join("/");
}

function matchAndRewrite(current: string, fromNorm: string, toNorm: string): string | null {
  if (current === fromNorm) return toNorm;
  if (current.startsWith(`${fromNorm}/`)) {
    return `${toNorm}${current.slice(fromNorm.length)}`;
  }
  return null;
}

export function createEmptyForeshadowStore(nowIso = new Date().toISOString()): BookForeshadowStore {
  return {
    version: 1,
    updatedAt: nowIso,
    items: []
  };
}

function validateForeshadowItem(raw: unknown, idx: number): ForeshadowItem {
  if (!isPlainRecord(raw)) {
    throw new BookConfigValidationError(
      "INVALID_FORESHADOW_SCHEMA",
      `foreshadows.items[${idx}] must be an object`
    );
  }
  const status = raw.status;
  if (status !== "open" && status !== "resolved") {
    throw new BookConfigValidationError(
      "INVALID_FORESHADOW_SCHEMA",
      `foreshadows.items[${idx}].status must be 'open' or 'resolved'`
    );
  }
  const resolvedRelPath =
    raw.resolvedRelPath !== undefined && raw.resolvedRelPath !== ""
      ? validateLinkedRelPath(raw.resolvedRelPath, `foreshadows.items[${idx}].resolvedRelPath`)
      : undefined;

  return {
    id: assertValidString(raw.id, `items[${idx}].id`),
    relPath: validateLinkedRelPath(raw.relPath, `items[${idx}].relPath`),
    anchorText: assertValidString(raw.anchorText, `items[${idx}].anchorText`),
    contextBefore:
      raw.contextBefore === undefined
        ? ""
        : assertValidString(raw.contextBefore, `items[${idx}].contextBefore`, true),
    contextAfter:
      raw.contextAfter === undefined
        ? ""
        : assertValidString(raw.contextAfter, `items[${idx}].contextAfter`, true),
    note: raw.note === undefined ? "" : assertValidString(raw.note, `items[${idx}].note`, true),
    status,
    ...(resolvedRelPath ? { resolvedRelPath } : {}),
    createdAt: assertValidString(raw.createdAt, `items[${idx}].createdAt`),
    updatedAt: assertValidString(raw.updatedAt, `items[${idx}].updatedAt`)
  };
}

export function validateForeshadowStore(input: unknown): BookForeshadowStore {
  if (!isPlainRecord(input)) {
    throw new BookConfigValidationError(
      "INVALID_FORESHADOW_SCHEMA",
      "foreshadows.json root must be an object"
    );
  }
  if (input.version !== 1) {
    throw new BookConfigValidationError(
      "INVALID_FORESHADOW_SCHEMA",
      "foreshadows.json version must be 1"
    );
  }
  const updatedAt = assertValidString(input.updatedAt, "updatedAt");
  if (!Array.isArray(input.items) || input.items.length > MAX_FORESHADOW_ITEMS) {
    throw new BookConfigValidationError(
      "INVALID_FORESHADOW_SCHEMA",
      `foreshadows.json items must be an array with at most ${MAX_FORESHADOW_ITEMS} items`
    );
  }
  return {
    version: 1,
    updatedAt,
    items: input.items.map((item, idx) => validateForeshadowItem(item, idx))
  };
}

export function readBookForeshadows(bookRoot: string): BookForeshadowStore {
  const realBookRoot = resolveRealBookDir(bookRoot);
  const targetAbs = resolveBookConfigFile(realBookRoot, FORESHADOWS_CONFIG_FILENAME);
  if (!existsSync(targetAbs)) {
    return createEmptyForeshadowStore();
  }
  if (!statSync(targetAbs).isFile()) {
    throw new SandboxError("NOT_A_FILE", `目标路径不是文件: ${FORESHADOWS_REL_PATH}`);
  }
  const realTarget = realpathSync(targetAbs);
  if (!isStrictlyInside(realBookRoot, realTarget)) {
    throw new SandboxError("PATH_TRAVERSAL", "foreshadows.json 路径越界");
  }
  return validateForeshadowStore(parseJsonConfigFile(realTarget, FORESHADOWS_CONFIG_FILENAME));
}

export function upsertBookForeshadow(
  bookRoot: string,
  input: ForeshadowUpsertInput
): { store: BookForeshadowStore; item: ForeshadowItem } {
  const realBookRoot = resolveRealBookDir(bookRoot);
  const current = readBookForeshadows(realBookRoot);
  const now = new Date().toISOString();

  const relPath = validateLinkedRelPath(input.relPath, "relPath");
  const anchorText = assertValidString(input.anchorText, "anchorText").trim().slice(0, MAX_ANCHOR_CHARS);
  const contextBefore =
    input.contextBefore !== undefined
      ? assertValidString(input.contextBefore, "contextBefore", true).slice(-24)
      : "";
  const contextAfter =
    input.contextAfter !== undefined
      ? assertValidString(input.contextAfter, "contextAfter", true).slice(0, 24)
      : "";
  const note =
    input.note !== undefined
      ? assertValidString(input.note, "note", true).trim().slice(0, MAX_NOTE_CHARS)
      : "";

  const existingIdx = input.id
    ? current.items.findIndex((it) => it.id === input.id)
    : -1;
  const existing = existingIdx >= 0 ? current.items[existingIdx] : undefined;
  const nextStatus: ForeshadowStatus = input.status ?? existing?.status ?? "open";
  const resolvedRelPath =
    nextStatus === "resolved" && input.resolvedRelPath?.trim()
      ? validateLinkedRelPath(input.resolvedRelPath, "resolvedRelPath")
      : nextStatus === "resolved"
        ? existing?.resolvedRelPath
        : undefined;

  const item: ForeshadowItem = {
    id: existing?.id ?? (input.id?.trim() || `fs-${randomUUID().slice(0, 8)}`),
    relPath,
    anchorText,
    contextBefore,
    contextAfter,
    note,
    status: nextStatus,
    ...(resolvedRelPath ? { resolvedRelPath } : {}),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now
  };

  const nextItems = [...current.items];
  if (existingIdx >= 0) {
    nextItems[existingIdx] = item;
  } else {
    nextItems.unshift(item);
  }

  const nextStore = validateForeshadowStore({
    version: 1,
    updatedAt: now,
    items: nextItems
  });
  writeBookConfigJson(realBookRoot, FORESHADOWS_CONFIG_FILENAME, FORESHADOWS_REL_PATH, nextStore);
  return { store: nextStore, item };
}

export function toggleBookForeshadowStatus(
  bookRoot: string,
  id: string,
  status: ForeshadowStatus,
  resolvedRelPath?: string
): { store: BookForeshadowStore; item: ForeshadowItem } {
  const realBookRoot = resolveRealBookDir(bookRoot);
  const current = readBookForeshadows(realBookRoot);
  const idx = current.items.findIndex((it) => it.id === id);
  if (idx < 0) {
    throw new SandboxError("FORESHADOW_NOT_FOUND", `找不到指定伏笔记录: ${id}`);
  }
  const now = new Date().toISOString();
  const prev = current.items[idx];
  const nextResolvedRel =
    status === "resolved"
      ? resolvedRelPath?.trim()
        ? validateLinkedRelPath(resolvedRelPath, "resolvedRelPath")
        : prev.resolvedRelPath
      : undefined;

  const updatedItem: ForeshadowItem = {
    ...prev,
    status,
    updatedAt: now
  };
  if (nextResolvedRel) {
    updatedItem.resolvedRelPath = nextResolvedRel;
  } else {
    delete updatedItem.resolvedRelPath;
  }

  const nextItems = [...current.items];
  nextItems[idx] = updatedItem;

  const nextStore = validateForeshadowStore({
    version: 1,
    updatedAt: now,
    items: nextItems
  });
  writeBookConfigJson(realBookRoot, FORESHADOWS_CONFIG_FILENAME, FORESHADOWS_REL_PATH, nextStore);
  return { store: nextStore, item: updatedItem };
}

export function deleteBookForeshadow(
  bookRoot: string,
  id: string
): { store: BookForeshadowStore; deleted: boolean } {
  const realBookRoot = resolveRealBookDir(bookRoot);
  const current = readBookForeshadows(realBookRoot);
  const nextItems = current.items.filter((it) => it.id !== id);
  if (nextItems.length === current.items.length) {
    return { store: current, deleted: false };
  }
  const nextStore = validateForeshadowStore({
    version: 1,
    updatedAt: new Date().toISOString(),
    items: nextItems
  });
  writeBookConfigJson(realBookRoot, FORESHADOWS_CONFIG_FILENAME, FORESHADOWS_REL_PATH, nextStore);
  return { store: nextStore, deleted: true };
}

/**
 * Remaps `relPath` and `resolvedRelPath` across all foreshadow items using two-phase sentinel
 * staging so simultaneous swap renames (e.g. A <-> B) never collide.
 */
export function remapForeshadowPaths(
  store: BookForeshadowStore,
  pairs: readonly WorkspaceRenamedPair[]
): { store: BookForeshadowStore; changed: boolean } {
  const normalizedPairs = pairs
    .map((p) => ({
      from: normalizeBookRel(p.from),
      to: normalizeBookRel(p.to)
    }))
    .filter((p) => p.from && p.to && p.from !== p.to);

  if (normalizedPairs.length === 0 || store.items.length === 0) {
    return { store, changed: false };
  }

  const sortedPairs = [...normalizedPairs].sort((a, b) => b.from.length - a.from.length);
  const sentinelPrefix = `__ns_foreshadow_sync_${randomUUID()}__`;
  const phase2Map = new Map<string, string>();

  const rewritePath = (rawPath: string | undefined): string | undefined => {
    if (!rawPath) return rawPath;
    const norm = normalizeBookRel(rawPath);

    let staged = norm;
    let matched = false;
    for (let i = 0; i < sortedPairs.length; i++) {
      const p = sortedPairs[i];
      const hit = matchAndRewrite(norm, p.from, `${sentinelPrefix}${i}`);
      if (hit !== null) {
        staged = hit;
        phase2Map.set(`${sentinelPrefix}${i}`, p.to);
        matched = true;
        break;
      }
    }
    if (!matched) return rawPath;

    for (const [sentinel, finalTarget] of phase2Map.entries()) {
      const resolved = matchAndRewrite(staged, sentinel, finalTarget);
      if (resolved !== null) {
        return resolved;
      }
    }
    return rawPath;
  };

  let changed = false;
  const next: BookForeshadowStore = structuredClone(store);

  for (const item of next.items) {
    const updatedRel = rewritePath(item.relPath);
    if (updatedRel && updatedRel !== item.relPath) {
      item.relPath = updatedRel;
      changed = true;
    }
    if (item.resolvedRelPath) {
      const updatedResolved = rewritePath(item.resolvedRelPath);
      if (updatedResolved && updatedResolved !== item.resolvedRelPath) {
        item.resolvedRelPath = updatedResolved;
        changed = true;
      }
    }
  }

  if (!changed) {
    return { store, changed: false };
  }

  next.updatedAt = new Date().toISOString();
  return { store: validateForeshadowStore(next), changed: true };
}

/**
 * Atomically updates `.novel-studio/foreshadows.json` inside `bookRoot` when chapters or directories
 * are renamed or batch-normalized, preserving schema invariants and symlink boundaries.
 */
export function syncBookForeshadowLinks(
  bookRoot: string,
  pairs: readonly WorkspaceRenamedPair[]
): { changed: boolean; store?: BookForeshadowStore } {
  if (pairs.length === 0) return { changed: false };
  const resolved = resolve(bookRoot);
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
    return { changed: false };
  }
  const realBookRoot = realpathSync(resolved);
  const foreshadowAbs = resolveBookConfigFile(realBookRoot, FORESHADOWS_CONFIG_FILENAME);
  if (!existsSync(foreshadowAbs) || !statSync(foreshadowAbs).isFile()) {
    return { changed: false };
  }

  const current = readBookForeshadows(realBookRoot);
  const { store: updated, changed } = remapForeshadowPaths(current, pairs);
  if (!changed) {
    return { changed: false };
  }

  writeBookConfigJson(realBookRoot, FORESHADOWS_CONFIG_FILENAME, FORESHADOWS_REL_PATH, updated);
  return { changed: true, store: updated };
}

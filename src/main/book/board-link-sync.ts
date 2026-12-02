import { randomUUID } from "node:crypto";
import { existsSync, realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { BOARD_CONFIG_FILENAME, BOOK_CONFIG_DIR } from "../../shared/brand";
import type { BookVisualBoard, BookVisualBoardV2, WorkspaceRenamedPair } from "../../shared/types";
import { validateBoard } from "./book-config-schema";
import {
  parseJsonConfigFile,
  resolveBookConfigFile,
  writeBookConfigJson
} from "./book-sandbox-fs";
import { syncBookCardLinks } from "./card-store";
import { VaultBookAdapter } from "./vault-book-adapter";

const BOARD_REL_PATH = `${BOOK_CONFIG_DIR}/${BOARD_CONFIG_FILENAME}`;

function normalizeBookRel(raw: string): string {
  return raw
    .replace(/\\/g, "/")
    .split("/")
    .filter(Boolean)
    .join("/");
}

function matchAndRewrite(
  current: string,
  fromNorm: string,
  toNorm: string
): string | null {
  if (current === fromNorm) return toNorm;
  if (current.startsWith(`${fromNorm}/`)) {
    return `${toNorm}${current.slice(fromNorm.length)}`;
  }
  return null;
}

/**
 * Remaps `linkedRelPath` references on legacy v2 boards; v3 boards store card links
 * in `.novel-studio/cards.json` (synced via `syncBookCardLinks`), so v3 boards are unchanged.
 */
export function remapBoardLinkedPaths(
  board: BookVisualBoard | BookVisualBoardV2,
  pairs: readonly WorkspaceRenamedPair[]
): { board: BookVisualBoard | BookVisualBoardV2; changed: boolean } {
  if (board.version === 3) {
    return { board, changed: false };
  }

  const normalizedPairs = pairs
    .map((p) => ({
      from: normalizeBookRel(p.from),
      to: normalizeBookRel(p.to)
    }))
    .filter((p) => p.from && p.to && p.from !== p.to);

  if (normalizedPairs.length === 0) {
    return { board, changed: false };
  }

  const sortedPairs = [...normalizedPairs].sort((a, b) => b.from.length - a.from.length);
  const sentinelPrefix = `__ns_board_sync_${randomUUID()}__`;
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
  const next: BookVisualBoardV2 = structuredClone(board);

  for (const page of next.pages) {
    for (const node of page.nodes) {
      if (!node.linkedRelPath) continue;
      const updated = rewritePath(node.linkedRelPath);
      if (updated && updated !== node.linkedRelPath) {
        node.linkedRelPath = updated;
        changed = true;
      }
    }
  }

  for (const card of next.scratchpad) {
    if (!card.linkedRelPath) continue;
    const updated = rewritePath(card.linkedRelPath);
    if (updated && updated !== card.linkedRelPath) {
      card.linkedRelPath = updated;
      changed = true;
    }
  }

  if (!changed) {
    return { board, changed: false };
  }

  next.updatedAt = new Date().toISOString();
  return { board: validateBoard(next), changed: true };
}

/**
 * Ensures any legacy v1/v2 `board.json` is migrated to v3 + `cards.json` and syncs card links.
 * On v3 boards, `board.json` no longer holds file paths directly (cards.json holds them).
 */
export function syncBookBoardLinks(
  bookRoot: string,
  pairs: readonly WorkspaceRenamedPair[],
  options?: { syncCards?: boolean }
): { changed: boolean; board?: BookVisualBoard } {
  if (pairs.length === 0) return { changed: false };
  const resolved = resolve(bookRoot);
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
    return { changed: false };
  }
  const realBookRoot = realpathSync(resolved);
  const boardAbs = resolveBookConfigFile(realBookRoot, BOARD_CONFIG_FILENAME);
  if (!existsSync(boardAbs) || !statSync(boardAbs).isFile()) {
    return { changed: false };
  }

  const parsed = parseJsonConfigFile(realpathSync(boardAbs), BOARD_REL_PATH) as { version?: unknown };
  if (parsed && typeof parsed === "object" && (parsed.version === 1 || parsed.version === 2)) {
    const adapter = new VaultBookAdapter({ bookRoot: realBookRoot });
    const migrated = adapter.readBoard();
    if (options?.syncCards !== false) {
      syncBookCardLinks(realBookRoot, pairs);
    }
    return { changed: true, board: migrated };
  }

  const current = validateBoard(parsed);
  const { board: updated, changed } = remapBoardLinkedPaths(current, pairs);
  if (!changed || updated.version !== 3) {
    return { changed: false };
  }

  writeBookConfigJson(realBookRoot, BOARD_CONFIG_FILENAME, BOARD_REL_PATH, updated);
  return { changed: true, board: updated };
}

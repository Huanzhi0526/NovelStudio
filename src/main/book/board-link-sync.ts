import { randomUUID } from "node:crypto";
import { existsSync, realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { BOARD_CONFIG_FILENAME, BOOK_CONFIG_DIR } from "../../shared/brand";
import type { BookVisualBoard, WorkspaceRenamedPair } from "../../shared/types";
import { validateBoard } from "./book-config-schema";
import {
  parseJsonConfigFile,
  resolveBookConfigFile,
  writeBookConfigJson
} from "./book-sandbox-fs";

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
 * Remaps all `linkedRelPath` references inside a `BookVisualBoard` across storyline cards,
 * curve chart points, and custom outline tree nodes.
 * Uses two-phase sentinel staging so simultaneous swap renames (e.g. A <-> B) never collide.
 */
export function remapBoardLinkedPaths(
  board: BookVisualBoard,
  pairs: readonly WorkspaceRenamedPair[]
): { board: BookVisualBoard; changed: boolean } {
  const normalizedPairs = pairs
    .map((p) => ({
      from: normalizeBookRel(p.from),
      to: normalizeBookRel(p.to)
    }))
    .filter((p) => p.from && p.to && p.from !== p.to);

  if (normalizedPairs.length === 0) {
    return { board, changed: false };
  }

  // Sort longer prefixes first so nested folder rules match before shallower ancestors
  const sortedPairs = [...normalizedPairs].sort((a, b) => b.from.length - a.from.length);
  const sentinelPrefix = `__ns_board_sync_${randomUUID()}__`;
  const phase2Map = new Map<string, string>();

  const rewritePath = (rawPath: string | undefined): string | undefined => {
    if (!rawPath) return rawPath;
    const norm = normalizeBookRel(rawPath);

    // Phase 1: map from original path to unique temporary sentinel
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

    // Phase 2: resolve temporary sentinel to final target path
    for (const [sentinel, finalTarget] of phase2Map.entries()) {
      const resolved = matchAndRewrite(staged, sentinel, finalTarget);
      if (resolved !== null) {
        return resolved;
      }
    }
    return rawPath;
  };

  let changed = false;
  const next: BookVisualBoard = structuredClone(board);

  for (const card of next.storylineBoard.cards) {
    if (!card.linkedRelPath) continue;
    const updated = rewritePath(card.linkedRelPath);
    if (updated && updated !== card.linkedRelPath) {
      card.linkedRelPath = updated;
      changed = true;
    }
  }

  for (const series of next.curveChart.series) {
    for (const pt of series.points) {
      if (!pt.linkedRelPath) continue;
      const updated = rewritePath(pt.linkedRelPath);
      if (updated && updated !== pt.linkedRelPath) {
        pt.linkedRelPath = updated;
        changed = true;
      }
    }
  }

  for (const node of next.outlineTree.nodes) {
    if (!node.linkedRelPath) continue;
    const updated = rewritePath(node.linkedRelPath);
    if (updated && updated !== node.linkedRelPath) {
      node.linkedRelPath = updated;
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
 * Atomically updates `.novel-studio/board.json` inside `bookRoot` when chapters or directories
 * are renamed or batch-normalized, preserving schema invariants and symlink boundaries.
 */
export function syncBookBoardLinks(
  bookRoot: string,
  pairs: readonly WorkspaceRenamedPair[]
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

  const parsed = parseJsonConfigFile(realpathSync(boardAbs), BOARD_REL_PATH);
  const current = validateBoard(parsed);
  const { board: updated, changed } = remapBoardLinkedPaths(current, pairs);
  if (!changed) {
    return { changed: false };
  }

  writeBookConfigJson(realBookRoot, BOARD_CONFIG_FILENAME, BOARD_REL_PATH, updated);
  return { changed: true, board: updated };
}

import { existsSync, realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { BOOK_CONFIG_DIR, CARDS_CONFIG_FILENAME } from "../../shared/brand";
import {
  isBookCardColor,
  type BookCard,
  type BookCardCollection,
  type BookCardOrigin
} from "../../shared/types";
import { BookConfigValidationError, validateLinkedRelPath } from "./book-config-schema";
import { SandboxError } from "./book-sandbox-fs";

export const CARDS_REL_PATH = `${BOOK_CONFIG_DIR}/${CARDS_CONFIG_FILENAME}`;
export const MAX_CARDS = 10_000;
export const MAX_CARD_TITLE_CHARS = 160;
export const MAX_CARD_CONTENT_CHARS = 100_000;
export const MAX_DIRECT_EXPORT_MD_CHARS = 500_000;
const MAX_ANCHOR_SNIPPET_CHARS = 500;
const MAX_CARD_TAGS = 20;
const MAX_TAG_CHARS = 40;
const MAX_NODE_IDS = 300;
const MAX_SPARKLINE_POINTS = 100;

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function assertValidString(value: unknown, field: string, allowEmpty = false): string {
  if (typeof value !== "string" || value.includes("\0") || (!allowEmpty && !value.trim())) {
    throw new BookConfigValidationError(
      "INVALID_CARD_SCHEMA",
      `${field} must be a ${allowEmpty ? "valid" : "non-empty"} string`
    );
  }
  return value;
}

export function resolveRealBookDir(bookRoot: string): string {
  const resolved = resolve(bookRoot);
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
    throw new SandboxError("BOOK_NOT_FOUND", `作品目录不存在: ${bookRoot}`);
  }
  return realpathSync(resolved);
}

export function sanitizeCardTags(raw: unknown, field: string): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw new BookConfigValidationError("INVALID_CARD_SCHEMA", `${field} must be an array`);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const tag = assertValidString(raw[i], `${field}[${i}]`).trim().slice(0, MAX_TAG_CHARS);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= MAX_CARD_TAGS) break;
  }
  return out;
}

export function validateCardOrigin(raw: unknown, field: string): BookCardOrigin {
  if (!isPlainRecord(raw)) {
    throw new BookConfigValidationError("INVALID_CARD_SCHEMA", `${field} must be an object`);
  }
  switch (raw.kind) {
    case "manual":
      return { kind: "manual" };
    case "doc-whole":
      return {
        kind: "doc-whole",
        relPath: validateLinkedRelPath(raw.relPath, `${field}.relPath`)
      };
    case "doc-excerpt": {
      const relPath = validateLinkedRelPath(raw.relPath, `${field}.relPath`);
      const anchorSnippet = assertValidString(raw.anchorSnippet, `${field}.anchorSnippet`, true).slice(
        0,
        MAX_ANCHOR_SNIPPET_CHARS
      );
      let createdAtLine: number | undefined;
      if (raw.createdAtLine !== undefined) {
        if (
          typeof raw.createdAtLine !== "number" ||
          !Number.isInteger(raw.createdAtLine) ||
          raw.createdAtLine < 1
        ) {
          throw new BookConfigValidationError(
            "INVALID_CARD_SCHEMA",
            `${field}.createdAtLine must be a positive integer`
          );
        }
        createdAtLine = raw.createdAtLine;
      }
      return {
        kind: "doc-excerpt",
        relPath,
        anchorSnippet,
        ...(createdAtLine !== undefined ? { createdAtLine } : {})
      };
    }
    case "storyline-export": {
      const pageId = assertValidString(raw.pageId, `${field}.pageId`).trim();
      const pageName = assertValidString(raw.pageName, `${field}.pageName`).trim();
      if (!Array.isArray(raw.nodeIds) || raw.nodeIds.length > MAX_NODE_IDS) {
        throw new BookConfigValidationError(
          "INVALID_CARD_SCHEMA",
          `${field}.nodeIds must be an array`
        );
      }
      const nodeIds = raw.nodeIds.map((nid, idx) =>
        assertValidString(nid, `${field}.nodeIds[${idx}]`).trim()
      );
      let sparklinePoints: Array<{ x: number; y: number }> | undefined;
      if (raw.sparklinePoints !== undefined) {
        if (!Array.isArray(raw.sparklinePoints) || raw.sparklinePoints.length > MAX_SPARKLINE_POINTS) {
          throw new BookConfigValidationError(
            "INVALID_CARD_SCHEMA",
            `${field}.sparklinePoints must be an array`
          );
        }
        sparklinePoints = raw.sparklinePoints.map((pt, idx) => {
          if (
            !isPlainRecord(pt) ||
            typeof pt.x !== "number" ||
            !Number.isFinite(pt.x) ||
            typeof pt.y !== "number" ||
            !Number.isFinite(pt.y)
          ) {
            throw new BookConfigValidationError(
              "INVALID_CARD_SCHEMA",
              `${field}.sparklinePoints[${idx}] must have finite x and y`
            );
          }
          return { x: pt.x, y: pt.y };
        });
      }
      return {
        kind: "storyline-export",
        pageId,
        pageName,
        nodeIds,
        ...(sparklinePoints ? { sparklinePoints } : {})
      };
    }
    default:
      throw new BookConfigValidationError(
        "INVALID_CARD_SCHEMA",
        `${field}.kind is invalid: ${String(raw.kind)}`
      );
  }
}

function validateCard(raw: unknown, idx: number): BookCard {
  if (!isPlainRecord(raw)) {
    throw new BookConfigValidationError("INVALID_CARD_SCHEMA", `cards[${idx}] must be an object`);
  }
  const id = assertValidString(raw.id, `cards[${idx}].id`).trim();
  const title = assertValidString(raw.title, `cards[${idx}].title`).trim().slice(0, MAX_CARD_TITLE_CHARS);
  const content =
    raw.content === undefined
      ? ""
      : assertValidString(raw.content, `cards[${idx}].content`, true).slice(0, MAX_CARD_CONTENT_CHARS);
  if (!isBookCardColor(raw.color)) {
    throw new BookConfigValidationError(
      "INVALID_CARD_SCHEMA",
      `cards[${idx}].color must be one of yellow/blue/green/pink/purple/gray`
    );
  }
  if (raw.pinnedTop !== undefined && typeof raw.pinnedTop !== "boolean") {
    throw new BookConfigValidationError("INVALID_CARD_SCHEMA", `cards[${idx}].pinnedTop must be boolean`);
  }
  const tags = sanitizeCardTags(raw.tags, `cards[${idx}].tags`);
  const origin = validateCardOrigin(raw.origin ?? { kind: "manual" }, `cards[${idx}].origin`);
  const createdAt = assertValidString(raw.createdAt, `cards[${idx}].createdAt`);
  const updatedAt = assertValidString(raw.updatedAt, `cards[${idx}].updatedAt`);

  return {
    id,
    title,
    content,
    color: raw.color,
    tags,
    ...(raw.pinnedTop !== undefined ? { pinnedTop: raw.pinnedTop } : {}),
    origin,
    createdAt,
    updatedAt
  };
}

export function createEmptyCardCollection(nowIso = new Date().toISOString()): BookCardCollection {
  return {
    version: 1,
    updatedAt: nowIso,
    cards: []
  };
}

export function validateCardCollection(input: unknown): BookCardCollection {
  if (!isPlainRecord(input)) {
    throw new BookConfigValidationError("INVALID_CARD_SCHEMA", "cards.json root must be an object");
  }
  if (input.version !== 1) {
    throw new BookConfigValidationError("INVALID_CARD_SCHEMA", "cards.json version must be 1");
  }
  const updatedAt = assertValidString(input.updatedAt, "updatedAt");
  if (!Array.isArray(input.cards) || input.cards.length > MAX_CARDS) {
    throw new BookConfigValidationError(
      "INVALID_CARD_SCHEMA",
      `cards.json cards must be an array with at most ${MAX_CARDS} items`
    );
  }

  const seenIds = new Set<string>();
  const cards: BookCard[] = [];
  for (let i = 0; i < input.cards.length; i++) {
    const card = validateCard(input.cards[i], i);
    if (seenIds.has(card.id)) continue;
    seenIds.add(card.id);
    cards.push(card);
  }

  return {
    version: 1,
    updatedAt,
    cards
  };
}

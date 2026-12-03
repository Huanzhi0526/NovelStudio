import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import {
  BOOK_CONFIG_DIR,
  CARDS_CONFIG_FILENAME,
  MANUSCRIPT_DIR_NAME
} from "../../shared/brand";
import {
  isBookCardColor,
  normalizeCardColor,
  type BookCard,
  type BookCardColor,
  type BookCardCollection,
  type BookCardOrigin,
  type BookCardUpsertInput,
  type ExportCardToMdResult,
  type FileWriteSnapshot,
  type WorkspaceRenamedPair
} from "../../shared/types";
import { BookConfigValidationError, validateLinkedRelPath } from "./book-config-schema";
import {
  assertNoSymlinkInChain,
  assertSafePathInput,
  isStrictlyInside,
  parseJsonConfigFile,
  resolveBookConfigFile,
  SandboxError,
  writeBookConfigJson
} from "./book-sandbox-fs";
import type { VaultBookAdapter } from "./vault-book-adapter";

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
const INVALID_FILENAME_CHARS_RE = /[<>:"/\\|?*\x00-\x1f]/g;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function assertValidString(value: unknown, field: string, allowEmpty = false): string {
  if (typeof value !== "string" || value.includes("\0") || (!allowEmpty && !value.trim())) {
    throw new BookConfigValidationError(
      "INVALID_CARD_SCHEMA",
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

function matchAndRewrite(
  current: string,
  fromNorm: string,
  toNorm: string,
  caseInsensitive = false
): string | null {
  const curCmp = caseInsensitive ? current.toLowerCase() : current;
  const fromCmp = caseInsensitive ? fromNorm.toLowerCase() : fromNorm;
  if (curCmp === fromCmp) return toNorm;
  if (curCmp.startsWith(`${fromCmp}/`)) {
    return `${toNorm}${current.slice(fromNorm.length)}`;
  }
  return null;
}

function sanitizeCardTags(raw: unknown, field: string): string[] {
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

function validateCardOrigin(raw: unknown, field: string): BookCardOrigin {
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
  const normalizedPairs = pairs
    .map((p) => ({
      from: normalizeBookRel(p.from),
      to: normalizeBookRel(p.to)
    }))
    .filter((p) => p.from && p.to && p.from !== p.to);

  if (normalizedPairs.length === 0 || collection.cards.length === 0) {
    return { collection, changed: false };
  }

  const sortedPairs = [...normalizedPairs].sort((a, b) => b.from.length - a.from.length);
  const sentinelPrefix = `__ns_card_sync_${randomUUID()}__`;
  const phase2Map = new Map<string, string>();

  const rewritePath = (rawPath: string): string => {
    const norm = normalizeBookRel(rawPath);
    let staged = norm;
    let matched = false;
    for (let i = 0; i < sortedPairs.length; i++) {
      const p = sortedPairs[i];
      const hit = matchAndRewrite(norm, p.from, `${sentinelPrefix}${i}`, caseInsensitive);
      if (hit !== null) {
        staged = hit;
        phase2Map.set(`${sentinelPrefix}${i}`, p.to);
        matched = true;
        break;
      }
    }
    if (!matched) return rawPath;

    for (const [sentinel, finalTarget] of phase2Map.entries()) {
      const resolved = matchAndRewrite(staged, sentinel, finalTarget, false);
      if (resolved !== null) {
        return resolved;
      }
    }
    return rawPath;
  };

  let changed = false;
  const next: BookCardCollection = structuredClone(collection);
  for (const card of next.cards) {
    if (card.origin.kind === "doc-excerpt" || card.origin.kind === "doc-whole") {
      const updatedRel = rewritePath(card.origin.relPath);
      if (updatedRel && updatedRel !== card.origin.relPath) {
        card.origin.relPath = updatedRel;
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

function sanitizeCardExportBaseName(title: string): string {
  const cleaned = title
    .replace(INVALID_FILENAME_CHARS_RE, "-")
    .replace(/\s+/g, " ")
    .replace(/^\.+/, "")
    .replace(/[. ]+$/, "")
    .trim()
    .slice(0, 80);
  return cleaned || "未命名卡片";
}

function escapeYamlDoubleQuoted(raw: string): string {
  return raw.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ");
}

export interface ExportBookCardToMdOptions {
  cardId?: string;
  title?: string;
  content?: string;
  targetDir?: string;
  bindOrigin?: boolean;
}

function validateCardExportTargetDir(
  adapter: VaultBookAdapter,
  targetDir?: string
): string {
  if (targetDir === undefined || !targetDir.trim()) {
    return "大纲";
  }

  assertSafePathInput(targetDir, "导出目录");
  if (
    isAbsolute(targetDir) ||
    targetDir.startsWith("/") ||
    targetDir.startsWith("\\") ||
    /^[A-Za-z]:/.test(targetDir)
  ) {
    throw new SandboxError("INVALID_PATH", "导出目录必须是相对路径");
  }
  const parts = targetDir.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0 || parts.includes(".") || parts.includes("..")) {
    throw new SandboxError("PATH_TRAVERSAL", "导出目录包含非法路径跳转");
  }
  if (parts.some((p) => p.toLowerCase() === MANUSCRIPT_DIR_NAME.toLowerCase())) {
    throw new SandboxError(
      "FORBIDDEN_MANUSCRIPT_WRITE",
      "禁止将卡片导出到正文目录（正文/ 严格只读）"
    );
  }
  if (parts.some((p) => p.startsWith("."))) {
    throw new SandboxError("FORBIDDEN_PATH", "禁止将卡片导出到隐藏目录");
  }
  if (!adapter.materialFolders.has(parts[0])) {
    throw new SandboxError(
      "FORBIDDEN_WRITE_PATH",
      "仅允许将卡片导出到设定/人物/大纲/资料等允许的资料目录"
    );
  }
  return parts.join("/");
}

/**
 * Exports a card from `.novel-studio/cards.json` (or direct multi-card markdown content)
 * as a standalone `.md` file inside an allowed non-manuscript material folder (never `正文/`).
 * When exporting an existing card with `bindOrigin !== false`, atomically updates its origin
 * to `{ kind: "doc-whole", relPath }` and returns the updated `card` and `collection`.
 */
export function exportBookCardToMarkdown(
  adapter: VaultBookAdapter,
  cardIdOrOptions: string | ExportBookCardToMdOptions,
  legacyTargetDir?: string
): ExportCardToMdResult {
  const isLegacyCall = typeof cardIdOrOptions === "string";
  const opts: ExportBookCardToMdOptions = isLegacyCall
    ? { cardId: cardIdOrOptions, targetDir: legacyTargetDir }
    : (cardIdOrOptions ?? {});

  let card: BookCard | undefined;
  const cleanId = typeof opts.cardId === "string" ? opts.cardId.trim() : "";
  if (isLegacyCall || cleanId) {
    const collection = adapter.readCards();
    card = collection.cards.find((c) => c.id === cleanId);
    if (!card) {
      throw new SandboxError("CARD_NOT_FOUND", `找不到指定卡片: ${opts.cardId ?? ""}`);
    }
  }

  const exportTitle = card
    ? (typeof opts.title === "string" && opts.title.trim()
        ? assertValidString(opts.title, "title").trim().slice(0, MAX_CARD_TITLE_CHARS)
        : card.title)
    : assertValidString(opts.title, "title").trim().slice(0, MAX_CARD_TITLE_CHARS);

  const rawContent =
    opts.content !== undefined
      ? assertValidString(opts.content, "content", true)
      : (card?.content ?? "");
  const maxContentBudget = card ? MAX_CARD_CONTENT_CHARS : MAX_DIRECT_EXPORT_MD_CHARS;
  if (rawContent.length > maxContentBudget) {
    throw new SandboxError(
      "INVALID_CONTENT",
      `导出内容超过 ${maxContentBudget.toLocaleString("en-US")} 字上限，请精简或分批导出`
    );
  }
  const exportContent = rawContent;

  const exportTags = card?.tags ?? [];
  const cleanTargetDir = validateCardExportTargetDir(adapter, opts.targetDir);

  const baseName = sanitizeCardExportBaseName(exportTitle);
  const targetDirAbs = resolve(adapter.bookRoot, ...cleanTargetDir.split("/"));
  assertNoSymlinkInChain(adapter.bookRoot, targetDirAbs);
  if (!existsSync(targetDirAbs)) {
    mkdirSync(targetDirAbs, { recursive: true });
  }
  const realTargetDir = realpathSync(targetDirAbs);
  if (!isStrictlyInside(adapter.bookRoot, realTargetDir)) {
    throw new SandboxError("PATH_TRAVERSAL", "导出目标目录越界");
  }

  const fmLines = ["---", `title: "${escapeYamlDoubleQuoted(exportTitle)}"`];
  if (exportTags.length > 0) {
    fmLines.push(`tags: [${exportTags.map((t) => `"${escapeYamlDoubleQuoted(t)}"`).join(", ")}]`);
  }
  fmLines.push("---");

  const body = exportContent.trim();
  const mdContent = body
    ? `${fmLines.join("\n")}\n\n# ${exportTitle}\n\n${body}\n`
    : `${fmLines.join("\n")}\n\n# ${exportTitle}\n`;

  let relPath = "";
  let created = false;
  for (let attempt = 1; attempt <= 1000; attempt++) {
    const fileName = attempt === 1 ? `${baseName}.md` : `${baseName} (${attempt}).md`;
    const candidateAbs = join(realTargetDir, fileName);
    if (!isStrictlyInside(adapter.bookRoot, candidateAbs)) {
      throw new SandboxError("PATH_TRAVERSAL", "导出文件路径越界");
    }
    try {
      writeFileSync(candidateAbs, mdContent, { encoding: "utf8", flag: "wx" });
      relPath = `${cleanTargetDir}/${fileName}`;
      created = true;
      break;
    } catch (err) {
      if (err && typeof err === "object" && "code" in err && err.code === "EEXIST") {
        continue;
      }
      throw err;
    }
  }
  if (!created || !relPath) {
    throw new SandboxError("EXPORT_CONFLICT", "导出目录中同名文件过多，请更换卡片标题后重试");
  }

  if (card && opts.bindOrigin !== false) {
    try {
      const latestCollection = adapter.readCards();
      const latestCard = latestCollection.cards.find((c) => c.id === card.id);
      if (!latestCard) {
        throw new SandboxError("CARD_NOT_FOUND", `找不到指定卡片: ${card.id}`);
      }
      const updatedRes = adapter.upsertCard({
        id: latestCard.id,
        title: latestCard.title,
        content: latestCard.content,
        color: latestCard.color,
        tags: latestCard.tags,
        ...(latestCard.pinnedTop !== undefined ? { pinnedTop: latestCard.pinnedTop } : {}),
        origin: { kind: "doc-whole", relPath }
      });
      return {
        relPath,
        title: exportTitle,
        card: updatedRes.card,
        collection: updatedRes.collection
      };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new SandboxError(
        "EXPORT_BIND_FAILED",
        `文档已导出至 ${relPath}，但自动绑定卡片来源失败：${detail}`
      );
    }
  }

  return {
    relPath,
    title: exportTitle
  };
}

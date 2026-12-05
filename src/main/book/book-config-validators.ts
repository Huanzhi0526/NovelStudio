import { isAbsolute } from "node:path";
import {
  isThemeMode,
  type BookOrderConfig,
  type BookPreferences,
  type ThemeMode
} from "../../shared/types";

export class BookConfigValidationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "BookConfigValidationError";
    this.code = code;
  }
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `${field} must be a non-empty string`);
  }
  return value;
}

export function assertOptionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.includes("\0")) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `${field} must be a valid string`);
  }
  return value;
}

export function assertFiniteNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `${field} must be a finite number`);
  }
  return value;
}

/**
 * Validates and normalizes a book-relative Markdown path used in board/card/foreshadow links.
 */
export function validateLinkedRelPath(raw: unknown, field = "linkedRelPath"): string {
  if (typeof raw !== "string" || !raw.trim() || raw.includes("\0")) {
    throw new BookConfigValidationError("INVALID_LINKED_PATH", `${field} is invalid`);
  }
  if (isAbsolute(raw) || raw.startsWith("/") || raw.startsWith("\\") || /^[A-Za-z]:/.test(raw)) {
    throw new BookConfigValidationError("INVALID_LINKED_PATH", `${field} must be a relative path`);
  }
  const parts = raw.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0 || parts.includes(".") || parts.includes("..")) {
    throw new BookConfigValidationError("INVALID_LINKED_PATH", `${field} contains forbidden path traversal`);
  }
  if (parts.some((p) => p.startsWith("."))) {
    throw new BookConfigValidationError("INVALID_LINKED_PATH", `${field} cannot reference hidden directories`);
  }
  if (!parts[parts.length - 1].toLowerCase().endsWith(".md")) {
    throw new BookConfigValidationError("INVALID_LINKED_PATH", `${field} must reference a .md file`);
  }
  return parts.join("/");
}

export function validateOptionalRelDir(raw: unknown, field: string): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || !raw.trim() || raw.includes("\0")) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `${field} must be a valid relative directory`);
  }
  if (isAbsolute(raw) || raw.startsWith("/") || raw.startsWith("\\") || /^[A-Za-z]:/.test(raw)) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `${field} must be relative`);
  }
  const parts = raw.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0 || parts.includes(".") || parts.includes("..") || parts.some((p) => p.startsWith("."))) {
    throw new BookConfigValidationError("INVALID_BOARD_SCHEMA", `${field} contains forbidden directory segment`);
  }
  return parts.join("/");
}

export function createEmptyOrder(nowIso = new Date().toISOString()): BookOrderConfig {
  return {
    version: 1,
    updatedAt: nowIso,
    orderByDir: {}
  };
}

export function validateOrderConfig(input: unknown): BookOrderConfig {
  if (!isPlainRecord(input)) {
    throw new BookConfigValidationError("INVALID_ORDER_SCHEMA", "order.json root must be an object");
  }
  if (input.version !== 1) {
    throw new BookConfigValidationError("INVALID_ORDER_SCHEMA", "order.json version must be 1");
  }
  const updatedAt = assertNonEmptyString(input.updatedAt, "updatedAt");
  if (!isPlainRecord(input.orderByDir)) {
    throw new BookConfigValidationError("INVALID_ORDER_SCHEMA", "orderByDir must be an object");
  }

  const normalizedMap: Record<string, string[]> = {};
  for (const [rawDir, rawItems] of Object.entries(input.orderByDir)) {
    if (rawDir.includes("\0") || isAbsolute(rawDir)) {
      throw new BookConfigValidationError("INVALID_ORDER_SCHEMA", `Invalid directory key: ${rawDir}`);
    }
    const parts = rawDir === "." || rawDir === "" ? [] : rawDir.split(/[\\/]+/).filter(Boolean);
    if (parts.includes("..") || parts.some((p) => p.startsWith("."))) {
      throw new BookConfigValidationError("INVALID_ORDER_SCHEMA", `Forbidden directory key: ${rawDir}`);
    }
    if (!Array.isArray(rawItems)) {
      throw new BookConfigValidationError("INVALID_ORDER_SCHEMA", `orderByDir["${rawDir}"] must be an array`);
    }
    const items: string[] = [];
    for (const entry of rawItems) {
      if (
        typeof entry !== "string" ||
        !entry.trim() ||
        entry.includes("\0") ||
        entry.includes("/") ||
        entry.includes("\\") ||
        entry === ".." ||
        entry === "." ||
        entry.startsWith(".")
      ) {
        throw new BookConfigValidationError("INVALID_ORDER_SCHEMA", `Invalid order entry: ${String(entry)}`);
      }
      items.push(entry);
    }
    normalizedMap[parts.length === 0 ? "." : parts.join("/")] = items;
  }

  return {
    version: 1,
    updatedAt,
    orderByDir: normalizedMap
  };
}

export function createDefaultBookPrefs(): BookPreferences {
  return {
    version: 1,
    dailyWordGoal: 4000,
    firstLineIndent: true,
    entityHighlightEnabled: true,
    typewriterMode: false
  };
}

export function validateBookPrefs(input: unknown): BookPreferences {
  if (!isPlainRecord(input)) {
    throw new BookConfigValidationError("INVALID_BOOK_PREFS_SCHEMA", "book.json root must be an object");
  }
  if (input.version !== 1) {
    throw new BookConfigValidationError("INVALID_BOOK_PREFS_SCHEMA", "book.json version must be 1");
  }
  const dailyWordGoal = assertFiniteNumber(input.dailyWordGoal, "dailyWordGoal");
  if (dailyWordGoal < 0) {
    throw new BookConfigValidationError("INVALID_BOOK_PREFS_SCHEMA", "dailyWordGoal must be >= 0");
  }
  if (
    typeof input.firstLineIndent !== "boolean" ||
    typeof input.entityHighlightEnabled !== "boolean" ||
    typeof input.typewriterMode !== "boolean"
  ) {
    throw new BookConfigValidationError("INVALID_BOOK_PREFS_SCHEMA", "BookPreferences flags must be booleans");
  }

  let theme: ThemeMode | undefined;
  if (input.theme !== undefined) {
    if (!isThemeMode(input.theme)) {
      throw new BookConfigValidationError(
        "INVALID_BOOK_PREFS_SCHEMA",
        "theme must be cornflower, bamboo, iris, light, sepia, or dark"
      );
    }
    theme = input.theme;
  }

  let coverPresetId: string | undefined;
  if (input.coverPresetId !== undefined) {
    if (
      typeof input.coverPresetId !== "string" ||
      !/^[a-z0-9][a-z0-9_-]{0,47}$/i.test(input.coverPresetId.trim())
    ) {
      throw new BookConfigValidationError(
        "INVALID_BOOK_PREFS_SCHEMA",
        "coverPresetId must be a valid preset identifier"
      );
    }
    coverPresetId = input.coverPresetId.trim();
  }

  return {
    version: 1,
    dailyWordGoal,
    firstLineIndent: input.firstLineIndent,
    entityHighlightEnabled: input.entityHighlightEnabled,
    typewriterMode: input.typewriterMode,
    ...(theme ? { theme } : {}),
    ...(coverPresetId ? { coverPresetId } : {})
  };
}

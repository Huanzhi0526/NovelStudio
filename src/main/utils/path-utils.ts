import { realpathSync } from "node:fs";
import { relative, resolve } from "node:path";

/**
 * Resolves a filesystem path to its canonical real path when it exists on disk,
 * falling back to `path.resolve` for not-yet-created or inaccessible paths.
 */
export function canonicalizePath(targetPath: string): string {
  try {
    return realpathSync(resolve(targetPath));
  } catch {
    return resolve(targetPath);
  }
}

/**
 * Produces a stable cross-platform map/comparison key for a canonicalized path
 * (case-insensitive on Windows `win32`, exact on POSIX).
 */
export function normalizePathKey(targetPath: string, platform: NodeJS.Platform = process.platform): string {
  const canon = canonicalizePath(targetPath);
  return platform === "win32" ? canon.toLowerCase() : canon;
}

/**
 * Direct string comparison for already-canonical paths (never calls `realpathSync`),
 * honoring Windows case-insensitivity while preventing silent symlink/alias drift.
 */
export function samePathString(
  a: string,
  b: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  return platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/**
 * Compares two filesystem paths after canonicalization, honoring Windows case-insensitivity.
 */
export function sameCanonicalPath(
  a: string,
  b: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  return normalizePathKey(a, platform) === normalizePathKey(b, platform);
}

/**
 * Computes a POSIX-normalized relative path from `fromRoot` to `targetPath`.
 */
export function toPosixRel(fromRoot: string, targetPath: string): string {
  return relative(fromRoot, targetPath).replace(/\\/g, "/");
}

/**
 * Truncates text to at most `maxChars` UTF-16 code units without splitting
 * a UTF-16 surrogate pair (e.g. CJK Extension B or emoji).
 */
export function truncateSurrogateSafe(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (text.length <= maxChars) return text;
  let end = maxChars;
  const lastCode = text.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, Math.max(0, end));
}

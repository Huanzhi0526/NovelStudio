import { realpathSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Normalizes a book root path into a canonical per-book scope key.
 */
export function canonicalKbBookKey(bookKey?: string | null): string {
  const raw = typeof bookKey === "string" ? bookKey.trim() : "";
  if (!raw || raw === "__global__") return "__global__";
  let resolvedPath: string;
  try {
    resolvedPath = realpathSync(resolve(raw));
  } catch {
    resolvedPath = resolve(raw);
  }
  return process.platform === "win32" ? resolvedPath.toLowerCase() : resolvedPath;
}

/**
 * Resolves the explicit per-book enable/disable override for a mount or connector,
 * or returns null when inheriting the entity's `enabledByDefault`.
 */
export function resolveBookScopeOverride(
  scoped: { bookScopes: Record<string, boolean> },
  bookKey?: string | null
): boolean | null {
  const canon = canonicalKbBookKey(bookKey);
  if (canon === "__global__") return null;
  if (Object.prototype.hasOwnProperty.call(scoped.bookScopes, canon)) {
    return Boolean(scoped.bookScopes[canon]);
  }
  if (process.platform === "win32") {
    for (const [k, v] of Object.entries(scoped.bookScopes)) {
      if (k.toLowerCase() === canon) return Boolean(v);
    }
  }
  return null;
}

/**
 * Returns whether a mount or connector is effectively enabled for the given book.
 */
export function isBookScopedEnabled(
  scoped: { enabledByDefault: boolean; bookScopes: Record<string, boolean> },
  bookKey?: string | null
): boolean {
  const override = resolveBookScopeOverride(scoped, bookKey);
  return override !== null ? override : scoped.enabledByDefault;
}

/**
 * Returns a new `bookScopes` map with `bookKey` set to `bookEnabled` (or removed when `null`),
 * cleaning up any legacy case-variant keys on Windows.
 */
export function applyBookScopeOverride(
  currentScopes: Readonly<Record<string, boolean>>,
  bookKey: string | null | undefined,
  bookEnabled: boolean | null | undefined
): Record<string, boolean> {
  const nextScopes: Record<string, boolean> = { ...currentScopes };
  if (bookKey === undefined || bookEnabled === undefined) {
    return nextScopes;
  }
  const canon = canonicalKbBookKey(bookKey);
  if (canon === "__global__") {
    return nextScopes;
  }
  if (process.platform === "win32") {
    for (const k of Object.keys(nextScopes)) {
      if (k.toLowerCase() === canon) delete nextScopes[k];
    }
  }
  if (bookEnabled === null) {
    delete nextScopes[canon];
  } else {
    nextScopes[canon] = Boolean(bookEnabled);
  }
  return nextScopes;
}

/**
 * Removes any per-book scope override matching `bookRoot`, returning whether any key was deleted.
 */
export function removeBookScopeEntry(
  currentScopes: Readonly<Record<string, boolean>>,
  bookRoot: string
): { nextScopes: Record<string, boolean>; removed: boolean } {
  const canon = canonicalKbBookKey(bookRoot);
  if (canon === "__global__") {
    return { nextScopes: { ...currentScopes }, removed: false };
  }
  const nextScopes: Record<string, boolean> = { ...currentScopes };
  let removed = false;
  if (Object.prototype.hasOwnProperty.call(nextScopes, canon)) {
    delete nextScopes[canon];
    removed = true;
  }
  if (process.platform === "win32") {
    for (const k of Object.keys(nextScopes)) {
      if (k.toLowerCase() === canon) {
        delete nextScopes[k];
        removed = true;
      }
    }
  }
  return { nextScopes, removed };
}

/**
 * Deduplicates and canonicalizes a list of book root paths, excluding `__global__`.
 */
export function collectCanonicalBookKeys(bookRoots: readonly string[]): string[] {
  return Array.from(
    new Set(
      bookRoots
        .map((root) => canonicalKbBookKey(root))
        .filter((canon) => canon !== "__global__")
    )
  );
}

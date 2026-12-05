export interface PathRenamePair {
  from: string;
  to: string;
}

export interface NormalizedPathRenamePair {
  from: string;
  to: string;
}

/**
 * Normalizes a book-relative POSIX path (`\` -> `/`, trims leading `./` and duplicate `/`).
 */
export function normalizeBookRelPath(raw: string): string {
  return raw
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
}

/**
 * Prepares collision-safe normalized rename pairs sorted deepest-first so nested folder
 * renames match before shallower ancestors.
 */
export function normalizeRenamePairs(
  pairs: readonly PathRenamePair[]
): NormalizedPathRenamePair[] {
  const result: NormalizedPathRenamePair[] = [];
  for (const pair of pairs) {
    const from = normalizeBookRelPath(pair.from);
    const to = normalizeBookRelPath(pair.to);
    if (!from || !to || from === to) continue;
    result.push({ from, to });
  }
  result.sort((a, b) => b.from.length - a.from.length);
  return result;
}

/**
 * Rewrites a single normalized book-relative path against a batch of simultaneous rename pairs
 * without swap collisions (e.g. A -> B and B -> A in the same normalization batch).
 */
export function rewriteBookRelPath(
  rawPath: string,
  normalizedPairs: readonly NormalizedPathRenamePair[],
  caseInsensitive: boolean = process.platform === "win32"
): { value: string; changed: boolean } {
  const norm = normalizeBookRelPath(rawPath);
  if (!norm || normalizedPairs.length === 0) {
    return { value: rawPath, changed: false };
  }
  const cmpNorm = caseInsensitive ? norm.toLowerCase() : norm;

  for (const pair of normalizedPairs) {
    const cmpFrom = caseInsensitive ? pair.from.toLowerCase() : pair.from;
    if (cmpNorm === cmpFrom) {
      return { value: pair.to, changed: pair.to !== rawPath };
    }
    if (cmpNorm.startsWith(`${cmpFrom}/`)) {
      const next = `${pair.to}${norm.slice(pair.from.length)}`;
      return { value: next, changed: next !== rawPath };
    }
  }
  return { value: rawPath, changed: false };
}

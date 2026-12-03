import { findAllExpansionMatches } from "./expansion-selection";
import type { EntityDictionaryItem, ExpansionSyntaxOptions } from "./types";

export interface EntityTextMatch {
  from: number;
  to: number;
  entity: EntityDictionaryItem;
}

interface EntityTrieNode {
  children?: Map<string, EntityTrieNode>;
  entities?: EntityDictionaryItem[];
}

export interface CompiledEntityMatcher {
  readonly root: EntityTrieNode;
  readonly size: number;
}

export interface EntityMatchOptions {
  expansionOptions?: ExpansionSyntaxOptions;
  baseOffset?: number;
  skipFrontmatter?: boolean;
  selfRelPath?: string;
  compiledMatcher?: CompiledEntityMatcher;
}

interface TextSpan {
  from: number;
  to: number;
}

const ASCII_BOUNDARY_RE = /^[A-Za-z0-9_]$/;
const WIKILINK_SPAN_RE = /!?\[\[[^\]]+\]\]/g;
const FRONTMATTER_SPAN_RE = /^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;
const FENCE_OPEN_RE = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/;

export const GENERIC_ENTITY_TERMS = new Set([
  "大纲",
  "人物",
  "人设",
  "角色",
  "设定",
  "世界观",
  "资料",
  "细纲",
  "剧情",
  "索引",
  "总览",
  "未命名",
  "untitled",
  "agents",
  "创作日志"
]);

export function isGenericEntityTerm(term: string): boolean {
  return GENERIC_ENTITY_TERMS.has(term.trim().toLowerCase());
}

function mergeSortedSpans(spans: TextSpan[]): TextSpan[] {
  if (spans.length <= 1) return spans;
  const sorted = [...spans].sort((a, b) => a.from - b.from || a.to - b.to);
  const merged: TextSpan[] = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    const cur = sorted[i];
    if (cur.from <= prev.to) {
      prev.to = Math.max(prev.to, cur.to);
    } else {
      merged.push({ ...cur });
    }
  }
  return merged;
}

function isAsciiWordTerm(term: string): boolean {
  return ASCII_BOUNDARY_RE.test(term[0]) || ASCII_BOUNDARY_RE.test(term[term.length - 1]);
}

function hasValidBoundary(text: string, from: number, to: number, term: string): boolean {
  if (!isAsciiWordTerm(term)) return true;
  if (ASCII_BOUNDARY_RE.test(term[0]) && from > 0 && ASCII_BOUNDARY_RE.test(text[from - 1])) {
    return false;
  }
  if (
    ASCII_BOUNDARY_RE.test(term[term.length - 1]) &&
    to < text.length &&
    ASCII_BOUNDARY_RE.test(text[to])
  ) {
    return false;
  }
  return true;
}

function collectLineInlineCodeSpans(text: string, lineStart: number, lineEnd: number, out: TextSpan[]): void {
  if (text.indexOf("`", lineStart) === -1) return;
  let pos = lineStart;
  while (pos < lineEnd) {
    const openStart = text.indexOf("`", pos);
    if (openStart < 0 || openStart >= lineEnd) break;
    let tickLen = 1;
    while (openStart + tickLen < lineEnd && text[openStart + tickLen] === "`") {
      tickLen++;
    }
    let searchPos = openStart + tickLen;
    let matchedCloseEnd = -1;
    while (searchPos < lineEnd) {
      const closeStart = text.indexOf("`", searchPos);
      if (closeStart < 0 || closeStart >= lineEnd) break;
      let closeLen = 1;
      while (closeStart + closeLen < lineEnd && text[closeStart + closeLen] === "`") {
        closeLen++;
      }
      if (closeLen === tickLen) {
        matchedCloseEnd = closeStart + closeLen;
        break;
      }
      searchPos = closeStart + closeLen;
    }
    if (matchedCloseEnd > 0) {
      out.push({ from: openStart, to: matchedCloseEnd });
      pos = matchedCloseEnd;
    } else {
      pos = openStart + tickLen;
    }
  }
}

function collectCodeSkipSpans(text: string, scanStart: number, out: TextSpan[]): void {
  let pos = scanStart;
  let activeFence: { char: string; len: number; start: number } | null = null;

  while (pos < text.length) {
    const nlIdx = text.indexOf("\n", pos);
    const lineEndWithNl = nlIdx >= 0 ? nlIdx + 1 : text.length;
    const rawLineEnd = nlIdx >= 0 ? nlIdx : text.length;
    const lineEnd = rawLineEnd > pos && text[rawLineEnd - 1] === "\r" ? rawLineEnd - 1 : rawLineEnd;
    const line = text.slice(pos, lineEnd);

    if (activeFence) {
      const closeMatch = FENCE_CLOSE_RE.exec(line);
      if (closeMatch && closeMatch[1][0] === activeFence.char && closeMatch[1].length >= activeFence.len) {
        out.push({ from: activeFence.start, to: lineEndWithNl });
        activeFence = null;
      }
    } else {
      const openMatch = FENCE_OPEN_RE.exec(line);
      if (openMatch && (openMatch[1][0] !== "`" || !openMatch[2].includes("`"))) {
        activeFence = { char: openMatch[1][0], len: openMatch[1].length, start: pos };
      } else if (line.includes("`")) {
        collectLineInlineCodeSpans(text, pos, lineEnd, out);
      }
    }

    pos = lineEndWithNl;
  }

  if (activeFence) {
    out.push({ from: activeFence.start, to: text.length });
  }
}

function normalizeCharLower(ch: string): string {
  const code = ch.charCodeAt(0);
  if (code >= 65 && code <= 90) {
    return String.fromCharCode(code + 32);
  }
  return ch.toLowerCase();
}

function normalizeRelPath(p: string | undefined): string {
  if (!p) return "";
  return p.replace(/\\/g, "/");
}

function isSelfEntity(entity: EntityDictionaryItem, normalizedSelfRelPath: string): boolean {
  if (!normalizedSelfRelPath) return false;
  return (
    normalizeRelPath(entity.relPath) === normalizedSelfRelPath ||
    normalizeRelPath(entity.bookRelPath) === normalizedSelfRelPath
  );
}

/**
 * Compiles an entity dictionary into a case-insensitive Trie for linear-time
 * longest-first matching across many documents and large dictionaries.
 */
export function compileEntityMatcher(
  entities: ReadonlyArray<EntityDictionaryItem>
): CompiledEntityMatcher {
  const root: EntityTrieNode = {};
  let size = 0;

  for (const entity of entities) {
    if (!entity.term || entity.term.length < 2) continue;
    let node = root;
    for (let k = 0; k < entity.term.length; k++) {
      const ch = normalizeCharLower(entity.term[k]);
      if (!node.children) {
        node.children = new Map<string, EntityTrieNode>();
      }
      let next = node.children.get(ch);
      if (!next) {
        next = {};
        node.children.set(ch, next);
      }
      node = next;
    }
    if (!node.entities) {
      node.entities = [entity];
    } else {
      node.entities.push(entity);
    }
    size += 1;
  }

  return { root, size };
}

/**
 * Finds non-overlapping longest-first entity dictionary matches in text while
 * skipping YAML frontmatter, fenced code blocks, inline code, [[wikilinks]],
 * pending expansion brackets, and optional self-references.
 */
export function findEntityMatchesInText(
  text: string,
  entities: ReadonlyArray<EntityDictionaryItem>,
  options?: EntityMatchOptions
): EntityTextMatch[] {
  const compiled = options?.compiledMatcher ?? compileEntityMatcher(entities);
  if (!text || compiled.size === 0 || !compiled.root.children) return [];

  const baseOffset = options?.baseOffset ?? 0;
  const normSelfRelPath = normalizeRelPath(options?.selfRelPath);
  const skipSpans: TextSpan[] = [];
  let codeScanStart = 0;

  if (options?.skipFrontmatter !== false) {
    const fm = FRONTMATTER_SPAN_RE.exec(text);
    if (fm) {
      skipSpans.push({ from: 0, to: fm[0].length });
      codeScanStart = fm[0].length;
    }
  }

  collectCodeSkipSpans(text, codeScanStart, skipSpans);

  WIKILINK_SPAN_RE.lastIndex = 0;
  let linkMatch: RegExpExecArray | null;
  while ((linkMatch = WIKILINK_SPAN_RE.exec(text)) !== null) {
    skipSpans.push({ from: linkMatch.index, to: linkMatch.index + linkMatch[0].length });
  }

  const expansionMatches = findAllExpansionMatches(text, options?.expansionOptions);
  for (const exp of expansionMatches) {
    skipSpans.push({ from: exp.from, to: exp.to });
  }

  const mergedSkips = mergeSortedSpans(skipSpans);
  const matches: EntityTextMatch[] = [];
  let skipIdx = 0;
  let i = 0;

  while (i < text.length) {
    while (skipIdx < mergedSkips.length && mergedSkips[skipIdx].to <= i) {
      skipIdx++;
    }
    if (skipIdx < mergedSkips.length && i >= mergedSkips[skipIdx].from) {
      i = mergedSkips[skipIdx].to;
      continue;
    }

    const maxEnd = skipIdx < mergedSkips.length ? mergedSkips[skipIdx].from : text.length;
    let node: EntityTrieNode | undefined = compiled.root;
    let bestMatch: EntityDictionaryItem | null = null;
    let pos = i;

    while (pos < maxEnd && node.children) {
      const next = node.children.get(normalizeCharLower(text[pos]));
      if (!next) break;
      node = next;
      pos += 1;

      if (node.entities) {
        for (const candidate of node.entities) {
          if (isSelfEntity(candidate, normSelfRelPath)) continue;
          if (hasValidBoundary(text, i, pos, candidate.term)) {
            bestMatch = candidate;
            break;
          }
        }
      }
    }

    if (bestMatch) {
      matches.push({
        from: baseOffset + i,
        to: baseOffset + i + bestMatch.term.length,
        entity: bestMatch
      });
      i += bestMatch.term.length;
    } else {
      i += 1;
    }
  }

  return matches;
}

/**
 * Finds only the first occurrence per unique target entity (`entity.relPath`) in a document.
 * Deduplicates aliases/repeated mentions so each character, setting, or outline note links once.
 */
export function findFirstEntityOccurrencesInText(
  text: string,
  entities: ReadonlyArray<EntityDictionaryItem>,
  options?: EntityMatchOptions
): EntityTextMatch[] {
  const allMatches = findEntityMatchesInText(text, entities, options);
  if (allMatches.length === 0) return [];

  const seenRelPaths = new Set<string>();
  const firstMatches: EntityTextMatch[] = [];
  for (const match of allMatches) {
    const key = normalizeRelPath(match.entity.relPath);
    if (seenRelPaths.has(key)) continue;
    seenRelPaths.add(key);
    firstMatches.push(match);
  }
  return firstMatches;
}

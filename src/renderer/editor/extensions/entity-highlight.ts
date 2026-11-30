import type { Extension, Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { findAllExpansionMatches } from "../../../shared/expansion-selection";
import type { EntityDictionaryItem, ExpansionSyntaxOptions } from "../../../shared/types";

export interface EntityTextMatch {
  from: number;
  to: number;
  entity: EntityDictionaryItem;
}

interface TextSpan {
  from: number;
  to: number;
}

const ASCII_BOUNDARY_RE = /^[A-Za-z0-9_]$/;
const WIKILINK_SPAN_RE = /!?\[\[[^\]]+\]\]/g;
const FRONTMATTER_SPAN_RE = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;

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

function matchAtPosition(text: string, pos: number, term: string): boolean {
  if (pos + term.length > text.length) return false;
  for (let k = 0; k < term.length; k++) {
    const a = text[pos + k];
    const b = term[k];
    if (a !== b && a.toLowerCase() !== b.toLowerCase()) {
      return false;
    }
  }
  return true;
}

/**
 * Finds non-overlapping longest-first entity dictionary matches in text while
 * skipping YAML frontmatter, [[wikilinks]], and pending expansion brackets.
 * Pure algorithm safe for Node/Vitest unit testing and 60fps visibleRanges rendering.
 */
export function findEntityMatchesInText(
  text: string,
  entities: ReadonlyArray<EntityDictionaryItem>,
  options?: {
    expansionOptions?: ExpansionSyntaxOptions;
    baseOffset?: number;
    skipFrontmatter?: boolean;
  }
): EntityTextMatch[] {
  if (!text || entities.length === 0) return [];

  const baseOffset = options?.baseOffset ?? 0;
  const skipSpans: TextSpan[] = [];

  if (options?.skipFrontmatter !== false) {
    const fm = FRONTMATTER_SPAN_RE.exec(text);
    if (fm) {
      skipSpans.push({ from: 0, to: fm[0].length });
    }
  }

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

  const buckets = new Map<string, EntityDictionaryItem[]>();
  const sortedEntities = [...entities]
    .filter((e) => e.term.length >= 2)
    .sort((a, b) => b.term.length - a.term.length);

  for (const entity of sortedEntities) {
    const first = entity.term[0].toLowerCase();
    const list = buckets.get(first) ?? [];
    list.push(entity);
    buckets.set(first, list);
  }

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

    const bucket = buckets.get(text[i].toLowerCase());
    if (!bucket) {
      i++;
      continue;
    }

    let matched: EntityDictionaryItem | null = null;
    for (const item of bucket) {
      const end = i + item.term.length;
      if (skipIdx < mergedSkips.length && end > mergedSkips[skipIdx].from && i < mergedSkips[skipIdx].from) {
        continue;
      }
      if (matchAtPosition(text, i, item.term) && hasValidBoundary(text, i, end, item.term)) {
        matched = item;
        break;
      }
    }

    if (matched) {
      matches.push({
        from: baseOffset + i,
        to: baseOffset + i + matched.term.length,
        entity: matched
      });
      i += matched.term.length;
    } else {
      i++;
    }
  }

  return matches;
}

function getFrontmatterEndOffset(view: EditorView): number {
  const doc = view.state.doc;
  if (doc.lines < 2 || doc.line(1).text.trim() !== "---") return 0;
  const maxScan = Math.min(doc.lines, 80);
  for (let i = 2; i <= maxScan; i++) {
    const line = doc.line(i);
    if (line.text.trim() === "---") {
      return line.to;
    }
  }
  return 0;
}

function buildEntityDecorations(
  view: EditorView,
  entities: ReadonlyArray<EntityDictionaryItem>,
  expansionOptions?: ExpansionSyntaxOptions
): DecorationSet {
  if (entities.length === 0) return Decoration.none;
  const fmEnd = getFrontmatterEndOffset(view);
  const decorations: Range<Decoration>[] = [];

  for (const { from, to } of view.visibleRanges) {
    const scanFrom = Math.max(from, fmEnd);
    if (scanFrom >= to) continue;
    const slice = view.state.sliceDoc(scanFrom, to);
    const matches = findEntityMatchesInText(slice, entities, {
      expansionOptions,
      baseOffset: scanFrom,
      skipFrontmatter: false
    });
    for (const m of matches) {
      decorations.push(
        Decoration.mark({
          class: "ns-entity-hint",
          attributes: {
            "data-entity-relpath": m.entity.relPath,
            "data-entity-term": m.entity.term
          }
        }).range(m.from, m.to)
      );
    }
  }

  return Decoration.set(decorations, true);
}

export function entityHighlightExtension(opts: {
  enabled: boolean;
  isManuscript: boolean;
  getEntities: () => ReadonlyArray<EntityDictionaryItem>;
  expansionOptions?: ExpansionSyntaxOptions;
}): Extension {
  if (!opts.enabled || !opts.isManuscript) return [];

  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = buildEntityDecorations(view, opts.getEntities(), opts.expansionOptions);
      }
      update(update: ViewUpdate): void {
        if (update.docChanged || update.viewportChanged) {
          this.decorations = buildEntityDecorations(
            update.view,
            opts.getEntities(),
            opts.expansionOptions
          );
        }
      }
    },
    {
      decorations: (v) => v.decorations
    }
  );
}

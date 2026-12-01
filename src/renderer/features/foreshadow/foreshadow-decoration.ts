import { StateEffect, StateField, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { stripInlineColorTags } from "../../../shared/editor-formatting";
import type { ForeshadowItem } from "../../../shared/types";

export const setForeshadowItemsEffect = StateEffect.define<readonly ForeshadowItem[]>();

export const foreshadowItemsField = StateField.define<readonly ForeshadowItem[]>({
  create() {
    return [];
  },
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setForeshadowItemsEffect)) {
        return effect.value;
      }
    }
    return value;
  }
});

function commonSuffixLength(a: string, b: string): number {
  const max = Math.min(a.length, b.length);
  let count = 0;
  for (let i = 1; i <= max; i++) {
    if (a[a.length - i] === b[b.length - i]) {
      count += 1;
    } else {
      break;
    }
  }
  return count;
}

function commonPrefixLength(a: string, b: string): number {
  const max = Math.min(a.length, b.length);
  let count = 0;
  for (let i = 0; i < max; i++) {
    if (a[i] === b[i]) {
      count += 1;
    } else {
      break;
    }
  }
  return count;
}

function pickBestOccurrence(
  source: string,
  anchor: string,
  contextBefore: string,
  contextAfter: string
): { from: number; to: number } | null {
  if (!anchor) return null;

  if (contextBefore || contextAfter) {
    const composite = `${contextBefore}${anchor}${contextAfter}`;
    const exactIdx = source.indexOf(composite);
    if (exactIdx >= 0) {
      const from = exactIdx + contextBefore.length;
      return { from, to: from + anchor.length };
    }
  }

  const hits: number[] = [];
  let cursor = 0;
  while ((cursor = source.indexOf(anchor, cursor)) !== -1) {
    hits.push(cursor);
    cursor += Math.max(1, anchor.length);
  }
  if (hits.length === 0) return null;
  if (hits.length === 1) {
    return { from: hits[0], to: hits[0] + anchor.length };
  }

  let bestIdx = hits[0];
  let bestScore = -1;
  for (const idx of hits) {
    const beforeSlice = source.slice(Math.max(0, idx - 24), idx);
    const afterSlice = source.slice(idx + anchor.length, idx + anchor.length + 24);
    const score =
      commonSuffixLength(beforeSlice, contextBefore) +
      commonPrefixLength(afterSlice, contextAfter);
    if (score > bestScore) {
      bestScore = score;
      bestIdx = idx;
    }
  }
  return { from: bestIdx, to: bestIdx + anchor.length };
}

function mapStrippedOffsetToRaw(rawDoc: string, strippedOffset: number): number {
  const tagRe = /<span\s+data-ns-color="(?:red|orange|yellow|green|blue|purple)">|<\/span>/g;
  let strippedCount = 0;
  let rawCursor = 0;
  let m: RegExpExecArray | null;

  while ((m = tagRe.exec(rawDoc)) !== null) {
    const plainLen = m.index - rawCursor;
    if (strippedCount + plainLen >= strippedOffset) {
      return rawCursor + (strippedOffset - strippedCount);
    }
    strippedCount += plainLen;
    rawCursor = m.index + m[0].length;
  }
  return Math.min(rawDoc.length, rawCursor + (strippedOffset - strippedCount));
}

/**
 * Resolves the document offset `[from, to]` for a foreshadow anchor, disambiguating
 * duplicate phrases via surrounding context and falling back across inline color tags.
 */
export function findForeshadowAnchorOffset(
  docText: string,
  item: Pick<ForeshadowItem, "anchorText" | "contextBefore" | "contextAfter">
): { from: number; to: number } | null {
  if (!docText || !item.anchorText) return null;

  const direct = pickBestOccurrence(
    docText,
    item.anchorText,
    item.contextBefore ?? "",
    item.contextAfter ?? ""
  );
  if (direct) return direct;

  const strippedDoc = stripInlineColorTags(docText);
  const strippedAnchor = stripInlineColorTags(item.anchorText);
  if (!strippedAnchor) return null;

  const strippedHit = pickBestOccurrence(
    strippedDoc,
    strippedAnchor,
    stripInlineColorTags(item.contextBefore ?? ""),
    stripInlineColorTags(item.contextAfter ?? "")
  );
  if (!strippedHit) return null;

  const from = mapStrippedOffsetToRaw(docText, strippedHit.from);
  const to = mapStrippedOffsetToRaw(docText, strippedHit.to);
  return from < to ? { from, to } : null;
}

export function findOverlappingForeshadow(
  docText: string,
  items: readonly ForeshadowItem[],
  from: number,
  to: number
): ForeshadowItem | null {
  for (const item of items) {
    const range = findForeshadowAnchorOffset(docText, item);
    if (!range) continue;
    if (from < range.to && to > range.from) {
      return item;
    }
  }
  return null;
}

function buildForeshadowDecorations(view: EditorView): DecorationSet {
  const items = view.state.field(foreshadowItemsField, false) ?? [];
  if (items.length === 0) return Decoration.none;

  const docText = view.state.doc.toString();
  const decorations: Range<Decoration>[] = [];

  for (const item of items) {
    const match = findForeshadowAnchorOffset(docText, item);
    if (!match) continue;
    decorations.push(
      Decoration.mark({
        class:
          item.status === "resolved"
            ? "ns-foreshadow-anchor is-resolved"
            : "ns-foreshadow-anchor",
        attributes: {
          "data-foreshadow-id": item.id,
          title: item.note ? `伏笔：${item.note}` : "已标记伏笔"
        }
      }).range(match.from, match.to)
    );
  }

  return Decoration.set(decorations, true);
}

export function foreshadowDecorationsExtension(initialItems: readonly ForeshadowItem[]): Extension {
  return [
    foreshadowItemsField.init(() => initialItems),
    ViewPlugin.fromClass(
      class {
        decorations: DecorationSet;
        constructor(view: EditorView) {
          this.decorations = buildForeshadowDecorations(view);
        }
        update(update: ViewUpdate): void {
          const itemsChanged =
            update.state.field(foreshadowItemsField, false) !==
            update.startState.field(foreshadowItemsField, false);
          if (update.docChanged || itemsChanged) {
            this.decorations = buildForeshadowDecorations(update.view);
          }
        }
      },
      {
        decorations: (v) => v.decorations
      }
    )
  ];
}

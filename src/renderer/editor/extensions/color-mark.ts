import type { Extension, Range } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate
} from "@codemirror/view";
import {
  applyInlineColorToRange,
  findLineColorTagRanges,
  type EditorMarkColor
} from "../../../shared/editor-formatting";

function buildColorMarkDecorations(view: EditorView): {
  decorations: DecorationSet;
  atomicTags: DecorationSet;
} {
  const decorations: Range<Decoration>[] = [];
  const atomicTagList: Range<Decoration>[] = [];
  const visitedLines = new Set<number>();
  const hiddenTagDeco = Decoration.replace({});

  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to) {
      const line = view.state.doc.lineAt(pos);
      if (!visitedLines.has(line.number)) {
        visitedLines.add(line.number);
        if (line.text.includes("data-ns-color=")) {
          const spans = findLineColorTagRanges(line.text);
          for (const span of spans) {
            const openFrom = line.from + span.openFrom;
            const openTo = line.from + span.openTo;
            const closeFrom = line.from + span.closeFrom;
            const closeTo = line.from + span.closeTo;

            decorations.push(hiddenTagDeco.range(openFrom, openTo));
            atomicTagList.push(hiddenTagDeco.range(openFrom, openTo));

            if (openTo < closeFrom) {
              decorations.push(
                Decoration.mark({
                  class: `ns-cm-color-${span.color}`
                }).range(openTo, closeFrom)
              );
            }

            decorations.push(hiddenTagDeco.range(closeFrom, closeTo));
            atomicTagList.push(hiddenTagDeco.range(closeFrom, closeTo));
          }
        }
      }
      if (line.to >= to) break;
      pos = line.to + 1;
    }
  }

  return {
    decorations: Decoration.set(decorations, true),
    atomicTags: Decoration.set(atomicTagList, true)
  };
}

const colorMarkPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    atomicTags: DecorationSet;
    constructor(view: EditorView) {
      const built = buildColorMarkDecorations(view);
      this.decorations = built.decorations;
      this.atomicTags = built.atomicTags;
    }
    update(update: ViewUpdate): void {
      if (update.docChanged || update.viewportChanged) {
        const built = buildColorMarkDecorations(update.view);
        this.decorations = built.decorations;
        this.atomicTags = built.atomicTags;
      }
    }
  },
  {
    decorations: (v) => v.decorations,
    provide: (plugin) =>
      EditorView.atomicRanges.of((view) => view.plugin(plugin)?.atomicTags ?? Decoration.none)
  }
);

export function colorMarkExtension(enabled = true): Extension {
  return enabled ? colorMarkPlugin : [];
}

/**
 * Applies or clears an inline color mark on the active CM6 selection using a minimal diff patch.
 */
export function applyColorMarkInView(
  view: EditorView,
  color: EditorMarkColor | null
): boolean {
  const sel = view.state.selection.main;
  if (sel.empty) return false;
  const docStr = view.state.doc.toString();
  const res = applyInlineColorToRange(docStr, sel.from, sel.to, color);
  if (!res.changed) return false;

  let prefixLen = 0;
  const minLen = Math.min(docStr.length, res.doc.length);
  while (prefixLen < minLen && docStr[prefixLen] === res.doc[prefixLen]) {
    prefixLen += 1;
  }

  let suffixLen = 0;
  while (
    suffixLen < minLen - prefixLen &&
    docStr[docStr.length - 1 - suffixLen] === res.doc[res.doc.length - 1 - suffixLen]
  ) {
    suffixLen += 1;
  }

  const changeFrom = prefixLen;
  const changeTo = docStr.length - suffixLen;
  const insertText = res.doc.slice(prefixLen, res.doc.length - suffixLen);

  view.dispatch({
    changes: { from: changeFrom, to: changeTo, insert: insertText },
    selection: { anchor: res.from, head: res.to },
    userEvent: "input.format"
  });
  return true;
}

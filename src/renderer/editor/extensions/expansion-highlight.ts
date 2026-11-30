import type { Extension, Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { scanLineExpansionMatches } from "../../../shared/expansion-selection";
import type { ExpansionSyntaxOptions } from "../../../shared/types";

function buildPendingExpansionDecorations(
  view: EditorView,
  options: ExpansionSyntaxOptions
): DecorationSet {
  const decorations: Range<Decoration>[] = [];
  const mark = Decoration.mark({ class: "ns-pending-prompt" });
  const visitedLines = new Set<number>();

  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to) {
      const line = view.state.doc.lineAt(pos);
      if (!visitedLines.has(line.number)) {
        visitedLines.add(line.number);
        const matches = scanLineExpansionMatches(line.text, options);
        for (const m of matches) {
          decorations.push(mark.range(line.from + m.from, line.from + m.to));
        }
      }
      if (line.to >= to) break;
      pos = line.to + 1;
    }
  }

  return Decoration.set(decorations, true);
}

/**
 * Highlights pending expansion prompt brackets inside visibleRanges for `double` and `prefixed` modes.
 * Returns an empty extension in `paren` mode so ordinary parenthetical prose stays clean.
 */
export function expansionHighlightExtension(options: ExpansionSyntaxOptions): Extension {
  const syntax = options.syntax ?? "prefixed";
  if (syntax === "paren") return [];

  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = buildPendingExpansionDecorations(view, options);
      }
      update(update: ViewUpdate): void {
        if (update.docChanged || update.viewportChanged) {
          this.decorations = buildPendingExpansionDecorations(update.view, options);
        }
      }
    },
    {
      decorations: (v) => v.decorations
    }
  );
}

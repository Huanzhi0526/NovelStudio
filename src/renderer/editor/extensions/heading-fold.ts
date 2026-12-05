import {
  codeFolding,
  foldable,
  foldedRanges,
  foldEffect,
  foldService,
  unfoldEffect
} from "@codemirror/language";
import type { EditorState, Extension, Range, Text } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate
} from "@codemirror/view";
import {
  computeHeadingFoldRangeByAccessor,
  getLineHeadingLevel,
  type EditorHeadingFoldRange
} from "../../../shared/editor-formatting";

const foldRangeCache = new WeakMap<Text, Map<number, EditorHeadingFoldRange | null>>();

function getHeadingFoldRangeForDoc(doc: Text, headingLineIndex: number): EditorHeadingFoldRange | null {
  let byLine = foldRangeCache.get(doc);
  if (!byLine) {
    byLine = new Map();
    foldRangeCache.set(doc, byLine);
  }
  if (byLine.has(headingLineIndex)) {
    return byLine.get(headingLineIndex) ?? null;
  }
  const computed = computeHeadingFoldRangeByAccessor(
    doc.lines,
    (idx) => doc.line(idx + 1).text,
    headingLineIndex
  );
  byLine.set(headingLineIndex, computed);
  return computed;
}

function findFoldOnLine(
  state: EditorState,
  lineFrom: number,
  lineTo: number
): { from: number; to: number } | null {
  let hit: { from: number; to: number } | null = null;
  foldedRanges(state).between(lineFrom, lineTo, (from, to) => {
    if (!hit && from >= lineFrom && from <= lineTo) {
      hit = { from, to };
    }
  });
  return hit;
}

class HeadingFoldToggleWidget extends WidgetType {
  constructor(
    readonly lineFrom: number,
    readonly lineTo: number,
    readonly isFolded: boolean
  ) {
    super();
  }

  override eq(other: WidgetType): boolean {
    return (
      other instanceof HeadingFoldToggleWidget &&
      other.lineFrom === this.lineFrom &&
      other.lineTo === this.lineTo &&
      other.isFolded === this.isFolded
    );
  }

  override ignoreEvent(): boolean {
    return true;
  }

  override toDOM(view: EditorView): HTMLElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `ns-cm-fold-toggle ${this.isFolded ? "is-folded" : ""}`;
    btn.textContent = this.isFolded ? "▸" : "▾";
    btn.title = this.isFolded ? "点击展开下属内容" : "点击收纳下属小字号内容";
    btn.setAttribute("aria-label", btn.title);
    btn.onmousedown = (event) => {
      event.preventDefault();
      event.stopPropagation();
      const existingFold = findFoldOnLine(view.state, this.lineFrom, this.lineTo);
      if (existingFold) {
        view.dispatch({ effects: unfoldEffect.of(existingFold) });
        return;
      }
      const range = foldable(view.state, this.lineFrom, this.lineTo);
      if (range) {
        view.dispatch({ effects: foldEffect.of(range) });
      }
    };
    return btn;
  }
}

const headingFoldService = foldService.of((state, lineStart) => {
  const line = state.doc.lineAt(lineStart);
  const foldRange = getHeadingFoldRangeForDoc(state.doc, line.number - 1);
  if (!foldRange) return null;
  const startLine = state.doc.line(foldRange.fromLine + 1);
  const endLine = state.doc.line(foldRange.toLine + 1);
  if (endLine.to <= startLine.to) return null;
  return { from: startLine.to, to: endLine.to };
});

function buildHeadingFoldWidgets(view: EditorView): DecorationSet {
  const state = view.state;
  const decorations: Range<Decoration>[] = [];
  const visitedLines = new Set<number>();

  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to) {
      const line = state.doc.lineAt(pos);
      if (!visitedLines.has(line.number)) {
        visitedLines.add(line.number);
        if (getLineHeadingLevel(line.text) > 0) {
          const isFolded = Boolean(findFoldOnLine(state, line.from, line.to));
          const canFold = isFolded || Boolean(foldable(state, line.from, line.to));
          if (canFold) {
            decorations.push(
              Decoration.widget({
                widget: new HeadingFoldToggleWidget(line.from, line.to, isFolded),
                side: -1
              }).range(line.from)
            );
          }
        }
      }
      if (line.to >= to) break;
      pos = line.to + 1;
    }
  }

  return Decoration.set(decorations, true);
}

const headingFoldTogglePlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildHeadingFoldWidgets(view);
    }
    update(update: ViewUpdate): void {
      const foldsChanged = foldedRanges(update.state) !== foldedRanges(update.startState);
      if (update.docChanged || update.viewportChanged || foldsChanged) {
        this.decorations = buildHeadingFoldWidgets(update.view);
      }
    }
  },
  {
    decorations: (v) => v.decorations
  }
);

/**
 * Enables writer-friendly heading folding by heading font-size hierarchy (`#` > `##` > `###`),
 * with clickable collapse/expand indicators and a clean `已折叠 N 行` pill.
 */
export function headingFoldExtension(): Extension {
  return [
    headingFoldService,
    codeFolding({
      preparePlaceholder(state, range) {
        const startNum = state.doc.lineAt(range.from).number;
        const endNum = state.doc.lineAt(range.to).number;
        return Math.max(1, endNum - startNum);
      },
      placeholderDOM(_view, onclick, prepared) {
        const pill = document.createElement("button");
        pill.type = "button";
        pill.className = "ns-cm-fold-pill";
        const count = typeof prepared === "number" ? prepared : 0;
        pill.textContent = count > 0 ? `已折叠 ${count} 行` : "已折叠";
        pill.title = "点击展开";
        pill.onmousedown = (event) => {
          event.preventDefault();
          event.stopPropagation();
          onclick(event);
        };
        return pill;
      }
    }),
    headingFoldTogglePlugin
  ];
}

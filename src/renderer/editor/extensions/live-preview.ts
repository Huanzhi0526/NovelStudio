import { syntaxTree } from "@codemirror/language";
import { type EditorState, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";

const WIKILINK_RE = /\[\[([^\]]+)\]\]/g;

class WikiLinkWidget extends WidgetType {
  constructor(
    readonly displayText: string,
    readonly target: string,
    readonly rawInner: string
  ) {
    super();
  }

  override eq(other: WidgetType): boolean {
    return (
      other instanceof WikiLinkWidget &&
      other.displayText === this.displayText &&
      other.target === this.target &&
      other.rawInner === this.rawInner
    );
  }

  override ignoreEvent(): boolean {
    return false;
  }

  override toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "ns-cm-wikilink";
    span.textContent = this.displayText;
    span.dataset.wikilinkTarget = this.target;
    span.dataset.wikilinkRaw = this.rawInner;
    span.title = `点击打开「${this.target}」（Ctrl/Cmd+点击右侧分屏打开）`;
    return span;
  }
}

function getFrontmatterEndOffset(state: EditorState): number {
  const doc = state.doc;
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

function selectionOverlapsRange(state: EditorState, from: number, to: number): boolean {
  for (const r of state.selection.ranges) {
    if (r.from <= to && r.to >= from) {
      return true;
    }
  }
  return false;
}

function selectionOverlapsLines(state: EditorState, from: number, to: number): boolean {
  const lineStart = state.doc.lineAt(from).from;
  const lineEnd = state.doc.lineAt(to).to;
  return selectionOverlapsRange(state, lineStart, lineEnd);
}

function headingClassForNode(name: string): string | null {
  switch (name) {
    case "ATXHeading1":
      return "ns-cm-h1";
    case "ATXHeading2":
      return "ns-cm-h2";
    case "ATXHeading3":
      return "ns-cm-h3";
    case "ATXHeading4":
      return "ns-cm-h4";
    case "ATXHeading5":
      return "ns-cm-h5";
    case "ATXHeading6":
      return "ns-cm-h6";
    default:
      return null;
  }
}

function buildLivePreviewDecorations(view: EditorView): DecorationSet {
  const state = view.state;
  const tree = syntaxTree(state);
  const fmEnd = getFrontmatterEndOffset(state);
  const decorations: Range<Decoration>[] = [];
  const hiddenRanges: Array<{ from: number; to: number }> = [];
  const styledLines = new Set<number>();
  const codeRanges: Array<{ from: number; to: number }> = [];

  const pushHidden = (from: number, to: number) => {
    if (from >= to) return;
    if (hiddenRanges.some((r) => from < r.to && to > r.from)) return;
    hiddenRanges.push({ from, to });
    decorations.push(Decoration.replace({}).range(from, to));
  };

  for (const { from: visFrom, to: visTo } of view.visibleRanges) {
    const scanFrom = Math.max(visFrom, fmEnd);
    if (scanFrom >= visTo) continue;

    tree.iterate({
      from: scanFrom,
      to: visTo,
      enter(node) {
        const headingCls = headingClassForNode(node.name);
        if (headingCls) {
          const line = state.doc.lineAt(node.from);
          if (!styledLines.has(line.from)) {
            styledLines.add(line.from);
            decorations.push(Decoration.line({ class: headingCls }).range(line.from));
          }
          return;
        }

        if (node.name === "HeaderMark") {
          const parent = node.node.parent;
          if (parent && headingClassForNode(parent.name)) {
            const line = state.doc.lineAt(node.from);
            if (!selectionOverlapsLines(state, line.from, line.to)) {
              const nextChar = state.sliceDoc(node.to, node.to + 1);
              const hideTo = nextChar === " " ? node.to + 1 : node.to;
              pushHidden(node.from, hideTo);
            }
          }
          return;
        }

        if (node.name === "Blockquote") {
          let pos = Math.max(node.from, scanFrom);
          const end = Math.min(node.to, visTo);
          while (pos <= end) {
            const line = state.doc.lineAt(pos);
            if (!styledLines.has(line.from)) {
              styledLines.add(line.from);
              decorations.push(Decoration.line({ class: "ns-cm-blockquote-line" }).range(line.from));
            }
            if (line.to >= end) break;
            pos = line.to + 1;
          }
          return;
        }

        if (node.name === "QuoteMark") {
          const line = state.doc.lineAt(node.from);
          if (!selectionOverlapsLines(state, line.from, line.to)) {
            const nextChar = state.sliceDoc(node.to, node.to + 1);
            const hideTo = nextChar === " " ? node.to + 1 : node.to;
            pushHidden(node.from, hideTo);
          }
          return;
        }

        if (node.name === "FencedCode" || node.name === "CodeBlock" || node.name === "InlineCode") {
          codeRanges.push({ from: node.from, to: node.to });
          if (node.name === "InlineCode") {
            decorations.push(Decoration.mark({ class: "ns-cm-inline-code" }).range(node.from, node.to));
          }
          return;
        }

        if (node.name === "StrongEmphasis") {
          decorations.push(Decoration.mark({ class: "ns-cm-strong" }).range(node.from, node.to));
          return;
        }

        if (node.name === "Emphasis") {
          decorations.push(Decoration.mark({ class: "ns-cm-emphasis" }).range(node.from, node.to));
          return;
        }

        if (node.name === "Strikethrough") {
          decorations.push(Decoration.mark({ class: "ns-cm-strike" }).range(node.from, node.to));
          return;
        }

        if (
          node.name === "EmphasisMark" ||
          node.name === "StrikethroughMark" ||
          node.name === "CodeMark"
        ) {
          const parent = node.node.parent;
          const activeRange = parent ?? node;
          if (!selectionOverlapsRange(state, activeRange.from, activeRange.to)) {
            pushHidden(node.from, node.to);
          }
        }
      }
    });

    // Scan visible slice for [[wikilinks]] outside code blocks
    const sliceText = state.sliceDoc(scanFrom, visTo);
    WIKILINK_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = WIKILINK_RE.exec(sliceText)) !== null) {
      const matchFrom = scanFrom + m.index;
      const matchTo = matchFrom + m[0].length;
      if (matchFrom > 0 && state.sliceDoc(matchFrom - 1, matchFrom) === "!") continue;
      if (codeRanges.some((r) => matchFrom < r.to && matchTo > r.from)) continue;
      if (hiddenRanges.some((r) => matchFrom < r.to && matchTo > r.from)) continue;

      const inner = m[1];
      const pipeIdx = inner.indexOf("|");
      const rawTarget = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
      const displayText = (
        pipeIdx >= 0
          ? inner.slice(pipeIdx + 1).trim() || rawTarget.split(/[\\/]/).pop() || rawTarget
          : rawTarget.split(/[\\/]/).pop() || rawTarget
      ).replace(/\.md$/i, "");

      if (!rawTarget || !displayText) continue;

      if (selectionOverlapsRange(state, matchFrom, matchTo)) {
        decorations.push(
          Decoration.mark({
            class: "ns-cm-wikilink-raw",
            attributes: { "data-wikilink-target": rawTarget }
          }).range(matchFrom, matchTo)
        );
      } else {
        hiddenRanges.push({ from: matchFrom, to: matchTo });
        decorations.push(
          Decoration.replace({
            widget: new WikiLinkWidget(displayText, rawTarget, inner)
          }).range(matchFrom, matchTo)
        );
      }
    }
  }

  return Decoration.set(decorations, true);
}

export function livePreviewExtension(enabled: boolean): Extension {
  if (!enabled) return [];
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = buildLivePreviewDecorations(view);
      }
      update(update: ViewUpdate): void {
        if (update.docChanged || update.viewportChanged || update.selectionSet) {
          this.decorations = buildLivePreviewDecorations(update.view);
        }
      }
    },
    {
      decorations: (v) => v.decorations
    }
  );
}

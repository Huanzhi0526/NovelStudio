import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import {
  StateField,
  type EditorState,
  type Extension,
  type Range,
  type Text
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate
} from "@codemirror/view";
import { tableLivePreviewField } from "./live-preview-tables";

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

class HiddenFrontmatterWidget extends WidgetType {
  override eq(other: WidgetType): boolean {
    return other instanceof HiddenFrontmatterWidget;
  }

  override toDOM(): HTMLElement {
    const el = document.createElement("div");
    el.className = "ns-cm-hidden-frontmatter";
    el.setAttribute("aria-hidden", "true");
    return el;
  }
}

class BulletListWidget extends WidgetType {
  override eq(other: WidgetType): boolean {
    return other instanceof BulletListWidget;
  }

  override toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "ns-cm-list-bullet";
    span.textContent = "•";
    span.setAttribute("aria-hidden", "true");
    return span;
  }
}

class HorizontalRuleWidget extends WidgetType {
  override eq(other: WidgetType): boolean {
    return other instanceof HorizontalRuleWidget;
  }

  override toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "ns-cm-hr";
    span.setAttribute("role", "separator");
    span.setAttribute("aria-hidden", "true");
    return span;
  }
}

export interface FrontmatterBlockRange {
  from: number;
  to: number;
  endOffset: number;
  closeLineNumber: number;
}

/**
 * Detects a leading YAML frontmatter fence (`---\n...\n---`) at the top of a document.
 */
export function getFrontmatterBlockRange(doc: Text): FrontmatterBlockRange | null {
  if (doc.lines < 2 || doc.line(1).text.trim() !== "---") return null;
  const maxScan = Math.min(doc.lines, 80);
  for (let i = 2; i <= maxScan; i++) {
    const line = doc.line(i);
    if (line.text.trim() === "---") {
      return {
        from: 0,
        to: line.to,
        endOffset: i < doc.lines ? line.to + 1 : line.to,
        closeLineNumber: i
      };
    }
  }
  return null;
}

function buildFrontmatterFieldDecorations(doc: Text): DecorationSet {
  const fm = getFrontmatterBlockRange(doc);
  if (!fm || fm.closeLineNumber >= doc.lines) {
    // Only hide with block replace when there is at least one editable body line below;
    // if a legacy file contains solely frontmatter, skip block collapse so it stays editable.
    return Decoration.none;
  }
  return Decoration.set([
    Decoration.replace({
      block: true,
      widget: new HiddenFrontmatterWidget()
    }).range(0, fm.to)
  ]);
}

/**
 * CM6 StateField that permanently hides leading YAML frontmatter blocks (`---\n...\n---`)
 * using a block-level Decoration.replace (required by CM6 for multi-line/block replace).
 */
export const frontmatterHideField = StateField.define<DecorationSet>({
  create(state) {
    return buildFrontmatterFieldDecorations(state.doc);
  },
  update(value, tr) {
    if (!tr.docChanged) return value;
    return buildFrontmatterFieldDecorations(tr.state.doc);
  },
  provide: (field) => [
    EditorView.decorations.from(field),
    EditorView.atomicRanges.of((view) => view.state.field(field))
  ]
});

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
    case "ATXHeading5":
    case "ATXHeading6":
      return "ns-cm-h4";
    default:
      return null;
  }
}

export function collectLivePreviewDecorations(
  state: EditorState,
  visibleRanges: ReadonlyArray<{ from: number; to: number }>
): {
  decorations: DecorationSet;
  atomicHeaderMarks: DecorationSet;
} {
  const maxVisTo = visibleRanges.reduce((m, r) => Math.max(m, r.to), 0);
  const tree = ensureSyntaxTree(state, maxVisTo, 50) ?? syntaxTree(state);
  const fmRange = getFrontmatterBlockRange(state.doc);
  const fmEnd = fmRange ? fmRange.endOffset : 0;
  const decorations: Range<Decoration>[] = [];
  const atomicHeaderList: Range<Decoration>[] = [];
  const hiddenRanges: Array<{ from: number; to: number }> = [];
  const styledLines = new Set<number>();
  const codeRanges: Array<{ from: number; to: number }> = [];

  const pushHidden = (from: number, to: number, atomic = false) => {
    if (from >= to) return;
    if (hiddenRanges.some((r) => from < r.to && to > r.from)) return;
    hiddenRanges.push({ from, to });
    const deco = Decoration.replace({});
    decorations.push(deco.range(from, to));
    if (atomic) {
      atomicHeaderList.push(deco.range(from, to));
    }
  };

  const pushLineClass = (from: number, to: number, cls: string) => {
    let pos = from;
    while (pos <= to) {
      const line = state.doc.lineAt(pos);
      if (!styledLines.has(line.from)) {
        styledLines.add(line.from);
        decorations.push(Decoration.line({ class: cls }).range(line.from));
      }
      if (line.to >= to) break;
      pos = line.to + 1;
    }
  };

  for (const { from: visFrom, to: visTo } of visibleRanges) {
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

        // Permanently hide HeaderMark (`# ` .. `###### `) even when cursor/selection is inside the heading
        if (node.name === "HeaderMark") {
          const parent = node.node.parent;
          if (parent && headingClassForNode(parent.name)) {
            const line = state.doc.lineAt(node.from);
            const afterMark = state.sliceDoc(node.to, line.to);
            const spaceMatch = /^[ \t]+/.exec(afterMark);
            const hideTo = spaceMatch ? node.to + spaceMatch[0].length : node.to;
            pushHidden(line.from, hideTo, true);
          }
          return;
        }

        if (node.name === "Blockquote") {
          pushLineClass(Math.max(node.from, scanFrom), Math.min(node.to, visTo), "ns-cm-blockquote-line");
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

        if (node.name === "Table") {
          if (!selectionOverlapsLines(state, node.from, node.to)) {
            codeRanges.push({ from: node.from, to: node.to });
            return false;
          }
          return;
        }

        if (node.name === "BulletList" || node.name === "OrderedList") {
          pushLineClass(Math.max(node.from, scanFrom), Math.min(node.to, visTo), "ns-cm-list-line");
          return;
        }

        if (node.name === "ListMark") {
          const itemNode = node.node.parent;
          const listNode = itemNode?.parent;
          if (itemNode?.name === "ListItem" && listNode?.name === "BulletList") {
            const line = state.doc.lineAt(node.from);
            const afterMark = state.sliceDoc(node.to, line.to);
            if (
              !selectionOverlapsLines(state, line.from, line.to) &&
              !/^\s*\[[ xX]\]/.test(afterMark) &&
              !hiddenRanges.some((r) => node.from < r.to && node.to > r.from)
            ) {
              hiddenRanges.push({ from: node.from, to: node.to });
              decorations.push(
                Decoration.replace({ widget: new BulletListWidget() }).range(node.from, node.to)
              );
            }
          }
          return;
        }

        if (node.name === "HorizontalRule") {
          const line = state.doc.lineAt(node.from);
          pushLineClass(line.from, line.from, "ns-cm-hr-line");
          if (
            !selectionOverlapsLines(state, line.from, line.to) &&
            !hiddenRanges.some((r) => node.from < r.to && node.to > r.from)
          ) {
            hiddenRanges.push({ from: node.from, to: node.to });
            decorations.push(
              Decoration.replace({ widget: new HorizontalRuleWidget() }).range(node.from, node.to)
            );
          }
          return;
        }

        if (node.name === "FencedCode" || node.name === "CodeBlock" || node.name === "InlineCode") {
          codeRanges.push({ from: node.from, to: node.to });
          if (node.name === "InlineCode") {
            decorations.push(Decoration.mark({ class: "ns-cm-inline-code" }).range(node.from, node.to));
          } else {
            pushLineClass(Math.max(node.from, scanFrom), Math.min(node.to, visTo), "ns-cm-code-line");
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

  return {
    decorations: Decoration.set(decorations, true),
    atomicHeaderMarks: Decoration.set(atomicHeaderList, true)
  };
}

const livePreviewPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    atomicHeaderMarks: DecorationSet;
    constructor(view: EditorView) {
      const built = collectLivePreviewDecorations(view.state, view.visibleRanges);
      this.decorations = built.decorations;
      this.atomicHeaderMarks = built.atomicHeaderMarks;
    }
    update(update: ViewUpdate): void {
      if (
        update.docChanged ||
        update.viewportChanged ||
        update.selectionSet ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      ) {
        const built = collectLivePreviewDecorations(update.view.state, update.view.visibleRanges);
        this.decorations = built.decorations;
        this.atomicHeaderMarks = built.atomicHeaderMarks;
      }
    }
  },
  {
    decorations: (v) => v.decorations,
    provide: (plugin) =>
      EditorView.atomicRanges.of((view) => view.plugin(plugin)?.atomicHeaderMarks ?? Decoration.none)
  }
);

export function livePreviewExtension(enabled: boolean): Extension {
  if (!enabled) return [];
  return [frontmatterHideField, tableLivePreviewField, livePreviewPlugin];
}

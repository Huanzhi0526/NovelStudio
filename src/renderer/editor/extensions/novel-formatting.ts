import { syntaxTree } from "@codemirror/language";
import { RangeSetBuilder, type Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";

const HEADING_LINE_RE = /^[ \t]*#{1,6}(?:\s|$)/;
const BLOCKQUOTE_LINE_RE = /^[ \t]*>/;
const UNORDERED_LIST_RE = /^[ \t]*[-*+]\s+/;
const ORDERED_LIST_RE = /^[ \t]*\d+[.)]\s+/;
const HORIZONTAL_RULE_RE = /^[ \t]*(?:[-*_][ \t]*){3,}$/;
const FENCE_RE = /^[ \t]*(?:```|~~~)/;
const TABLE_ROW_RE = /^[ \t]*\|/;
const COMMENT_LINE_RE = /^[ \t]*(?:<!--|%%)/;

/**
 * Pure predicate deciding whether a single Markdown line should receive visual
 * two-character first-line indentation (`text-indent: 2em`) without altering document text.
 */
export function shouldIndentMarkdownLine(
  lineText: string,
  inFrontmatter = false,
  inCodeFence = false,
  inStructuredBlock = false
): boolean {
  if (inFrontmatter || inCodeFence || inStructuredBlock) return false;
  const trimmed = lineText.trim();
  if (trimmed === "---") return false;
  if (FENCE_RE.test(lineText)) return false;
  if (HEADING_LINE_RE.test(lineText)) return false;
  if (BLOCKQUOTE_LINE_RE.test(lineText)) return false;
  if (UNORDERED_LIST_RE.test(lineText)) return false;
  if (ORDERED_LIST_RE.test(lineText)) return false;
  if (HORIZONTAL_RULE_RE.test(lineText)) return false;
  if (TABLE_ROW_RE.test(lineText)) return false;
  if (COMMENT_LINE_RE.test(lineText)) return false;
  return true;
}

function getFrontmatterEndLine(view: EditorView): number {
  const doc = view.state.doc;
  if (doc.lines < 2) return 0;
  if (doc.line(1).text.trim() !== "---") return 0;
  const maxScan = Math.min(doc.lines, 80);
  for (let i = 2; i <= maxScan; i++) {
    if (doc.line(i).text.trim() === "---") {
      return i;
    }
  }
  return 0;
}

function isInsideNonProseBlock(view: EditorView, pos: number): { inCode: boolean; inStructured: boolean } {
  const tree = syntaxTree(view.state);
  let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(pos, 1);
  let inCode = false;
  let inStructured = false;
  while (node) {
    if (node.name === "FencedCode" || node.name === "CodeBlock") {
      inCode = true;
    } else if (
      node.name === "Table" ||
      node.name === "BulletList" ||
      node.name === "OrderedList"
    ) {
      inStructured = true;
    }
    node = node.parent;
  }
  return { inCode, inStructured };
}

function buildIndentDecorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const indentLineDeco = Decoration.line({ class: "ns-cm-indent-line" });
  const indentEmptyLineDeco = Decoration.line({ class: "ns-cm-indent-line ns-cm-indent-empty" });
  const fmEndLine = getFrontmatterEndLine(view);
  const visitedLines = new Set<number>();

  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to) {
      const line = view.state.doc.lineAt(pos);
      if (!visitedLines.has(line.number)) {
        visitedLines.add(line.number);
        const inFrontmatter = fmEndLine > 0 && line.number <= fmEndLine;
        const blockFlags = inFrontmatter
          ? { inCode: false, inStructured: false }
          : isInsideNonProseBlock(view, line.from);
        if (shouldIndentMarkdownLine(line.text, inFrontmatter, blockFlags.inCode, blockFlags.inStructured)) {
          builder.add(
            line.from,
            line.from,
            line.length === 0 ? indentEmptyLineDeco : indentLineDeco
          );
        }
      }
      if (line.to >= to) break;
      pos = line.to + 1;
    }
  }

  return builder.finish();
}

export function firstLineIndentExtension(enabled: boolean): Extension {
  if (!enabled) return [];
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = buildIndentDecorations(view);
      }
      update(update: ViewUpdate): void {
        if (
          update.docChanged ||
          update.viewportChanged ||
          syntaxTree(update.startState) !== syntaxTree(update.state)
        ) {
          this.decorations = buildIndentDecorations(update.view);
        }
      }
    },
    {
      decorations: (v) => v.decorations
    }
  );
}

export function typewriterExtension(enabled: boolean): Extension {
  if (!enabled) return [];
  return ViewPlugin.fromClass(
    class {
      private rafId = 0;

      update(update: ViewUpdate): void {
        if (!update.selectionSet && !update.docChanged) return;
        if (!update.view.hasFocus) return;
        const head = update.state.selection.main.head;
        if (this.rafId) cancelAnimationFrame(this.rafId);
        this.rafId = requestAnimationFrame(() => {
          this.rafId = 0;
          const scroller = update.view.scrollDOM;
          const coords = update.view.coordsAtPos(head);
          if (!coords || !scroller) return;
          const scrollerRect = scroller.getBoundingClientRect();
          const targetCenter = scrollerRect.top + scrollerRect.height * 0.48;
          const delta = coords.top - targetCenter;
          if (Math.abs(delta) > 6) {
            scroller.scrollTop += delta;
          }
        });
      }

      destroy(): void {
        if (this.rafId) {
          cancelAnimationFrame(this.rafId);
          this.rafId = 0;
        }
      }
    }
  );
}

import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { StateField, type EditorState, type Range, type Text } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";

export type TableAlign = "left" | "center" | "right" | null;

export interface ParsedTableCell {
  text: string;
  sourcePos: number;
}

export interface ParsedMarkdownTable {
  from: number;
  to: number;
  headers: ParsedTableCell[];
  alignments: TableAlign[];
  rows: ParsedTableCell[][];
}

const DELIMITER_ROW_RE = /^\|?[\s:|-]+\|?$/;
const INLINE_TOKEN_RE =
  /(\\([\\`*_~\[\]])|`[^`\n]+`|\[\[[^\]\n]+\]\]|\*\*(?:\\.|[^*\\\n])+\*\*|~~(?:\\.|[^~\\\n])+~~|\*(?:\\.|[^*\\\n])+\*)/;
const WRAP_STYLES: ReadonlyArray<{ mark: string; tag: "strong" | "del" | "em"; cls: string }> = [
  { mark: "**", tag: "strong", cls: "ns-cm-strong" },
  { mark: "~~", tag: "del", cls: "ns-cm-strike" },
  { mark: "*", tag: "em", cls: "ns-cm-emphasis" }
];

function getFrontmatterEndOffset(doc: Text): number {
  if (doc.lines < 2 || doc.line(1).text.trim() !== "---") return 0;
  const maxScan = Math.min(doc.lines, 80);
  for (let i = 2; i <= maxScan; i++) {
    const line = doc.line(i);
    if (line.text.trim() === "---") {
      return i < doc.lines ? line.to + 1 : line.to;
    }
  }
  return 0;
}

function selectionOverlapsRange(state: EditorState, from: number, to: number): boolean {
  for (const r of state.selection.ranges) {
    if (r.from <= to && r.to >= from) return true;
  }
  return false;
}

/**
 * Splits a GFM Markdown table row into cells while preserving pipes inside
 * escaped `\|`, inline backtick spans, and `[[Target|Alias]]` wikilinks.
 */
export function splitTableRowCells(lineText: string, lineFrom = 0): ParsedTableCell[] {
  const rawSegments: Array<{ raw: string; startIdx: number }> = [];
  let segStart = 0;
  let inCode = false;
  let inWikilink = false;

  for (let i = 0; i < lineText.length; i++) {
    const ch = lineText[i];
    if (ch === "\\" && i + 1 < lineText.length) { i += 1; continue; }
    if (ch === "`") { inCode = !inCode; continue; }
    if (inCode) continue;
    if (!inWikilink && ch === "[" && lineText[i + 1] === "[") { inWikilink = true; i += 1; continue; }
    if (inWikilink && ch === "]" && lineText[i + 1] === "]") { inWikilink = false; i += 1; continue; }
    if (!inWikilink && ch === "|") {
      rawSegments.push({ raw: lineText.slice(segStart, i), startIdx: segStart });
      segStart = i + 1;
    }
  }
  rawSegments.push({ raw: lineText.slice(segStart), startIdx: segStart });
  if (rawSegments.length > 1 && rawSegments[0].raw.trim() === "") rawSegments.shift();
  if (rawSegments.length > 1 && rawSegments[rawSegments.length - 1].raw.trim() === "") rawSegments.pop();

  return rawSegments.map((seg) => {
    const leadingWs = /^\s*/.exec(seg.raw)?.[0].length ?? 0;
    return { text: seg.raw.trim().replace(/\\\|/g, "|"), sourcePos: lineFrom + seg.startIdx + leadingWs };
  });
}

export function parseTableAlignments(delimiterLine: string): TableAlign[] {
  return splitTableRowCells(delimiterLine).map((cell) => {
    const t = cell.text.trim();
    if (t.startsWith(":") && t.endsWith(":")) return "center";
    if (t.endsWith(":")) return "right";
    if (t.startsWith(":")) return "left";
    return null;
  });
}

export function parseMarkdownTable(doc: Text, from: number, to: number): ParsedMarkdownTable | null {
  const startLine = doc.lineAt(from);
  const endLine = doc.lineAt(to);
  if (endLine.number - startLine.number < 1) return null;

  const headerLine = doc.line(startLine.number);
  const delimLine = doc.line(startLine.number + 1);
  if (!DELIMITER_ROW_RE.test(delimLine.text.trim())) return null;

  const headers = splitTableRowCells(headerLine.text, headerLine.from);
  const alignments = parseTableAlignments(delimLine.text);
  if (headers.length === 0 || alignments.length === 0) return null;

  const colCount = Math.max(headers.length, alignments.length);
  while (headers.length < colCount) headers.push({ text: "", sourcePos: headerLine.to });
  while (alignments.length < colCount) alignments.push(null);

  const rows: ParsedTableCell[][] = [];
  for (let ln = startLine.number + 2; ln <= endLine.number; ln++) {
    const line = doc.line(ln);
    const cells = splitTableRowCells(line.text, line.from);
    while (cells.length < colCount) cells.push({ text: "", sourcePos: line.to });
    rows.push(cells.slice(0, colCount));
  }

  return { from: startLine.from, to: endLine.to, headers: headers.slice(0, colCount), alignments, rows };
}

function appendInlineCellContent(parent: HTMLElement, rawText: string, depth = 0): void {
  let rest = rawText;
  while (rest.length > 0) {
    const match = INLINE_TOKEN_RE.exec(rest);
    if (!match || match.index === undefined) {
      parent.appendChild(document.createTextNode(rest));
      break;
    }
    if (match.index > 0) parent.appendChild(document.createTextNode(rest.slice(0, match.index)));
    const token = match[0];
    if (match[2]) {
      parent.appendChild(document.createTextNode(match[2]));
    } else if (token.startsWith("`") && token.endsWith("`")) {
      const code = document.createElement("code");
      code.className = "ns-cm-inline-code";
      code.textContent = token.slice(1, -1);
      parent.appendChild(code);
    } else if (token.startsWith("[[") && token.endsWith("]]")) {
      const inner = token.slice(2, -2);
      const pipeIdx = inner.indexOf("|");
      const rawTarget = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
      const displayText = (
        pipeIdx >= 0
          ? inner.slice(pipeIdx + 1).trim() || rawTarget.split(/[\\/]/).pop() || rawTarget
          : rawTarget.split(/[\\/]/).pop() || rawTarget
      ).replace(/\.md$/i, "");
      if (rawTarget && displayText) {
        const span = document.createElement("span");
        span.className = "ns-cm-wikilink";
        span.textContent = displayText;
        span.dataset.wikilinkTarget = rawTarget;
        span.dataset.wikilinkRaw = inner;
        span.title = `点击打开「${rawTarget}」（Ctrl/Cmd+点击右侧分屏打开）`;
        parent.appendChild(span);
      } else {
        parent.appendChild(document.createTextNode(token));
      }
    } else {
      const style = WRAP_STYLES.find((s) => token.startsWith(s.mark) && token.endsWith(s.mark));
      if (style) {
        const el = document.createElement(style.tag);
        el.className = style.cls;
        const inner = token.slice(style.mark.length, -style.mark.length);
        if (depth < 2) appendInlineCellContent(el, inner, depth + 1);
        else el.textContent = inner;
        parent.appendChild(el);
      } else {
        parent.appendChild(document.createTextNode(token));
      }
    }
    rest = rest.slice(match.index + token.length);
  }
}

function createTableRow(cells: readonly ParsedTableCell[], tag: "th" | "td", alignments: readonly TableAlign[]): HTMLTableRowElement {
  const tr = document.createElement("tr");
  cells.forEach((cell, idx) => {
    const cellEl = document.createElement(tag);
    if (tag === "th") (cellEl as HTMLTableCellElement).scope = "col";
    cellEl.dataset.sourcePos = String(cell.sourcePos);
    const align = alignments[idx];
    if (align) cellEl.style.textAlign = align;
    appendInlineCellContent(cellEl, cell.text);
    tr.appendChild(cellEl);
  });
  return tr;
}

export class MarkdownTableWidget extends WidgetType {
  constructor(
    readonly table: ParsedMarkdownTable,
    readonly rawSource: string
  ) {
    super();
  }

  override eq(other: WidgetType): boolean {
    return other instanceof MarkdownTableWidget && other.table.from === this.table.from && other.rawSource === this.rawSource;
  }

  override ignoreEvent(event: Event): boolean {
    const target = event.target as HTMLElement | null;
    if (event.type === "mousedown") return !target?.closest("[data-wikilink-target]");
    return event.type !== "mousemove" && event.type !== "mouseover" && event.type !== "mouseout";
  }

  override toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "ns-cm-table-wrap";
    wrap.setAttribute("role", "region");
    wrap.setAttribute("tabindex", "0");
    wrap.setAttribute("aria-label", "Markdown 表格");

    const tableEl = document.createElement("table");
    tableEl.className = "ns-cm-table";

    const thead = document.createElement("thead");
    thead.appendChild(createTableRow(this.table.headers, "th", this.table.alignments));
    tableEl.appendChild(thead);

    if (this.table.rows.length > 0) {
      const tbody = document.createElement("tbody");
      for (const row of this.table.rows) {
        tbody.appendChild(createTableRow(row, "td", this.table.alignments));
      }
      tableEl.appendChild(tbody);
    }

    tableEl.addEventListener("mousedown", (event) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("[data-wikilink-target]")) return;
      const cellEl = target?.closest<HTMLElement>("th, td");
      const rawPos = cellEl?.dataset.sourcePos;
      const parsedPos = rawPos ? Number.parseInt(rawPos, 10) : this.table.from;
      const clamped = Math.max(
        0,
        Math.min(view.state.doc.length, Number.isFinite(parsedPos) ? parsedPos : this.table.from)
      );
      event.preventDefault();
      event.stopPropagation();
      view.dispatch({
        selection: { anchor: clamped },
        effects: EditorView.scrollIntoView(clamped, { y: "nearest" })
      });
      view.focus();
    });

    wrap.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      const pos = Math.max(0, Math.min(view.state.doc.length, this.table.from));
      view.dispatch({
        selection: { anchor: pos },
        effects: EditorView.scrollIntoView(pos, { y: "nearest" })
      });
      view.focus();
    });

    wrap.appendChild(tableEl);
    return wrap;
  }
}

export function collectTableDecorations(state: EditorState): DecorationSet {
  const fmEnd = getFrontmatterEndOffset(state.doc);
  if (fmEnd >= state.doc.length) return Decoration.none;

  const tree = ensureSyntaxTree(state, state.doc.length, 50) ?? syntaxTree(state);
  const decorations: Range<Decoration>[] = [];

  tree.iterate({
    from: fmEnd,
    to: state.doc.length,
    enter(node) {
      if (node.name !== "Table") return;
      const startLine = state.doc.lineAt(node.from);
      const endLine = state.doc.lineAt(node.to);
      if (selectionOverlapsRange(state, startLine.from, endLine.to)) {
        for (let ln = startLine.number; ln <= endLine.number; ln++) {
          const line = state.doc.line(ln);
          decorations.push(Decoration.line({ class: "ns-cm-table-source-line" }).range(line.from));
        }
        return false;
      }

      if (startLine.text.slice(0, node.from - startLine.from).trim() === "") {
        const parsed = parseMarkdownTable(state.doc, startLine.from, endLine.to);
        if (parsed) {
          const rawSource = state.sliceDoc(parsed.from, parsed.to);
          decorations.push(
            Decoration.replace({
              block: true,
              widget: new MarkdownTableWidget(parsed, rawSource)
            }).range(parsed.from, parsed.to)
          );
          return false;
        }
      }
      return false;
    }
  });

  return Decoration.set(decorations, true);
}

export const tableLivePreviewField = StateField.define<DecorationSet>({
  create(state) {
    return collectTableDecorations(state);
  },
  update(value, tr) {
    if (!tr.docChanged && !tr.selection && syntaxTree(tr.startState) === syntaxTree(tr.state)) {
      return value;
    }
    return collectTableDecorations(tr.state);
  },
  provide: (field) => EditorView.decorations.from(field)
});

import { EditorState, Prec, type ChangeSpec, type Extension } from "@codemirror/state";
import { keymap, type EditorView } from "@codemirror/view";
import {
  getLineHeadingLevel,
  setLineHeadingLevel,
  type EditorHeadingLevel
} from "../../../shared/editor-formatting";
import { getFrontmatterBlockRange } from "./live-preview";

const HEADING_PREFIX_CAPTURE_RE = /^([ ]{0,3}#{1,6}[ \t]+)/;

export function getHiddenHeadingPrefixLength(lineText: string): number {
  const match = HEADING_PREFIX_CAPTURE_RE.exec(lineText);
  return match ? match[1].length : 0;
}

export function getHeadingPrefixInfo(
  lineText: string
): { level: EditorHeadingLevel; prefixLength: number } | null {
  const level = getLineHeadingLevel(lineText);
  if (level === 0) return null;
  const prefixLength = getHiddenHeadingPrefixLength(lineText);
  if (prefixLength <= 0) return null;
  return { level, prefixLength };
}

export function handleHeadingBackspace(view: EditorView): boolean {
  const { state } = view;
  const sel = state.selection.main;
  if (!sel.empty) return false;

  const line = state.doc.lineAt(sel.head);
  const info = getHeadingPrefixInfo(line.text);
  if (info && sel.head === line.from + info.prefixLength) {
    view.dispatch({
      changes: { from: line.from, to: line.from + info.prefixLength, insert: "" },
      selection: { anchor: line.from },
      scrollIntoView: true,
      userEvent: "delete.backward"
    });
    return true;
  }

  const fm = getFrontmatterBlockRange(state.doc);
  if (fm && fm.closeLineNumber < state.doc.lines && sel.head <= fm.endOffset) {
    return true;
  }

  return false;
}

export function handleHeadingEnter(view: EditorView): boolean {
  const { state } = view;
  const sel = state.selection.main;
  if (!sel.empty) return false;

  const line = state.doc.lineAt(sel.head);
  const info = getHeadingPrefixInfo(line.text);
  if (!info) return false;

  if (sel.head <= line.from + info.prefixLength) {
    view.dispatch({
      changes: { from: line.from, to: line.from, insert: "\n" },
      selection: { anchor: line.from + 1 + info.prefixLength },
      scrollIntoView: true,
      userEvent: "input"
    });
    return true;
  }

  if (sel.head === line.to) {
    view.dispatch({
      changes: { from: line.to, to: line.to, insert: "\n" },
      selection: { anchor: line.to + 1 },
      scrollIntoView: true,
      userEvent: "input"
    });
    return true;
  }

  return false;
}

function handleHeadingArrowLeft(view: EditorView): boolean {
  const { state } = view;
  const sel = state.selection.main;
  if (!sel.empty) return false;

  const fm = getFrontmatterBlockRange(state.doc);
  const fmEnd = fm && fm.closeLineNumber < state.doc.lines ? fm.endOffset : 0;

  const line = state.doc.lineAt(sel.head);
  const info = getHeadingPrefixInfo(line.text);
  if (info && sel.head === line.from + info.prefixLength) {
    if (line.number > 1 && line.from - 1 >= fmEnd) {
      view.dispatch({
        selection: { anchor: line.from - 1 },
        scrollIntoView: true
      });
    }
    return true;
  }

  if (fmEnd > 0 && sel.head <= fmEnd) {
    return true;
  }

  return false;
}

function handleFrontmatterArrowUp(view: EditorView): boolean {
  const { state } = view;
  const sel = state.selection.main;
  if (!sel.empty) return false;
  const fm = getFrontmatterBlockRange(state.doc);
  if (!fm || fm.closeLineNumber >= state.doc.lines) return false;
  const line = state.doc.lineAt(sel.head);
  if (line.number <= fm.closeLineNumber) {
    return true;
  }
  if (line.number === fm.closeLineNumber + 1) {
    try {
      const moved = view.moveVertically(sel, false);
      if (moved.head < sel.head && moved.head >= fm.endOffset) {
        return false;
      }
    } catch {
      // Fallback for headless test environments without visual line layout.
    }
    return true;
  }
  return false;
}

function handleHeadingHome(view: EditorView): boolean {
  const { state } = view;
  const sel = state.selection.main;
  if (!sel.empty) return false;

  const line = state.doc.lineAt(sel.head);
  const info = getHeadingPrefixInfo(line.text);
  if (!info) return false;

  const visualStart = line.from + info.prefixLength;
  if (sel.head !== visualStart) {
    view.dispatch({
      selection: { anchor: visualStart },
      scrollIntoView: true
    });
  }
  return true;
}

function handleHeadingDelete(view: EditorView): boolean {
  const { state } = view;
  const sel = state.selection.main;
  if (!sel.empty) return false;

  const line = state.doc.lineAt(sel.head);
  if (sel.head === line.to && line.number < state.doc.lines && line.text.length > 0) {
    const nextLine = state.doc.line(line.number + 1);
    const nextInfo = getHeadingPrefixInfo(nextLine.text);
    if (nextInfo) {
      view.dispatch({
        changes: { from: line.to, to: nextLine.from + nextInfo.prefixLength, insert: "" },
        selection: { anchor: line.to },
        scrollIntoView: true,
        userEvent: "delete.forward"
      });
      return true;
    }
  }
  return false;
}

const writerInputGuardFilter = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !tr.isUserEvent("input.type")) return tr;

  let singleChange: { fromA: number; toA: number; insert: string } | null = null;
  let changeCount = 0;
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    changeCount += 1;
    singleChange = { fromA, toA, insert: inserted.toString() };
  });

  if (changeCount !== 1 || !singleChange) return tr;
  const ch = singleChange as { fromA: number; toA: number; insert: string };
  if (ch.fromA !== ch.toA || ch.insert.length === 0) return tr;

  const startDoc = tr.startState.doc;
  const fm = getFrontmatterBlockRange(startDoc);
  if (fm && fm.closeLineNumber < startDoc.lines && ch.fromA < fm.endOffset) {
    const shifted = fm.endOffset;
    return {
      changes: { from: shifted, to: shifted, insert: ch.insert },
      selection: { anchor: shifted + ch.insert.length },
      scrollIntoView: true
    };
  }

  const line = startDoc.lineAt(ch.fromA);
  const info = getHeadingPrefixInfo(line.text);
  if (info && ch.fromA >= line.from && ch.fromA < line.from + info.prefixLength) {
    const shifted = line.from + info.prefixLength;
    return {
      changes: { from: shifted, to: shifted, insert: ch.insert },
      selection: { anchor: shifted + ch.insert.length },
      scrollIntoView: true
    };
  }

  return tr;
});

/**
 * Returns the heading level of the active selection when all covered lines share the same
 * level, or the head line's level if mixed.
 */
export function getSelectionHeadingLevel(state: EditorState): EditorHeadingLevel {
  const sel = state.selection.main;
  const startLine = state.doc.lineAt(sel.from).number;
  const endPos = sel.empty ? sel.to : Math.max(sel.from, sel.to - 1);
  const endLine = state.doc.lineAt(endPos).number;
  const firstLevel = getLineHeadingLevel(state.doc.line(startLine).text);
  for (let n = startLine + 1; n <= endLine; n++) {
    if (getLineHeadingLevel(state.doc.line(n).text) !== firstLevel) {
      return getLineHeadingLevel(state.doc.lineAt(sel.head).text);
    }
  }
  return firstLevel;
}

/**
 * Applies a 4-tier heading level (0=body, 1=H1, 2=H2, 3=H3) to all lines covered by the main selection.
 */
export function applyHeadingLevelInView(
  view: EditorView,
  level: EditorHeadingLevel
): boolean {
  const { state } = view;
  const sel = state.selection.main;
  const startLineNum = state.doc.lineAt(sel.from).number;
  const endPos = sel.empty ? sel.to : Math.max(sel.from, sel.to - 1);
  const endLineNum = state.doc.lineAt(endPos).number;

  const changes: ChangeSpec[] = [];
  const lineDeltas: Array<{ lineFrom: number; oldPrefixLen: number; newPrefixLen: number; delta: number }> = [];

  for (let n = startLineNum; n <= endLineNum; n++) {
    const line = state.doc.line(n);
    const nextText = setLineHeadingLevel(line.text, level);
    if (nextText !== line.text) {
      const oldPrefixLen = getHiddenHeadingPrefixLength(line.text);
      const newPrefixLen = getHiddenHeadingPrefixLength(nextText);
      changes.push({ from: line.from, to: line.to, insert: nextText });
      lineDeltas.push({
        lineFrom: line.from,
        oldPrefixLen,
        newPrefixLen,
        delta: nextText.length - line.text.length
      });
    }
  }

  if (changes.length === 0) return false;

  const mapEndpoint = (pos: number): number => {
    let shift = 0;
    for (const d of lineDeltas) {
      if (pos < d.lineFrom) break;
      const lineEndOld = d.lineFrom + d.oldPrefixLen;
      if (pos <= lineEndOld) {
        return d.lineFrom + shift + d.newPrefixLen;
      }
      shift += d.delta;
    }
    return Math.max(0, pos + shift);
  };

  const nextAnchor = mapEndpoint(sel.anchor);
  const nextHead = mapEndpoint(sel.head);

  view.dispatch({
    changes,
    selection: { anchor: nextAnchor, head: nextHead },
    userEvent: "input.format"
  });
  return true;
}

/**
 * Provides writer-intuitive keyboard behavior when heading `# ` prefixes and YAML frontmatter
 * are permanently hidden: Backspace at visual start demotes heading to body, Enter creates
 * a plain body line, and cursor/input cannot drift into hidden `# ` or YAML blocks.
 */
export function writerKeymapExtension(enabled: boolean): Extension {
  if (!enabled) return [];
  return [
    Prec.high(
      keymap.of([
        { key: "Backspace", run: handleHeadingBackspace },
        { key: "Enter", run: handleHeadingEnter },
        { key: "ArrowLeft", run: handleHeadingArrowLeft },
        { key: "ArrowUp", run: handleFrontmatterArrowUp },
        { key: "Home", run: handleHeadingHome },
        { key: "Delete", run: handleHeadingDelete }
      ])
    ),
    writerInputGuardFilter
  ];
}

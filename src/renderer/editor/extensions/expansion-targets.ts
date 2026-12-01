import { isolateHistory } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import {
  enclosingExpansionPair,
  expansionSelection,
  findNextExpansionMatch
} from "../../../shared/expansion-selection";
import type { ExpansionMatch, ExpansionSyntaxOptions } from "../../../shared/types";
import {
  programmaticPreviewAnnotation,
  setInlinePreviewEffect
} from "./inline-preview-field";

export interface EditorExpansionTarget extends ExpansionMatch {
  wasCollapsed: boolean;
  originalSlice: string;
}

export function findExpansionTargetInView(
  view: EditorView,
  syntaxOptions?: ExpansionSyntaxOptions
): EditorExpansionTarget | null {
  const state = view.state;
  const ranges = state.selection.ranges;
  if (ranges.length !== 1) return null;

  const { from, to, empty } = ranges[0];
  if (!empty) {
    const start = Math.max(0, from - 2);
    const end = Math.min(state.doc.length, to + 2);
    const slice = state.sliceDoc(start, end);
    const match =
      expansionSelection(slice, from - start, to - start, syntaxOptions) ??
      (syntaxOptions?.syntax === "double"
        ? expansionSelection(slice, from - start, to - start, {
            syntax: "prefixed",
            prefix: syntaxOptions.prefix ?? "AI"
          })
        : null);
    if (!match) return null;
    const absFrom = match.from + start;
    const absTo = match.to + start;
    return {
      from: absFrom,
      to: absTo,
      prompt: match.prompt,
      wasCollapsed: false,
      originalSlice: state.sliceDoc(absFrom, absTo)
    };
  }

  const line = state.doc.lineAt(from);
  const match =
    enclosingExpansionPair(line.text, from - line.from, syntaxOptions) ??
    (syntaxOptions?.syntax === "double"
      ? enclosingExpansionPair(line.text, from - line.from, {
          syntax: "prefixed",
          prefix: syntaxOptions.prefix ?? "AI"
        })
      : null);
  if (!match) return null;
  const absFrom = line.from + match.from;
  const absTo = line.from + match.to;
  return {
    from: absFrom,
    to: absTo,
    prompt: match.prompt,
    wasCollapsed: true,
    originalSlice: state.sliceDoc(absFrom, absTo)
  };
}

/**
 * Resolves an explicit bracketed selection `[from, to]` into an expansion target
 * without requiring an `AI:` prefix or double-bracket syntax.
 */
export function findExplicitBracketTargetInView(
  view: EditorView,
  from: number,
  to: number,
  syntaxOptions?: ExpansionSyntaxOptions
): EditorExpansionTarget | null {
  const doc = view.state.doc;
  const start = Math.max(0, Math.min(doc.length, Math.min(from, to)));
  const end = Math.max(0, Math.min(doc.length, Math.max(from, to)));
  let tFrom = start;
  let tTo = end;
  while (tFrom < tTo && /\s/.test(view.state.sliceDoc(tFrom, tFrom + 1))) tFrom++;
  while (tTo > tFrom && /\s/.test(view.state.sliceDoc(tTo - 1, tTo))) tTo--;
  if (tFrom >= tTo) return null;

  const slice = view.state.sliceDoc(tFrom, tTo);
  const prefix = syntaxOptions?.prefix?.trim() || "AI";
  const match =
    expansionSelection(slice, 0, slice.length, { syntax: "prefixed", prefix }) ??
    expansionSelection(slice, 0, slice.length, { syntax: "double" }) ??
    expansionSelection(slice, 0, slice.length, { syntax: "paren" });
  if (!match) return null;

  const absFrom = tFrom + match.from;
  const absTo = tFrom + match.to;
  return {
    from: absFrom,
    to: absTo,
    prompt: match.prompt,
    wasCollapsed: false,
    originalSlice: view.state.sliceDoc(absFrom, absTo)
  };
}

export function findNextExpansionTargetInView(
  view: EditorView,
  syntaxOptions?: ExpansionSyntaxOptions
): EditorExpansionTarget | null {
  const docText = view.state.doc.toString();
  const cursorOffset = view.state.selection.main.head;
  const match = findNextExpansionMatch(docText, cursorOffset, syntaxOptions);
  if (!match) return null;
  return {
    from: match.from,
    to: match.to,
    prompt: match.prompt,
    wasCollapsed: true,
    originalSlice: view.state.sliceDoc(match.from, match.to)
  };
}

export function selectExpansionRangeInView(view: EditorView, from: number, to: number): void {
  view.dispatch({
    selection: { anchor: from, head: to },
    scrollIntoView: true
  });
}

export function applyAtomicExpansion(
  view: EditorView,
  params: { from: number; to: number; originalSlice: string; insertText: string }
): { ok: boolean; error?: string } {
  const { from, to, originalSlice, insertText } = params;
  if (view.state.readOnly) {
    return { ok: false, error: "当前编辑器处于只读状态，无法替换。" };
  }
  if (to > view.state.doc.length || view.state.sliceDoc(from, to) !== originalSlice) {
    return { ok: false, error: "正文或括号选区已发生变化，请重新触发扩写。" };
  }
  const normalized = view.state.toText(insertText);
  const end = from + normalized.length;
  view.dispatch({
    changes: { from, to, insert: normalized },
    selection: { anchor: end },
    scrollIntoView: true,
    userEvent: "input.expand",
    effects: setInlinePreviewEffect.of(null),
    annotations: [isolateHistory.of("full"), programmaticPreviewAnnotation.of(true)]
  });
  return { ok: true };
}

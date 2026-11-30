import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";

const novelEditorBaseTheme = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "transparent",
    color: "var(--text-primary)",
    fontSize: "var(--editor-font-size)"
  },
  "&.cm-focused": {
    outline: "none"
  },
  ".cm-scroller": {
    overflow: "auto",
    fontFamily: "var(--font-editor)",
    lineHeight: "var(--editor-line-height)",
    letterSpacing: "var(--editor-letter-spacing)"
  },
  ".cm-content": {
    width: "100%",
    maxWidth: "calc(var(--editor-measure) + 96px)",
    margin: "0 auto",
    padding: "48px 48px 40vh",
    caretColor: "var(--accent-primary)",
    minHeight: "100%"
  },
  ".cm-line": {
    padding: "1px 2px",
    wordBreak: "break-word"
  },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--accent-primary)",
    borderLeftWidth: "2px"
  },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
    {
      backgroundColor: "var(--selection-bg)"
    },
  ".cm-activeLine": {
    backgroundColor: "transparent"
  },
  ".cm-matchingBracket, .cm-nonmatchingBracket": {
    backgroundColor: "var(--accent-soft)",
    color: "var(--accent-text)",
    borderRadius: "2px"
  },
  ".cm-tooltip": {
    backgroundColor: "var(--bg-surface)",
    color: "var(--text-primary)",
    border: "1px solid var(--border-default)",
    borderRadius: "var(--radius-md)",
    boxShadow: "var(--shadow-lg)",
    fontFamily: "var(--font-sans)"
  },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: "var(--bg-active)",
    color: "var(--accent-text)"
  }
});

const novelHighlightStyle = HighlightStyle.define([
  { tag: tags.heading1, fontWeight: "700", color: "var(--text-primary)" },
  { tag: tags.heading2, fontWeight: "700", color: "var(--text-primary)" },
  { tag: tags.heading3, fontWeight: "600", color: "var(--text-primary)" },
  { tag: tags.strong, fontWeight: "700" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through", color: "var(--text-muted)" },
  { tag: tags.monospace, fontFamily: "var(--font-mono)", fontSize: "0.9em" },
  { tag: tags.quote, color: "var(--text-secondary)" },
  { tag: tags.link, color: "var(--accent-text)" },
  { tag: tags.meta, color: "var(--text-muted)" },
  { tag: tags.processingInstruction, color: "var(--text-muted)" }
]);

export function createNovelEditorTheme(): Extension {
  return [novelEditorBaseTheme, syntaxHighlighting(novelHighlightStyle)];
}

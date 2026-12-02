import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";

const novelEditorBaseTheme = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "transparent",
    color: "var(--text-primary)",
    fontSize: "var(--editor-font-size)",
    caretColor: "var(--accent-primary)"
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
    width: "var(--editor-page-width, min(88%, 900px))",
    maxWidth: "100%",
    margin: "0 auto",
    padding: "44px var(--editor-page-pad-x, clamp(24px, 4.5vw, 56px)) 40vh",
    caretColor: "var(--accent-primary)",
    minHeight: "100%"
  },
  ".cm-line": {
    padding: "0 2px",
    lineHeight: "var(--editor-line-stride, var(--editor-line-height))",
    fontWeight: "var(--editor-font-weight, 400)",
    wordBreak: "break-word"
  },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--accent-primary)",
    borderLeftWidth: "2px"
  },
  ".cm-content ::selection, .cm-content *::selection": {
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

import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { bracketMatching } from "@codemirror/language";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Annotation, Compartment, EditorState, Transaction, type Extension } from "@codemirror/state";
import { EditorView, highlightSpecialChars, keymap } from "@codemirror/view";
import { cjkEmphasisMarkdownExtension } from "./extensions/cjk-emphasis-extension";
import { colorMarkExtension } from "./extensions/color-mark";
import { createNovelEditorTheme } from "./extensions/editor-theme";
import { headingFoldExtension } from "./extensions/heading-fold";
import { livePreviewExtension } from "./extensions/live-preview";
import { firstLineIndentExtension, typewriterExtension } from "./extensions/novel-formatting";
import { writerKeymapExtension } from "./extensions/writer-keymap";

export const externalSyncAnnotation = Annotation.define<boolean>();
export { Transaction };

export interface EditorCompartments {
  live: Compartment;
  writerKeymap: Compartment;
  indent: Compartment;
  typewriter: Compartment;
  plugins: Compartment;
  scrollMargins: Compartment;
}

export function createEditorCompartments(): EditorCompartments {
  return {
    live: new Compartment(),
    writerKeymap: new Compartment(),
    indent: new Compartment(),
    typewriter: new Compartment(),
    plugins: new Compartment(),
    scrollMargins: new Compartment()
  };
}

export function createNovelEditorState(params: {
  initialContent: string;
  initialSelection?: { anchor: number; head: number };
  compartments: EditorCompartments;
  livePreview: boolean;
  firstLineIndent: boolean;
  typewriterMode: boolean;
  pluginExtensions?: Extension[];
  onDocChanged: (nextContent: string) => void;
  onSelectionChanged?: (anchor: number, head: number) => void;
}): EditorState {
  const { compartments } = params;
  const docLen = params.initialContent.length;
  const clampedSelection = params.initialSelection
    ? {
        anchor: Math.max(0, Math.min(docLen, params.initialSelection.anchor)),
        head: Math.max(0, Math.min(docLen, params.initialSelection.head))
      }
    : undefined;

  return EditorState.create({
    doc: params.initialContent,
    ...(clampedSelection ? { selection: clampedSelection } : {}),
    extensions: [
      history(),
      compartments.writerKeymap.of(writerKeymapExtension(params.livePreview)),
      keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
      markdown({ base: markdownLanguage, extensions: [cjkEmphasisMarkdownExtension] }),
      EditorView.lineWrapping,
      highlightSpecialChars(),
      bracketMatching(),
      highlightSelectionMatches(),
      createNovelEditorTheme(),
      compartments.live.of([
        livePreviewExtension(params.livePreview),
        colorMarkExtension(params.livePreview)
      ]),
      headingFoldExtension(),
      compartments.indent.of(firstLineIndentExtension(params.firstLineIndent)),
      compartments.typewriter.of(typewriterExtension(params.typewriterMode)),
      compartments.plugins.of(params.pluginExtensions ?? []),
      compartments.scrollMargins.of([]),
      EditorView.updateListener.of((update) => {
        if (
          update.docChanged &&
          !update.transactions.some((tr) => tr.annotation(externalSyncAnnotation))
        ) {
          params.onDocChanged(update.state.doc.toString());
        }
        if ((update.selectionSet || update.docChanged) && params.onSelectionChanged) {
          const sel = update.state.selection.main;
          params.onSelectionChanged(sel.anchor, sel.head);
        }
      })
    ]
  });
}

export function reconfigureNovelEditor(
  view: EditorView,
  compartments: EditorCompartments,
  params: {
    livePreview: boolean;
    firstLineIndent: boolean;
    typewriterMode: boolean;
    pluginExtensions?: Extension[];
  }
): void {
  view.dispatch({
    effects: [
      compartments.live.reconfigure([
        livePreviewExtension(params.livePreview),
        colorMarkExtension(params.livePreview)
      ]),
      compartments.writerKeymap.reconfigure(writerKeymapExtension(params.livePreview)),
      compartments.indent.reconfigure(firstLineIndentExtension(params.firstLineIndent)),
      compartments.typewriter.reconfigure(typewriterExtension(params.typewriterMode)),
      ...(params.pluginExtensions !== undefined
        ? [compartments.plugins.reconfigure(params.pluginExtensions)]
        : [])
    ]
  });
}

export function reconfigureExpansionScrollMargins(
  view: EditorView,
  compartments: EditorCompartments,
  active: boolean
): void {
  view.dispatch({
    effects: compartments.scrollMargins.reconfigure(
      active ? EditorView.scrollMargins.of(() => ({ bottom: 88 })) : []
    )
  });
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fallback below
    }
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

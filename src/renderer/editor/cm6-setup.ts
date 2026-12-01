import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { bracketMatching } from "@codemirror/language";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Annotation, Compartment, EditorState, Transaction } from "@codemirror/state";
import { drawSelection, EditorView, highlightSpecialChars, keymap } from "@codemirror/view";

export const externalSyncAnnotation = Annotation.define<boolean>();
export { Transaction };
import type {
  BookNoteIndexItem,
  EntityDictionaryItem,
  ExpansionTriggerSyntax
} from "../../shared/types";
import { createNovelEditorTheme } from "./extensions/editor-theme";
import { entityHighlightExtension } from "./extensions/entity-highlight";
import { expansionHighlightExtension } from "./extensions/expansion-highlight";
import { inlineExpansionPreviewExtension } from "./extensions/inline-preview-field";
import { livePreviewExtension } from "./extensions/live-preview";
import { firstLineIndentExtension, typewriterExtension } from "./extensions/novel-formatting";
import {
  wikiLinkClickExtension,
  wikiLinkCompletionExtension
} from "./extensions/wikilink-completion";

export interface EditorCompartments {
  live: Compartment;
  indent: Compartment;
  entity: Compartment;
  typewriter: Compartment;
  expHighlight: Compartment;
  scrollMargins: Compartment;
}

export function createEditorCompartments(): EditorCompartments {
  return {
    live: new Compartment(),
    indent: new Compartment(),
    entity: new Compartment(),
    typewriter: new Compartment(),
    expHighlight: new Compartment(),
    scrollMargins: new Compartment()
  };
}

export function createNovelEditorState(params: {
  initialContent: string;
  initialSelection?: { anchor: number; head: number };
  compartments: EditorCompartments;
  livePreview: boolean;
  firstLineIndent: boolean;
  entityHighlightEnabled: boolean;
  typewriterMode: boolean;
  isManuscript: boolean;
  expansionSyntax: ExpansionTriggerSyntax;
  expansionPrefix: string;
  getNotes: () => ReadonlyArray<BookNoteIndexItem>;
  getEntities: () => ReadonlyArray<EntityDictionaryItem>;
  onOpenLink: (relPath: string, opts: { splitRight: boolean }) => void;
  onDocChanged: (nextContent: string) => void;
  onSelectionChanged?: (anchor: number, head: number) => void;
}): EditorState {
  const { compartments } = params;
  const expansionOptions = { syntax: params.expansionSyntax, prefix: params.expansionPrefix };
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
      keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
      markdown({ base: markdownLanguage }),
      EditorView.lineWrapping,
      highlightSpecialChars(),
      drawSelection(),
      bracketMatching(),
      highlightSelectionMatches(),
      createNovelEditorTheme(),
      compartments.live.of(livePreviewExtension(params.livePreview)),
      compartments.indent.of(firstLineIndentExtension(params.firstLineIndent)),
      compartments.entity.of(
        entityHighlightExtension({
          enabled: params.entityHighlightEnabled,
          isManuscript: params.isManuscript,
          getEntities: params.getEntities,
          expansionOptions
        })
      ),
      compartments.typewriter.of(typewriterExtension(params.typewriterMode)),
      compartments.expHighlight.of(expansionHighlightExtension(expansionOptions)),
      compartments.scrollMargins.of([]),
      wikiLinkCompletionExtension(params.getNotes),
      wikiLinkClickExtension({
        getNotes: params.getNotes,
        onOpenLink: params.onOpenLink
      }),
      inlineExpansionPreviewExtension,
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
    entityHighlightEnabled: boolean;
    typewriterMode: boolean;
    isManuscript: boolean;
    expansionSyntax: ExpansionTriggerSyntax;
    expansionPrefix: string;
    getEntities: () => ReadonlyArray<EntityDictionaryItem>;
  }
): void {
  const expansionOptions = { syntax: params.expansionSyntax, prefix: params.expansionPrefix };
  view.dispatch({
    effects: [
      compartments.live.reconfigure(livePreviewExtension(params.livePreview)),
      compartments.indent.reconfigure(firstLineIndentExtension(params.firstLineIndent)),
      compartments.entity.reconfigure(
        entityHighlightExtension({
          enabled: params.entityHighlightEnabled,
          isManuscript: params.isManuscript,
          getEntities: params.getEntities,
          expansionOptions
        })
      ),
      compartments.typewriter.reconfigure(typewriterExtension(params.typewriterMode)),
      compartments.expHighlight.reconfigure(expansionHighlightExtension(expansionOptions))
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

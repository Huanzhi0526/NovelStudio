import { Annotation, StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";

export type InlineExpansionStatus = "generating" | "ready" | "editing";

export interface InlineExpansionPreviewState {
  from: number;
  to: number;
  originalSlice: string;
  status: InlineExpansionStatus;
  draftText: string;
  promptPreview?: string;
}

export interface InlinePreviewCallbacks {
  getDraftText: () => string;
  onDraftChange: (nextText: string) => void;
  onCommit: () => void;
  onExitEdit: () => void;
  onExternalClear: () => void;
}

export const setInlinePreviewEffect = StateEffect.define<InlineExpansionPreviewState | null>();
export const programmaticPreviewAnnotation = Annotation.define<boolean>();

const viewCallbacks = new WeakMap<EditorView, InlinePreviewCallbacks>();

export function registerInlinePreviewCallbacks(
  view: EditorView,
  callbacks: InlinePreviewCallbacks | null
): void {
  if (callbacks) {
    viewCallbacks.set(view, callbacks);
  } else {
    viewCallbacks.delete(view);
  }
}

export function extractPromptPreview(originalSlice: string, promptOverride?: string): string {
  let raw = (promptOverride ?? "").trim();
  if (!raw) {
    let s = (originalSlice ?? "").trim();
    if ((s.startsWith("((") && s.endsWith("))")) || (s.startsWith("（（") && s.endsWith("））"))) {
      s = s.slice(2, -2).trim();
    } else if ((s.startsWith("(") && s.endsWith(")")) || (s.startsWith("（") && s.endsWith("）"))) {
      s = s.slice(1, -1).trim();
    }
    const prefixMatch = s.match(/^[A-Za-z0-9_\u4e00-\u9fa5]{1,12}\s*[:：]\s*([\s\S]+)$/);
    if (prefixMatch) s = prefixMatch[1].trim();
    raw = s;
  }
  const compact = raw.replace(/\s+/g, " ").trim();
  if (!compact) return "扩写片段";
  return compact.length <= 18 ? compact : `${compact.slice(0, 18)}…`;
}

function autoSizeTextarea(textarea: HTMLTextAreaElement): void {
  textarea.style.height = "auto";
  textarea.style.height = `${Math.max(72, textarea.scrollHeight)}px`;
}

export class InlineExpansionWidget extends WidgetType {
  constructor(
    readonly status: InlineExpansionStatus,
    readonly draftText: string,
    readonly promptPreview = ""
  ) {
    super();
  }

  override eq(other: WidgetType): boolean {
    if (!(other instanceof InlineExpansionWidget) || other.status !== this.status) return false;
    if (this.status === "generating") {
      return other.promptPreview === this.promptPreview && other.draftText === this.draftText;
    }
    return other.draftText === this.draftText;
  }

  override updateDOM(dom: HTMLElement, view: EditorView): boolean {
    if (this.status === "editing" && dom instanceof HTMLTextAreaElement) {
      const nextValue = viewCallbacks.get(view)?.getDraftText() ?? this.draftText;
      if (dom.value !== nextValue) {
        dom.value = nextValue;
        autoSizeTextarea(dom);
      }
      return true;
    }
    if (
      this.status === "generating" &&
      this.draftText &&
      dom.classList.contains("ns-inline-preview-prose") &&
      dom.classList.contains("is-streaming")
    ) {
      const firstNode = dom.firstChild;
      if (firstNode && firstNode.nodeType === Node.TEXT_NODE) {
        firstNode.textContent = this.draftText;
        return true;
      }
    }
    return false;
  }

  override ignoreEvent(): boolean {
    return true;
  }

  override toDOM(view: EditorView): HTMLElement {
    const callbacks = viewCallbacks.get(view);

    if (this.status === "generating") {
      if (this.draftText) {
        const wrap = document.createElement("span");
        wrap.className = "ns-inline-preview-prose is-streaming";
        wrap.setAttribute("role", "status");
        wrap.textContent = this.draftText;
        const cursor = document.createElement("span");
        cursor.className = "ns-spinner-xs";
        cursor.style.marginLeft = "6px";
        wrap.appendChild(cursor);
        return wrap;
      }
      const span = document.createElement("span");
      span.className = "ns-inline-generating";
      span.setAttribute("role", "status");
      const spinner = document.createElement("span");
      spinner.className = "ns-spinner-xs";
      span.appendChild(spinner);
      const label = this.promptPreview
        ? ` 正在扩写：「${this.promptPreview}」`
        : " 正在生成扩写预览…";
      span.appendChild(document.createTextNode(label));
      return span;
    }

    if (this.status === "editing") {
      const textarea = document.createElement("textarea");
      textarea.className = "ns-inline-preview-editor";
      textarea.value = callbacks?.getDraftText() ?? this.draftText;
      textarea.placeholder = "微调扩写正文…";
      textarea.setAttribute("aria-label", "微调 AI 扩写预览正文");

      textarea.addEventListener("input", () => {
        autoSizeTextarea(textarea);
        callbacks?.onDraftChange(textarea.value);
      });

      textarea.addEventListener("keydown", (event: KeyboardEvent) => {
        if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
          event.preventDefault();
          event.stopPropagation();
          callbacks?.onCommit();
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          callbacks?.onExitEdit();
        }
      });

      requestAnimationFrame(() => {
        if (!textarea.isConnected) return;
        autoSizeTextarea(textarea);
        textarea.focus();
        const len = textarea.value.length;
        textarea.setSelectionRange(len, len);
      });

      return textarea;
    }

    const span = document.createElement("span");
    span.className = "ns-inline-preview-prose";
    span.title = "AI 扩写预览（待确认）";
    span.textContent = this.draftText;
    return span;
  }
}

export function buildInlinePreviewDecorations(
  preview: InlineExpansionPreviewState | null
): DecorationSet {
  if (!preview || preview.from >= preview.to) return Decoration.none;
  const promptPreview = preview.promptPreview ?? extractPromptPreview(preview.originalSlice);
  return Decoration.set([
    Decoration.replace({
      widget: new InlineExpansionWidget(preview.status, preview.draftText, promptPreview)
    }).range(preview.from, preview.to)
  ]);
}

export const inlinePreviewField = StateField.define<InlineExpansionPreviewState | null>({
  create(): InlineExpansionPreviewState | null {
    return null;
  },
  update(value, tr): InlineExpansionPreviewState | null {
    let next = value;

    if (next && tr.docChanged) {
      let overlaps = false;
      const curFrom = next.from;
      const curTo = next.to;
      tr.changes.iterChangedRanges((fromA, toA) => {
        if (fromA === toA) {
          if (fromA > curFrom && fromA < curTo) overlaps = true;
        } else if (fromA < curTo && toA > curFrom) {
          overlaps = true;
        }
      });

      if (overlaps) {
        next = null;
      } else {
        const mappedFrom = tr.changes.mapPos(curFrom, 1);
        const mappedTo = tr.changes.mapPos(curTo, -1);
        if (
          mappedFrom >= mappedTo ||
          mappedTo > tr.state.doc.length ||
          tr.state.sliceDoc(mappedFrom, mappedTo) !== next.originalSlice
        ) {
          next = null;
        } else {
          next = { ...next, from: mappedFrom, to: mappedTo };
        }
      }
    }

    for (const effect of tr.effects) {
      if (effect.is(setInlinePreviewEffect)) {
        const incoming = effect.value;
        if (
          incoming &&
          incoming.from >= 0 &&
          incoming.from < incoming.to &&
          incoming.to <= tr.state.doc.length
        ) {
          next = incoming;
        } else {
          next = null;
        }
      }
    }

    return next;
  },
  provide: (field) =>
    EditorView.decorations.from(field, (preview) => buildInlinePreviewDecorations(preview))
});

const inlineExpansionUpdateListener = EditorView.updateListener.of((update) => {
  const prev = update.startState.field(inlinePreviewField, false) ?? null;
  const curr = update.state.field(inlinePreviewField, false) ?? null;
  if (prev !== null && curr === null) {
    const isProgrammatic = update.transactions.some((tr) =>
      tr.annotation(programmaticPreviewAnnotation)
    );
    if (!isProgrammatic) {
      viewCallbacks.get(update.view)?.onExternalClear();
    }
  }
});

export const inlineExpansionPreviewExtension: Extension = [
  inlinePreviewField,
  inlineExpansionUpdateListener
];

import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult
} from "@codemirror/autocomplete";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { BookNoteIndexItem, BookNoteKind } from "../../../shared/types";

const KIND_BADGE: Record<BookNoteKind, string> = {
  character: "角色",
  setting: "设定",
  outline: "大纲",
  chapter: "正文",
  memory: "记忆",
  log: "日志",
  other: "笔记"
};

function scoreNoteMatch(note: BookNoteIndexItem, query: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 10;

  const fields = [note.title, note.name, note.bookRelPath, ...note.aliases];
  let best = -1;
  for (const field of fields) {
    const hay = field.toLowerCase();
    if (hay === q) return 200;
    const idx = hay.indexOf(q);
    if (idx >= 0) {
      best = Math.max(best, 120 - idx);
      continue;
    }
    let qi = 0;
    let fuzzy = 0;
    for (let i = 0; i < hay.length && qi < q.length; i++) {
      if (hay[i] === q[qi]) {
        fuzzy += 2;
        qi++;
      }
    }
    if (qi === q.length) {
      best = Math.max(best, fuzzy);
    }
  }
  return best;
}

export function resolveWikiLinkTargetNote(
  rawTarget: string,
  notes: ReadonlyArray<BookNoteIndexItem>
): BookNoteIndexItem | null {
  const withoutHeading = rawTarget.split("#")[0].trim().replace(/\\/g, "/");
  const normalizedNoExt = withoutHeading.replace(/\.md$/i, "").replace(/^\/+/, "").toLowerCase();
  if (!normalizedNoExt) return null;

  for (const note of notes) {
    if (
      note.relPath.replace(/\.md$/i, "").toLowerCase() === normalizedNoExt ||
      note.bookRelPath.replace(/\.md$/i, "").toLowerCase() === normalizedNoExt
    ) {
      return note;
    }
  }

  const base = (normalizedNoExt.split("/").pop() ?? normalizedNoExt).trim();
  for (const note of notes) {
    if (note.name.toLowerCase() === base || note.title.toLowerCase() === base) {
      return note;
    }
    if (note.aliases.some((a) => a.toLowerCase() === base)) {
      return note;
    }
  }
  return null;
}

export function wikiLinkCompletionExtension(
  getNotes: () => ReadonlyArray<BookNoteIndexItem>
): Extension {
  const source = (context: CompletionContext): CompletionResult | null => {
    const before = context.matchBefore(/\[\[[^\]\n]*$/);
    if (!before) return null;
    const query = before.text.slice(2);
    const notes = getNotes();
    if (notes.length === 0) return null;

    const ranked = notes
      .map((note) => ({ note, score: scoreNoteMatch(note, query) }))
      .filter((item) => item.score >= 0)
      .sort((a, b) => b.score - a.score || a.note.bookRelPath.localeCompare(b.note.bookRelPath, "zh-CN"))
      .slice(0, 24);

    if (ranked.length === 0) return null;

    const afterCursor = context.state.sliceDoc(context.pos, context.pos + 2);
    const hasClosingBrackets = afterCursor === "]]";

    const options: Completion[] = ranked.map(({ note }) => {
      const noExt = note.bookRelPath.replace(/\.md$/i, "");
      const linkInner =
        note.title === note.name && !noExt.includes("/")
          ? note.name
          : `${noExt}|${note.title}`;
      const aliasHint = note.aliases.length > 0 ? ` · 别名: ${note.aliases.slice(0, 2).join(" / ")}` : "";
      return {
        label: note.title,
        detail: `${KIND_BADGE[note.kind]}${aliasHint}`,
        info: note.summary ? `${note.bookRelPath}\n${note.summary}` : note.bookRelPath,
        apply: (view, _completion, from, to) => {
          const insert = hasClosingBrackets ? linkInner : `${linkInner}]]`;
          view.dispatch({
            changes: { from, to, insert },
            selection: { anchor: from + insert.length + (hasClosingBrackets ? 2 : 0) }
          });
        }
      };
    });

    return {
      from: before.from + 2,
      options,
      filter: false
    };
  };

  return autocompletion({
    override: [source],
    activateOnTyping: true
  });
}

export function wikiLinkClickExtension(opts: {
  getNotes: () => ReadonlyArray<BookNoteIndexItem>;
  onOpenLink: (relPath: string, options: { splitRight: boolean }) => void;
}): Extension {
  return EditorView.domEventHandlers({
    mousedown(event, view) {
      const targetEl = event.target as HTMLElement | null;
      if (!targetEl) return false;
      const linkEl = targetEl.closest<HTMLElement>("[data-wikilink-target]");
      if (!linkEl) return false;

      const rawTarget = linkEl.dataset.wikilinkTarget;
      if (!rawTarget) return false;

      const isRawMark = linkEl.classList.contains("ns-cm-wikilink-raw");
      if (isRawMark && !event.ctrlKey && !event.metaKey) {
        return false;
      }

      const resolved = resolveWikiLinkTargetNote(rawTarget, opts.getNotes());
      if (!resolved) return false;

      event.preventDefault();
      event.stopPropagation();
      opts.onOpenLink(resolved.relPath, { splitRight: event.ctrlKey || event.metaKey });
      view.focus();
      return true;
    }
  });
}

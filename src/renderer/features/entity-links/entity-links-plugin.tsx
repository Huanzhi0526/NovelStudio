import { useCallback, useRef } from "react";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { BookNoteIndexItem, EntityDictionaryItem, ExpansionTriggerSyntax } from "../../../shared/types";
import { EntityHoverCard } from "../../editor/EntityHoverCard";
import { entityHighlightExtension } from "../../editor/extensions/entity-highlight";
import {
  wikiLinkClickExtension,
  wikiLinkCompletionExtension
} from "../../editor/extensions/wikilink-completion";
import type { EditorFeaturePlugin } from "../../editor/plugin-types";
import { useEditorHoverCard } from "../../editor/useEditorHoverCard";

export interface UseEntityLinksFeatureOptions {
  enabled: boolean;
  isManuscript?: boolean;
  relPath?: string;
  selfRelPath?: string;
  expansionSyntax: ExpansionTriggerSyntax;
  expansionPrefix: string;
  notes: ReadonlyArray<BookNoteIndexItem>;
  entities: ReadonlyArray<EntityDictionaryItem>;
  onOpenLinkedNote: (targetRelPath: string, splitRight: boolean) => void;
}

function entityHintClickExtension(opts: {
  getSelfRelPath: () => string | undefined;
  onOpenNote: (targetRelPath: string, splitRight: boolean) => void;
}): Extension {
  let pointerDown: { x: number; y: number; relPath: string } | null = null;

  return EditorView.domEventHandlers({
    mousedown(event) {
      if (event.button !== 0) {
        pointerDown = null;
        return false;
      }
      const targetEl = event.target as HTMLElement | null;
      const hintEl = targetEl?.closest<HTMLElement>(".ns-entity-hint[data-entity-relpath]") ?? null;
      if (!hintEl || hintEl.closest("[data-wikilink-target]")) {
        pointerDown = null;
        return false;
      }
      pointerDown = {
        x: event.clientX,
        y: event.clientY,
        relPath: hintEl.dataset.entityRelpath ?? ""
      };
      return false;
    },
    click(event, view) {
      if (event.button !== 0 || event.detail > 1) {
        pointerDown = null;
        return false;
      }
      const targetEl = event.target as HTMLElement | null;
      const hintEl = targetEl?.closest<HTMLElement>(".ns-entity-hint[data-entity-relpath]") ?? null;
      if (!hintEl || hintEl.closest("[data-wikilink-target]")) {
        pointerDown = null;
        return false;
      }

      const down = pointerDown;
      pointerDown = null;
      if (down && Math.hypot(event.clientX - down.x, event.clientY - down.y) > 4) {
        return false;
      }
      if (!view.state.selection.main.empty) {
        return false;
      }

      const targetRelPath = hintEl.dataset.entityRelpath;
      const selfRelPath = opts.getSelfRelPath();
      if (!targetRelPath || (selfRelPath && targetRelPath === selfRelPath)) {
        return false;
      }

      event.preventDefault();
      event.stopPropagation();
      opts.onOpenNote(targetRelPath, event.ctrlKey || event.metaKey);
      return true;
    }
  });
}

export function useEntityLinksFeature(options: UseEntityLinksFeatureOptions) {
  const notesRef = useRef<ReadonlyArray<BookNoteIndexItem>>([]);
  const entitiesRef = useRef<ReadonlyArray<EntityDictionaryItem>>([]);
  const selfRelPathRef = useRef<string | undefined>(undefined);
  const openLinkRef = useRef(options.onOpenLinkedNote);

  notesRef.current = options.notes;
  entitiesRef.current = options.entities;
  selfRelPathRef.current = options.selfRelPath ?? options.relPath;
  openLinkRef.current = options.onOpenLinkedNote;

  const hover = useEditorHoverCard(notesRef);
  const { setHoverCard } = hover;

  const handleOpenNote = useCallback(
    (targetRelPath: string, splitRight: boolean) => {
      setHoverCard(null);
      openLinkRef.current(targetRelPath, splitRight);
    },
    [setHoverCard]
  );

  const plugin: EditorFeaturePlugin = {
    id: "entity-links",
    cmExtensions: () => [
      entityHighlightExtension({
        enabled: options.enabled,
        isManuscript: options.isManuscript,
        getSelfRelPath: () => selfRelPathRef.current,
        getEntities: () => entitiesRef.current,
        expansionOptions: {
          syntax: options.expansionSyntax,
          prefix: options.expansionPrefix
        }
      }),
      entityHintClickExtension({
        getSelfRelPath: () => selfRelPathRef.current,
        onOpenNote: handleOpenNote
      }),
      wikiLinkCompletionExtension(() => notesRef.current),
      wikiLinkClickExtension({
        getNotes: () => notesRef.current,
        onOpenLink: (target, opts) => handleOpenNote(target, opts.splitRight)
      })
    ],
    overlaySlot: (
      <EntityHoverCard
        card={hover.hoverCard}
        onMouseEnterCard={hover.cancelHideHover}
        onMouseLeaveCard={hover.scheduleHideHover}
        onOpenNote={handleOpenNote}
        onClose={() => hover.setHoverCard(null)}
      />
    )
  };

  return {
    plugin,
    attachHoverListeners: hover.attachHoverListeners
  };
}

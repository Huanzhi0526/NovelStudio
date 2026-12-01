import { useCallback, useRef } from "react";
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
  isManuscript: boolean;
  expansionSyntax: ExpansionTriggerSyntax;
  expansionPrefix: string;
  notes: ReadonlyArray<BookNoteIndexItem>;
  entities: ReadonlyArray<EntityDictionaryItem>;
  onOpenLinkedNote: (targetRelPath: string, splitRight: boolean) => void;
}

export function useEntityLinksFeature(options: UseEntityLinksFeatureOptions) {
  const notesRef = useRef<ReadonlyArray<BookNoteIndexItem>>([]);
  const entitiesRef = useRef<ReadonlyArray<EntityDictionaryItem>>([]);
  const openLinkRef = useRef(options.onOpenLinkedNote);

  notesRef.current = options.notes;
  entitiesRef.current = options.entities;
  openLinkRef.current = options.onOpenLinkedNote;

  const hover = useEditorHoverCard(notesRef);

  const handleOpenNote = useCallback(
    (targetRelPath: string, splitRight: boolean) => {
      hover.setHoverCard(null);
      openLinkRef.current(targetRelPath, splitRight);
    },
    [hover]
  );

  const plugin: EditorFeaturePlugin = {
    id: "entity-links",
    cmExtensions: () => [
      entityHighlightExtension({
        enabled: options.enabled,
        isManuscript: options.isManuscript,
        getEntities: () => entitiesRef.current,
        expansionOptions: {
          syntax: options.expansionSyntax,
          prefix: options.expansionPrefix
        }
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

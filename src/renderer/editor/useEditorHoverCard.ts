import { useCallback, useRef, useState } from "react";
import type { BookNoteIndexItem } from "../../shared/types";
import type { HoveredCardData } from "./EntityHoverCard";
import { resolveWikiLinkTargetNote } from "./extensions/wikilink-completion";

export function useEditorHoverCard(
  notesRef: React.MutableRefObject<ReadonlyArray<BookNoteIndexItem>>
) {
  const [hoverCard, setHoverCard] = useState<HoveredCardData | null>(null);
  const showTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoveredElRef = useRef<HTMLElement | null>(null);

  const clearHoverTimers = useCallback(() => {
    if (showTimerRef.current) {
      clearTimeout(showTimerRef.current);
      showTimerRef.current = null;
    }
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const scheduleHideHover = useCallback(() => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => {
      hoveredElRef.current = null;
      setHoverCard(null);
    }, 180);
  }, []);

  const cancelHideHover = useCallback(() => {
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const attachHoverListeners = useCallback(
    (dom: HTMLElement) => {
      const onMouseMove = (event: MouseEvent) => {
        const target = event.target as HTMLElement | null;
        const tokenEl =
          target?.closest<HTMLElement>("[data-wikilink-target], [data-entity-relpath]") ?? null;
        if (!tokenEl) {
          if (hoveredElRef.current) {
            if (showTimerRef.current) {
              clearTimeout(showTimerRef.current);
              showTimerRef.current = null;
            }
            hoveredElRef.current = null;
            scheduleHideHover();
          }
          return;
        }

        cancelHideHover();
        if (hoveredElRef.current === tokenEl) return;

        hoveredElRef.current = tokenEl;
        if (showTimerRef.current) clearTimeout(showTimerRef.current);
        showTimerRef.current = setTimeout(() => {
          if (hoveredElRef.current !== tokenEl || !tokenEl.isConnected) return;
          const rect = tokenEl.getBoundingClientRect();
          const wikiTarget = tokenEl.dataset.wikilinkTarget;
          const entityRel = tokenEl.dataset.entityRelpath;
          let note: BookNoteIndexItem | null = null;
          if (wikiTarget) {
            note = resolveWikiLinkTargetNote(wikiTarget, notesRef.current);
          } else if (entityRel) {
            note = notesRef.current.find((n) => n.relPath === entityRel) ?? null;
          }
          if (!note) return;
          setHoverCard({
            relPath: note.relPath,
            bookRelPath: note.bookRelPath,
            title: note.title,
            kind: note.kind,
            aliases: note.aliases,
            summary: note.summary,
            matchedTerm: tokenEl.dataset.entityTerm,
            anchorRect: {
              left: rect.left,
              top: rect.top,
              bottom: rect.bottom,
              right: rect.right
            }
          });
        }, 300);
      };

      const onMouseLeave = () => {
        if (showTimerRef.current) {
          clearTimeout(showTimerRef.current);
          showTimerRef.current = null;
        }
        hoveredElRef.current = null;
        scheduleHideHover();
      };

      dom.addEventListener("mousemove", onMouseMove);
      dom.addEventListener("mouseleave", onMouseLeave);
      return () => {
        clearHoverTimers();
        dom.removeEventListener("mousemove", onMouseMove);
        dom.removeEventListener("mouseleave", onMouseLeave);
      };
    },
    [cancelHideHover, clearHoverTimers, notesRef, scheduleHideHover]
  );

  return {
    hoverCard,
    setHoverCard,
    cancelHideHover,
    scheduleHideHover,
    attachHoverListeners
  };
}

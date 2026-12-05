import { useCallback, useEffect, useRef, type MutableRefObject } from "react";
import type { EditorView } from "@codemirror/view";
import type { TimeMachineTrigger } from "../../shared/types";
import { externalSyncAnnotation, Transaction } from "./cm6-setup";

export interface UseChapterTimeMachineOptions {
  enabled: boolean;
  bookId?: string;
  bookRoot?: string;
  relPath: string;
  getContent: () => string;
  isDirty: boolean;
  viewRef: MutableRefObject<EditorView | null>;
  lastSyncedContentRef: MutableRefObject<string>;
  onApplyRestored: (content: string, contentHash?: string) => void;
}

export function useChapterTimeMachine({
  enabled,
  bookId,
  bookRoot,
  relPath,
  getContent,
  isDirty,
  viewRef,
  lastSyncedContentRef,
  onApplyRestored
}: UseChapterTimeMachineOptions) {
  const latestRef = useRef({ enabled, bookId, bookRoot, relPath, getContent, isDirty });
  latestRef.current = { enabled, bookId, bookRoot, relPath, getContent, isDirty };

  const recordSnapshot = useCallback(async (trigger: TimeMachineTrigger) => {
    const cur = latestRef.current;
    const api = window.novelApi;
    if (!api || !cur.enabled || !cur.bookRoot) return;
    try {
      await api.timeMachine.record({
        bookRoot: cur.bookRoot,
        bookId: cur.bookId,
        relPath: cur.relPath,
        content: cur.getContent(),
        trigger
      });
    } catch {
      // ignore transient snapshot recording error
    }
  }, []);

  const handleRestored = useCallback(
    (restoredContent: string, contentHash?: string) => {
      const view = viewRef.current;
      lastSyncedContentRef.current = restoredContent;
      if (view && view.state.doc.toString() !== restoredContent) {
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: restoredContent },
          annotations: [externalSyncAnnotation.of(true), Transaction.addToHistory.of(false)]
        });
      }
      onApplyRestored(restoredContent, contentHash);
    },
    [lastSyncedContentRef, onApplyRestored, viewRef]
  );

  useEffect(() => {
    if (!enabled || !bookRoot) return;
    const timer = setInterval(() => {
      void recordSnapshot("auto_interval");
    }, 5 * 60 * 1000);

    const onWindowBlur = () => {
      if (latestRef.current.isDirty) void recordSnapshot("blur");
    };
    window.addEventListener("blur", onWindowBlur);

    return () => {
      clearInterval(timer);
      window.removeEventListener("blur", onWindowBlur);
      if (latestRef.current.isDirty) void recordSnapshot("blur");
    };
  }, [enabled, bookRoot, relPath, recordSnapshot]);

  return { recordSnapshot, handleRestored };
}

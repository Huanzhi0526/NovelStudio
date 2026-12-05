import { useEffect, useRef, type MutableRefObject } from "react";
import type { EditorView } from "@codemirror/view";
import type { WorkspaceViewState } from "../../shared/types";
import { sameWorkspacePath, type OpenFileBuffer } from "../stores/workspace-state-types";
import { useWorkspaceStore } from "../stores/workspace-store";
import type { StandaloneEditorBuffer } from "./editor-pane-types";

export function useEditorDraftAndAutoSave(params: {
  standaloneBuffer?: StandaloneEditorBuffer;
  storeBuffer?: OpenFileBuffer;
  workspaceRoot?: string;
  relPath: string;
  isSecondary?: boolean;
  autoSaveEnabled: boolean;
  hasExpSession: boolean;
  onSaveRef: MutableRefObject<() => Promise<boolean | void> | void>;
}): void {
  const {
    standaloneBuffer,
    storeBuffer,
    workspaceRoot,
    relPath,
    isSecondary = false,
    autoSaveEnabled,
    hasExpSession,
    onSaveRef
  } = params;
  const buffer = standaloneBuffer ?? storeBuffer;
  const draftMaxWaitStartRef = useRef<number | null>(null);
  const lastFailedAutoSaveContentRef = useRef<string | null>(null);

  useEffect(() => {
    if (!buffer?.dirty || (lastFailedAutoSaveContentRef.current !== null && buffer.content !== lastFailedAutoSaveContentRef.current)) {
      lastFailedAutoSaveContentRef.current = null;
    }
  }, [buffer?.dirty, buffer?.content]);

  useEffect(() => {
    if (standaloneBuffer || !storeBuffer || storeBuffer.loading || storeBuffer.error || !storeBuffer.dirty) {
      draftMaxWaitStartRef.current = null;
      return;
    }
    const api = window.novelApi;
    if (!workspaceRoot || !api?.drafts) return;

    const now = Date.now();
    if (draftMaxWaitStartRef.current === null) {
      draftMaxWaitStartRef.current = now;
    }
    const elapsed = now - draftMaxWaitStartRef.current;
    const delay = elapsed >= 5000 ? 0 : Math.min(1200, 5000 - elapsed);

    const timer = setTimeout(() => {
      draftMaxWaitStartRef.current = null;
      void api.drafts.save({
        workspaceRoot,
        relPath,
        baseContentHash: storeBuffer.contentHash,
        content: storeBuffer.content
      });
    }, delay);
    return () => clearTimeout(timer);
  }, [
    standaloneBuffer,
    workspaceRoot,
    relPath,
    storeBuffer?.dirty,
    storeBuffer?.content,
    storeBuffer?.contentHash,
    storeBuffer?.loading,
    storeBuffer?.error
  ]);

  useEffect(() => {
    if (
      !autoSaveEnabled ||
      !buffer ||
      !buffer.dirty ||
      buffer.recoveredFromDraft ||
      buffer.saving ||
      buffer.loading ||
      buffer.error ||
      hasExpSession
    ) {
      return;
    }
    if (lastFailedAutoSaveContentRef.current === buffer.content) {
      return;
    }
    const targetContent = buffer.content;
    const timer = setTimeout(() => {
      void Promise.resolve(onSaveRef.current()).then((res) => {
        if (res === false) {
          lastFailedAutoSaveContentRef.current = targetContent;
        }
      });
    }, 1500);
    return () => clearTimeout(timer);
  }, [
    autoSaveEnabled,
    buffer?.dirty,
    buffer?.recoveredFromDraft,
    buffer?.saving,
    buffer?.loading,
    buffer?.error,
    buffer?.content,
    hasExpSession,
    onSaveRef
  ]);

  useEffect(() => {
    if (!isSecondary || standaloneBuffer) return;
    const boundRoot = workspaceRoot ?? null;
    return () => {
      const ws = useWorkspaceStore.getState();
      const platform = typeof window !== "undefined" ? window.novelApi?.platform : undefined;
      const currentRoot = ws.snapshot?.workspaceRoot ?? null;
      if (boundRoot && !sameWorkspacePath(currentRoot, boundRoot, platform)) {
        return;
      }
      const buf = ws.openFiles[relPath];
      const shouldAutoSave = ws.settings?.autoSaveEnabled !== false;
      if (shouldAutoSave && buf && (buf.dirty || buf.saving) && !buf.loading && !buf.error) {
        void (async () => {
          for (let pass = 0; pass < 2; pass++) {
            const cur = useWorkspaceStore.getState();
            const curRoot = cur.snapshot?.workspaceRoot ?? null;
            if (boundRoot && !sameWorkspacePath(curRoot, boundRoot, platform)) return;
            const latest = cur.openFiles[relPath];
            if (!latest || (!latest.dirty && !latest.saving) || latest.loading || latest.error) return;
            const ok = await cur.saveFile(relPath);
            if (!ok) return;
          }
        })();
      }
    };
  }, [isSecondary, relPath, standaloneBuffer, workspaceRoot]);
}

export function attachViewStateTracking(params: {
  view: EditorView;
  viewRef: MutableRefObject<EditorView | null>;
  standalone: boolean;
  workspaceRoot?: string | null;
  relPath: string;
  restoredView?: WorkspaceViewState;
  latestSelectionRef: MutableRefObject<{ anchor: number; head: number }>;
  setViewState: (relPath: string, viewState: WorkspaceViewState) => void;
}): () => void {
  const { view, viewRef, standalone, relPath, restoredView, latestSelectionRef, setViewState } =
    params;
  const boundWorkspaceRoot =
    params.workspaceRoot ?? useWorkspaceStore.getState().snapshot?.workspaceRoot ?? null;

  let restoreRafId = 0;
  if (restoredView && restoredView.scrollTop > 0) {
    restoreRafId = requestAnimationFrame(() => {
      restoreRafId = 0;
      if (viewRef.current === view) {
        view.scrollDOM.scrollTop = restoredView.scrollTop;
      }
    });
  }

  let viewSyncTimer: ReturnType<typeof setTimeout> | null = null;
  const syncViewState = () => {
    if (standalone) return;
    const currentRoot = useWorkspaceStore.getState().snapshot?.workspaceRoot ?? null;
    const platform = typeof window !== "undefined" ? window.novelApi?.platform : undefined;
    if (boundWorkspaceRoot && !sameWorkspacePath(currentRoot, boundWorkspaceRoot, platform)) {
      return;
    }
    const sel = view.state.selection.main;
    latestSelectionRef.current = { anchor: sel.anchor, head: sel.head };
    setViewState(relPath, {
      anchor: sel.anchor,
      head: sel.head,
      scrollTop: Math.max(0, Math.round(view.scrollDOM.scrollTop))
    });
  };
  const scheduleViewSync = () => {
    if (standalone) return;
    if (viewSyncTimer) clearTimeout(viewSyncTimer);
    viewSyncTimer = setTimeout(syncViewState, 260);
  };

  view.scrollDOM.addEventListener("scroll", scheduleViewSync, { passive: true });
  view.dom.addEventListener("keyup", scheduleViewSync);
  view.dom.addEventListener("mouseup", scheduleViewSync);

  return () => {
    if (restoreRafId) cancelAnimationFrame(restoreRafId);
    if (viewSyncTimer) clearTimeout(viewSyncTimer);
    view.scrollDOM.removeEventListener("scroll", scheduleViewSync);
    view.dom.removeEventListener("keyup", scheduleViewSync);
    view.dom.removeEventListener("mouseup", scheduleViewSync);
    syncViewState();
  };
}

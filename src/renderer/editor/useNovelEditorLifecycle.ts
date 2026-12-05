import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { EditorView } from "@codemirror/view";
import type { Extension } from "@codemirror/state";
import { MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import { stripInlineColorTags } from "../../shared/editor-formatting";
import type { WorkspaceViewState } from "../../shared/types";
import type { PendingEditorJump } from "../stores/workspace-state-types";
import {
  createEditorCompartments,
  createNovelEditorState,
  externalSyncAnnotation,
  reconfigureExpansionScrollMargins,
  reconfigureNovelEditor,
  Transaction
} from "./cm6-setup";
import { refreshEntityHighlightsEffect } from "./extensions/entity-highlight";
import { attachViewStateTracking } from "./useEditorPersistence";

export function isManuscriptRelPath(relPath: string): boolean {
  const parts = relPath.split("/");
  return parts[0] === MANUSCRIPT_DIR_NAME || parts[1] === MANUSCRIPT_DIR_NAME;
}

export type EditorContextMenuState = {
  kind: "selection" | "cursor";
  x: number;
  y: number;
} | null;

export function computeMinimalStringDiff(
  prev: string,
  next: string
): { from: number; to: number; insert: string } | null {
  if (prev === next) return null;
  let start = 0;
  const minLen = Math.min(prev.length, next.length);
  while (start < minLen && prev.charCodeAt(start) === next.charCodeAt(start)) {
    start += 1;
  }
  let prevEnd = prev.length;
  let nextEnd = next.length;
  while (
    prevEnd > start &&
    nextEnd > start &&
    prev.charCodeAt(prevEnd - 1) === next.charCodeAt(nextEnd - 1)
  ) {
    prevEnd -= 1;
    nextEnd -= 1;
  }
  return {
    from: start,
    to: prevEnd,
    insert: next.slice(start, nextEnd)
  };
}

export interface UseNovelEditorLifecycleOptions {
  relPath: string;
  isReady: boolean;
  isManuscript: boolean;
  initialContent: string;
  bufferContent: string | undefined;
  bufferLoading: boolean;
  standalone: boolean;
  workspaceRoot: string | null;
  livePreview: boolean;
  firstLineIndent: boolean;
  entityHighlightEnabled: boolean;
  typewriterMode: boolean;
  expansionSyntax: string;
  expansionPrefix: string;
  hasActiveExpansionSession: boolean;
  entitiesVersionKey: unknown;
  hostRef: MutableRefObject<HTMLDivElement | null>;
  viewRef: MutableRefObject<EditorView | null>;
  mountedView: EditorView | null;
  setMountedView: Dispatch<SetStateAction<EditorView | null>>;
  compartmentsRef: MutableRefObject<ReturnType<typeof createEditorCompartments>>;
  lastSyncedContentRef: MutableRefObject<string>;
  savedViewStateRef: MutableRefObject<WorkspaceViewState | undefined>;
  latestSelectionRef: MutableRefObject<{ anchor: number; head: number }>;
  onContentChangeRef: MutableRefObject<(next: string) => void>;
  editorContextMenuRef: MutableRefObject<EditorContextMenuState>;
  setEditorContextMenu: Dispatch<SetStateAction<EditorContextMenuState>>;
  setSelectionTick: Dispatch<SetStateAction<number>>;
  collectPluginExtensions: () => Extension[];
  attachExpansionViewCallbacks: (view: EditorView) => void;
  attachEntityHoverListeners: (dom: HTMLElement) => () => void;
  setViewState: (relPath: string, state: WorkspaceViewState) => void;
  pendingEditorJump: PendingEditorJump | null;
  clearPendingEditorJump: () => void;
}

export function useNovelEditorLifecycle(opts: UseNovelEditorLifecycleOptions): void {
  const {
    relPath,
    isReady,
    isManuscript,
    initialContent,
    bufferContent,
    bufferLoading,
    standalone,
    workspaceRoot,
    livePreview,
    firstLineIndent,
    entityHighlightEnabled,
    typewriterMode,
    expansionSyntax,
    expansionPrefix,
    hasActiveExpansionSession,
    entitiesVersionKey,
    hostRef,
    viewRef,
    mountedView,
    setMountedView,
    compartmentsRef,
    lastSyncedContentRef,
    savedViewStateRef,
    latestSelectionRef,
    onContentChangeRef,
    editorContextMenuRef,
    setEditorContextMenu,
    setSelectionTick,
    collectPluginExtensions,
    attachExpansionViewCallbacks,
    attachEntityHoverListeners,
    setViewState,
    pendingEditorJump,
    clearPendingEditorJump
  } = opts;

  useEffect(() => {
    setEditorContextMenu(null);
  }, [relPath, setEditorContextMenu]);

  useEffect(() => {
    if (hasActiveExpansionSession) {
      setEditorContextMenu(null);
    }
  }, [hasActiveExpansionSession, setEditorContextMenu]);

  useEffect(() => {
    if (!mountedView) return;
    const onContextMenu = (e: MouseEvent) => {
      if (hasActiveExpansionSession) return;
      e.preventDefault();
      const sel = mountedView.state.selection.main;
      const cleanSelected = sel.empty
        ? ""
        : stripInlineColorTags(mountedView.state.sliceDoc(sel.from, sel.to));
      if (!sel.empty && cleanSelected.trim()) {
        setEditorContextMenu({ kind: "selection", x: e.clientX, y: e.clientY });
      } else {
        setEditorContextMenu({ kind: "cursor", x: e.clientX, y: e.clientY });
      }
    };
    const dom = mountedView.dom;
    dom.addEventListener("contextmenu", onContextMenu);
    return () => {
      dom.removeEventListener("contextmenu", onContextMenu);
    };
  }, [mountedView, hasActiveExpansionSession, setEditorContextMenu]);

  useEffect(() => {
    if (!isReady || !hostRef.current) return;
    lastSyncedContentRef.current = initialContent;
    const restoredView = savedViewStateRef.current;

    const state = createNovelEditorState({
      initialContent,
      initialSelection: restoredView
        ? { anchor: restoredView.anchor, head: restoredView.head }
        : undefined,
      compartments: compartmentsRef.current,
      livePreview,
      firstLineIndent,
      typewriterMode,
      pluginExtensions: collectPluginExtensions(),
      onDocChanged: (next) => onContentChangeRef.current(next),
      onSelectionChanged: (anchor, head) => {
        latestSelectionRef.current = { anchor, head };
        if (editorContextMenuRef.current !== null) {
          setSelectionTick((t) => t + 1);
        }
      }
    });

    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;
    setMountedView(view);
    attachExpansionViewCallbacks(view);
    const detachHover = attachEntityHoverListeners(view.dom);
    const detachViewState = attachViewStateTracking({
      view,
      viewRef,
      standalone,
      workspaceRoot,
      relPath,
      restoredView,
      latestSelectionRef,
      setViewState
    });

    return () => {
      detachViewState();
      detachHover();
      view.destroy();
      if (viewRef.current === view) {
        viewRef.current = null;
        setMountedView(null);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isReady, relPath]);

  useEffect(() => {
    if (!viewRef.current) return;
    reconfigureNovelEditor(viewRef.current, compartmentsRef.current, {
      livePreview,
      firstLineIndent,
      typewriterMode,
      pluginExtensions: collectPluginExtensions()
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    livePreview,
    firstLineIndent,
    entityHighlightEnabled,
    typewriterMode,
    expansionSyntax,
    expansionPrefix,
    isManuscript
  ]);

  useEffect(() => {
    if (!viewRef.current || !entityHighlightEnabled) return;
    viewRef.current.dispatch({ effects: refreshEntityHighlightsEffect.of(undefined) });
  }, [entitiesVersionKey, entityHighlightEnabled, viewRef]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || bufferContent === undefined || bufferLoading) return;
    if (bufferContent === lastSyncedContentRef.current) return;
    const docText = view.state.doc.toString();
    const diff = computeMinimalStringDiff(docText, bufferContent);
    if (diff) {
      lastSyncedContentRef.current = bufferContent;
      view.dispatch({
        changes: diff,
        annotations: [externalSyncAnnotation.of(true), Transaction.addToHistory.of(false)]
      });
    }
  }, [bufferContent, bufferLoading, lastSyncedContentRef, viewRef]);

  useEffect(() => {
    if (!viewRef.current) return;
    reconfigureExpansionScrollMargins(
      viewRef.current,
      compartmentsRef.current,
      hasActiveExpansionSession
    );
  }, [compartmentsRef, hasActiveExpansionSession, viewRef]);

  useEffect(() => {
    if (!mountedView || !pendingEditorJump || pendingEditorJump.relPath !== relPath) return;
    const docText = mountedView.state.doc.toString();
    const snippet = pendingEditorJump.snippet?.trim();
    let from = -1;
    let to = -1;

    if (snippet) {
      const idx = docText.indexOf(snippet);
      if (idx >= 0) {
        from = idx;
        to = idx + snippet.length;
      } else {
        const shortSnippet = snippet.slice(0, 32).trim();
        if (shortSnippet.length >= 4) {
          const shortIdx = docText.indexOf(shortSnippet);
          if (shortIdx >= 0) {
            from = shortIdx;
            to = shortIdx + shortSnippet.length;
          }
        }
      }
    }

    if (from < 0 && typeof pendingEditorJump.line === "number" && pendingEditorJump.line >= 1) {
      const clampedLine = Math.max(
        1,
        Math.min(mountedView.state.doc.lines, Math.floor(pendingEditorJump.line))
      );
      const lineObj = mountedView.state.doc.line(clampedLine);
      from = lineObj.from;
      to = lineObj.to;
    }

    if (from >= 0) {
      mountedView.dispatch({
        selection: { anchor: from, head: Math.max(from, to) },
        effects: EditorView.scrollIntoView(from, { y: "center" })
      });
      mountedView.focus();
    }
    clearPendingEditorJump();
  }, [mountedView, pendingEditorJump, relPath, clearPendingEditorJump]);
}

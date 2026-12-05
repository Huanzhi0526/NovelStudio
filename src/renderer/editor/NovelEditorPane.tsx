import { Fragment, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EditorView } from "@codemirror/view";
import { WarningCircle } from "@phosphor-icons/react";
import { isManuscriptProsePath } from "../../shared/doc-templates";
import { countNovelNetWords } from "../../shared/markdown-clean";
import { useEntityLinksFeature } from "../features/entity-links/entity-links-plugin";
import { useExpansionFeature } from "../features/expansion/expansion-plugin";
import { useForeshadowFeature } from "../features/foreshadow/foreshadow-plugin";
import { openWorkspaceTab, syncRenamedWorkspaceTabs } from "../layout/dockview-bridge";
import { useIsNarrowElement } from "../layout/useLayoutBudget";
import { normalizeBookCacheKey, useEditorPrefsStore } from "../stores/editor-prefs-store";
import { useSettingsStore } from "../stores/settings-store";
import { resolveBookIdForRelPath } from "../stores/workspace-state-types";
import { useWorkspaceStore } from "../stores/workspace-store";
import { BacklinksPanel } from "./BacklinksPanel";
import { createEditorCompartments } from "./cm6-setup";
import { DocumentTitleHeader } from "./DocumentTitleHeader";
import { EditorSubbar } from "./EditorSubbar";
import { NovelEditorContextMenus } from "./NovelEditorContextMenus";
import type { NovelEditorPaneProps, StandaloneEditorBuffer } from "./editor-pane-types";
import type { EditorFeaturePlugin } from "./plugin-types";
import { useChapterTimeMachine } from "./useChapterTimeMachine";
import { useEditorActions } from "./useEditorActions";
import { useEditorDraftAndAutoSave } from "./useEditorPersistence";
import { useEditorQuickActions } from "./useEditorQuickActions";
import { useNovelEditorLifecycle, type EditorContextMenuState } from "./useNovelEditorLifecycle";

const TimeMachineDrawer = lazy(() =>
  import("./TimeMachineDrawer").then((m) => ({ default: m.TimeMachineDrawer }))
);

export type { NovelEditorPaneProps, StandaloneEditorBuffer };

export function NovelEditorPane({
  relPath,
  standaloneBuffer,
  isSecondary = false
}: NovelEditorPaneProps) {
  const storeBuffer = useWorkspaceStore((s) => s.openFiles[relPath]);
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const autoSaveEnabled = useWorkspaceStore((s) => s.settings?.autoSaveEnabled !== false);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const activeRelPath = useWorkspaceStore((s) => s.activeRelPath);
  const savedViewState = useWorkspaceStore((s) => s.viewStates[relPath]);
  const pendingEditorJump = useWorkspaceStore((s) => s.pendingEditorJump);
  const clearPendingEditorJump = useWorkspaceStore((s) => s.clearPendingEditorJump);
  const setViewState = useWorkspaceStore((s) => s.setViewState);
  const flashStatus = useWorkspaceStore((s) => s.flashStatus);

  const livePreview = useEditorPrefsStore((s) => s.livePreview);
  const firstLineIndent = useEditorPrefsStore((s) => s.firstLineIndent);
  const entityHighlightEnabled = useEditorPrefsStore((s) => s.entityHighlightEnabled);
  const typewriterMode = useEditorPrefsStore((s) => s.typewriterMode);
  const expansionSyntax = useEditorPrefsStore((s) => s.expansionSyntax);
  const expansionPrefix = useEditorPrefsStore((s) => s.expansionPrefix);
  const autoIncludeMaterials = useEditorPrefsStore((s) => s.autoIncludeMaterials);
  const expansionDefaultLength = useEditorPrefsStore((s) => s.expansionDefaultLength);
  const openSettingsModal = useSettingsStore((s) => s.openModal);

  const [backlinksOpen, setBacklinksOpen] = useState(false);
  const [timeMachineOpen, setTimeMachineOpen] = useState(false);
  const [localToast, setLocalToast] = useState<string | null>(null);
  const [selectionTick, setSelectionTick] = useState(0);
  const [mountedView, setMountedView] = useState<EditorView | null>(null);
  const [editorContextMenu, setEditorContextMenu] = useState<EditorContextMenuState>(null);
  const editorContextMenuRef = useRef(editorContextMenu);
  editorContextMenuRef.current = editorContextMenu;
  const localToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mainRowRef = useRef<HTMLDivElement | null>(null);

  const buffer = standaloneBuffer ?? storeBuffer;
  const isManuscript = isManuscriptProsePath(relPath, snapshot?.mode ?? "single-book");
  const isReady = Boolean(buffer && !buffer.loading && !buffer.error);

  const ownerBook = useMemo(() => {
    if (!snapshot) return null;
    const resolvedId = resolveBookIdForRelPath(snapshot, relPath) ?? activeBookId;
    return snapshot.books.find((b) => b.id === resolvedId) ?? snapshot.books[0] ?? null;
  }, [snapshot, relPath, activeBookId]);

  const ownerBookCacheKey = ownerBook
    ? normalizeBookCacheKey(ownerBook.id, ownerBook.bookRoot)
    : "";
  const bookIndex = useEditorPrefsStore((s) =>
    ownerBookCacheKey ? s.bookIndexById[ownerBookCacheKey] : undefined
  );
  const backlinks = useMemo(
    () => bookIndex?.backlinksByTarget[relPath] ?? [],
    [bookIndex, relPath]
  );
  const outgoingLinks = useMemo(
    () => bookIndex?.outgoingBySource?.[relPath] ?? [],
    [bookIndex, relPath]
  );

  useEffect(() => {
    return () => {
      if (localToastTimerRef.current) clearTimeout(localToastTimerRef.current);
    };
  }, []);

  const notify = useCallback(
    (msg: string) => {
      if (standaloneBuffer?.onNotify) standaloneBuffer.onNotify(msg);
      else if (standaloneBuffer) {
        setLocalToast(msg);
        if (localToastTimerRef.current) clearTimeout(localToastTimerRef.current);
        localToastTimerRef.current = setTimeout(() => {
          localToastTimerRef.current = null;
          setLocalToast(null);
        }, 2600);
      } else {
        flashStatus(msg);
      }
    },
    [flashStatus, standaloneBuffer]
  );

  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const lastSyncedContentRef = useRef<string>("");
  const compartmentsRef = useRef(createEditorCompartments());

  const onContentChangeRef = useRef<(next: string) => void>(() => {});
  onContentChangeRef.current = (next: string) => {
    lastSyncedContentRef.current = next;
    if (standaloneBuffer) standaloneBuffer.onChange(next);
    else useWorkspaceStore.getState().updateFileContent(relPath, next);
  };

  const { recordSnapshot, handleRestored } = useChapterTimeMachine({
    enabled: isManuscript && isReady,
    bookId: ownerBook?.id,
    bookRoot: ownerBook?.bookRoot,
    relPath,
    getContent: () => viewRef.current?.state.doc.toString() ?? buffer?.content ?? "",
    isDirty: Boolean(buffer?.dirty),
    viewRef,
    lastSyncedContentRef,
    onApplyRestored: (restored, contentHash) => {
      if (standaloneBuffer?.onRestored) standaloneBuffer.onRestored(restored, contentHash);
      else if (standaloneBuffer) standaloneBuffer.onChange(restored);
      else useWorkspaceStore.getState().syncRestoredFileContent(relPath, restored, contentHash);
    }
  });

  const onSaveRef = useRef<() => Promise<boolean>>(() => Promise.resolve(false));
  onSaveRef.current = async (): Promise<boolean> => {
    if (standaloneBuffer) {
      const ok = await standaloneBuffer.onSave();
      if (ok !== false) {
        await recordSnapshot("save");
        return true;
      }
      return false;
    }
    const ok = await useWorkspaceStore.getState().saveFile(relPath);
    if (ok) await recordSnapshot("save");
    return ok;
  };

  const handleOpenLinkedNote = useCallback(
    (targetRelPath: string, splitRight: boolean) => {
      if (standaloneBuffer && window.novelApi) {
        void window.novelApi.window.openPopout({ relPath: targetRelPath });
        return;
      }
      void openWorkspaceTab(targetRelPath, splitRight ? { direction: "right" } : undefined);
    },
    [standaloneBuffer]
  );

  const chapterName = buffer?.name.replace(/\.md$/i, "") ?? relPath;
  const expansionFeature = useExpansionFeature({
    viewRef,
    relPath,
    chapterName,
    activeBook: ownerBook,
    expansionSyntax,
    expansionPrefix,
    autoIncludeMaterials,
    expansionDefaultLength,
    notify,
    onContentCommitted: (next) => onContentChangeRef.current(next),
    onOpenProviderSettings: () => void openSettingsModal("providers")
  });

  const foreshadowFeature = useForeshadowFeature({
    viewRef,
    relPath,
    activeBook: ownerBook,
    notify,
    editorReady: Boolean(mountedView)
  });

  const entityLinksFeature = useEntityLinksFeature({
    enabled: entityHighlightEnabled,
    isManuscript,
    selfRelPath: relPath,
    expansionSyntax,
    expansionPrefix,
    notes: bookIndex?.notes ?? [],
    entities: bookIndex?.entities ?? [],
    onOpenLinkedNote: handleOpenLinkedNote
  });

  const plugins: EditorFeaturePlugin[] = [
    expansionFeature.plugin,
    foreshadowFeature.plugin,
    entityLinksFeature.plugin
  ];
  const collectPluginExtensions = () =>
    plugins.flatMap((p) => (p.cmExtensions ? [p.cmExtensions()] : []));

  const latestSelectionRef = useRef<{ anchor: number; head: number }>({
    anchor: savedViewState?.anchor ?? 0,
    head: savedViewState?.head ?? 0
  });
  const savedViewStateRef = useRef(savedViewState);
  savedViewStateRef.current = savedViewState;

  useNovelEditorLifecycle({
    relPath,
    isReady,
    isManuscript,
    initialContent: buffer?.content ?? "",
    bufferContent: buffer?.content,
    bufferLoading: Boolean(buffer?.loading),
    standalone: Boolean(standaloneBuffer),
    workspaceRoot: snapshot?.workspaceRoot ?? null,
    livePreview,
    firstLineIndent: isManuscript ? firstLineIndent : false,
    entityHighlightEnabled,
    typewriterMode,
    expansionSyntax,
    expansionPrefix,
    hasActiveExpansionSession: expansionFeature.hasActiveSession,
    entitiesVersionKey: bookIndex?.entities,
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
    attachExpansionViewCallbacks: expansionFeature.attachViewCallbacks,
    attachEntityHoverListeners: entityLinksFeature.attachHoverListeners,
    setViewState,
    pendingEditorJump,
    clearPendingEditorJump
  });

  const handleRenameFromHeader = useCallback(
    async (nextFileName: string): Promise<boolean> => {
      if (standaloneBuffer) return false;
      const ws = useWorkspaceStore.getState();
      const nextRel = await ws.renameEntry(relPath, nextFileName);
      if (!nextRel) return false;
      syncRenamedWorkspaceTabs(relPath, nextRel);
      if (ws.compareRelPath === relPath) ws.setCompareRelPath(nextRel);
      return true;
    },
    [relPath, standaloneBuffer]
  );

  const handleJumpToLine = useCallback((lineNumber: number) => {
    const view = viewRef.current;
    if (!view) return;
    const clampedLine = Math.max(1, Math.min(view.state.doc.lines, Math.floor(lineNumber)));
    const lineObj = view.state.doc.line(clampedLine);
    view.dispatch({
      selection: { anchor: lineObj.from, head: lineObj.to },
      effects: EditorView.scrollIntoView(lineObj.from, { y: "center" })
    });
    view.focus();
  }, []);

  const closeEditorContextMenu = useCallback(() => setEditorContextMenu(null), []);
  const handleFocusEditorBody = useCallback(() => viewRef.current?.focus(), []);

  const { copyPureManuscript, handleContainerKeyDown } = useEditorActions({
    viewRef,
    relPath,
    activeRelPath,
    isStandalone: Boolean(standaloneBuffer),
    bufferContent: buffer?.content ?? "",
    expansionSyntax,
    expansionPrefix,
    notify,
    onSaveRef,
    onTriggerExpansion: expansionFeature.triggerAtCursor,
    onJumpToNextExpansion: expansionFeature.jumpToNextExpansion
  });

  const netWords = useMemo(() => {
    if (!buffer) return 0;
    return countNovelNetWords(buffer.content, { syntax: expansionSyntax, prefix: expansionPrefix });
  }, [buffer, expansionPrefix, expansionSyntax]);

  const isNarrowEditor = useIsNarrowElement(mainRowRef, 720, isReady ? relPath : "");

  useEditorDraftAndAutoSave({
    standaloneBuffer,
    storeBuffer: isSecondary ? undefined : storeBuffer,
    workspaceRoot: snapshot?.workspaceRoot,
    relPath,
    isSecondary,
    autoSaveEnabled: !isSecondary && autoSaveEnabled,
    hasExpSession: expansionFeature.hasActiveSession,
    onSaveRef
  });

  const { handleSearchSelection, handleCreateCardFromSelection, handleQuickCreateEntity } =
    useEditorQuickActions({
      viewRef,
      ownerBook,
      snapshot,
      bookRelPath: foreshadowFeature.bookRelPath,
      notify
    });

  if (!buffer || buffer.loading) {
    return (
      <div className="ns-editor-empty">
        <span>正在读取 {relPath}…</span>
      </div>
    );
  }

  if (buffer.error) {
    return (
      <div className="ns-editor-empty is-error">
        <WarningCircle size={18} />
        <span>无法打开文件：{buffer.error}</span>
      </div>
    );
  }

  return (
    <div
      className={`ns-editor-pane ${isSecondary ? "is-secondary" : ""}`}
      onKeyDownCapture={handleContainerKeyDown}
    >
      <EditorSubbar
        relPath={relPath}
        bookId={ownerBook?.id}
        bookRoot={ownerBook?.bookRoot}
        isManuscript={isManuscript}
        isSecondary={isSecondary}
        localToast={localToast}
        firstLineIndent={firstLineIndent}
        entityHighlightEnabled={entityHighlightEnabled}
        typewriterMode={typewriterMode}
        outgoingCount={outgoingLinks.length}
        backlinksCount={backlinks.length}
        backlinksOpen={backlinksOpen}
        timeMachineOpen={timeMachineOpen}
        netWords={netWords}
        dirty={buffer.dirty}
        saving={buffer.saving}
        lastSavedAt={buffer.lastSavedAt}
        onToggleFirstLineIndent={() =>
          void useEditorPrefsStore.getState().toggleFirstLineIndent(ownerBook?.id, ownerBook?.bookRoot)
        }
        onToggleEntityHighlight={() =>
          void useEditorPrefsStore.getState().toggleEntityHighlight(ownerBook?.id, ownerBook?.bookRoot)
        }
        onToggleTypewriterMode={() =>
          void useEditorPrefsStore.getState().toggleTypewriterMode(ownerBook?.id, ownerBook?.bookRoot)
        }
        onTriggerExpansion={() => void expansionFeature.triggerAtCursor(false)}
        onCopyPureManuscript={() => void copyPureManuscript()}
        onToggleBacklinks={() => setBacklinksOpen((v) => !v)}
        onToggleTimeMachine={() => setTimeMachineOpen((v) => !v)}
        onSave={() => onSaveRef.current()}
      />

      <div ref={mainRowRef} className="ns-editor-main-row">
        <div className="ns-cm-wrapper">
          <DocumentTitleHeader
            relPath={relPath}
            fileName={buffer.name}
            isSecondary={isSecondary}
            readOnly={Boolean(standaloneBuffer)}
            onRename={handleRenameFromHeader}
            onFocusEditorBody={handleFocusEditorBody}
            onNotify={notify}
          />
          <div ref={hostRef} className="ns-cm-host" data-doc-genre={isManuscript ? "manuscript" : "structured"} />
          <NovelEditorContextMenus
            mountedView={mountedView}
            viewRef={viewRef}
            plugins={plugins}
            relPath={relPath}
            bookRelPath={foreshadowFeature.bookRelPath}
            selectionTick={selectionTick}
            editorContextMenu={editorContextMenu}
            disabled={expansionFeature.hasActiveSession}
            onSearchSelection={handleSearchSelection}
            onCreateCardFromSelection={(clean, fromOff) =>
              void handleCreateCardFromSelection(clean, fromOff)
            }
            onQuickCreateEntity={(kind, clean) => void handleQuickCreateEntity(kind, clean)}
            onClose={closeEditorContextMenu}
            onNotify={notify}
          />
        </div>
        {isManuscript && !isSecondary && timeMachineOpen && (
          <Suspense fallback={null}>
            <TimeMachineDrawer
              open={timeMachineOpen}
              overlay={isNarrowEditor}
              bookId={ownerBook?.id}
              bookRoot={ownerBook?.bookRoot}
              relPath={relPath}
              currentContent={buffer.content}
              onClose={() => setTimeMachineOpen(false)}
              onNotify={notify}
              onRestored={handleRestored}
            />
          </Suspense>
        )}
      </div>

      {!isSecondary && (
        <BacklinksPanel
          open={backlinksOpen}
          backlinks={backlinks}
          outgoingLinks={outgoingLinks}
          isManuscript={isManuscript}
          onToggle={() => setBacklinksOpen((v) => !v)}
          onOpenNote={handleOpenLinkedNote}
          onJumpToLine={handleJumpToLine}
        />
      )}

      {plugins.map((plugin) => (
        <Fragment key={plugin.id}>{plugin.overlaySlot}</Fragment>
      ))}
    </div>
  );
}

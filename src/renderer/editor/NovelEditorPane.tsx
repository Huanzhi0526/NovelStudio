import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EditorView } from "@codemirror/view";
import { AlertCircle } from "lucide-react";
import { MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import { stripInlineColorTags } from "../../shared/editor-formatting";
import { countNovelNetWords } from "../../shared/markdown-clean";
import { formatShortcut } from "../../shared/shortcut-label";
import { useEntityLinksFeature } from "../features/entity-links/entity-links-plugin";
import { useExpansionFeature } from "../features/expansion/expansion-plugin";
import { useForeshadowFeature } from "../features/foreshadow/foreshadow-plugin";
import { openWorkspaceTab } from "../layout/dockview-bridge";
import { useIsNarrowElement } from "../layout/useLayoutBudget";
import { useEditorPrefsStore } from "../stores/editor-prefs-store";
import { useSettingsStore } from "../stores/settings-store";
import { resolveBookIdForRelPath } from "../stores/workspace-state-types";
import { useWorkspaceStore } from "../stores/workspace-store";
import { BacklinksPanel } from "./BacklinksPanel";
import {
  createEditorCompartments,
  createNovelEditorState,
  externalSyncAnnotation,
  reconfigureExpansionScrollMargins,
  reconfigureNovelEditor,
  Transaction
} from "./cm6-setup";
import { EditorCursorContextMenu } from "./EditorCursorContextMenu";
import { EditorSubbar } from "./EditorSubbar";
import { SelectionFloatingBar } from "./SelectionFloatingBar";
import { TimeMachineDrawer, useChapterTimeMachine } from "./TimeMachineDrawer";
import type { NovelEditorPaneProps, StandaloneEditorBuffer } from "./editor-pane-types";
import { applyColorMarkInView } from "./extensions/color-mark";
import { applyHeadingLevelInView } from "./extensions/writer-keymap";
import type { EditorFeaturePlugin } from "./plugin-types";
import { useEditorActions } from "./useEditorActions";
import { attachViewStateTracking, useEditorDraftAndAutoSave } from "./useEditorPersistence";

export type { NovelEditorPaneProps, StandaloneEditorBuffer };

function isManuscriptRelPath(relPath: string): boolean {
  const parts = relPath.split("/");
  return parts[0] === MANUSCRIPT_DIR_NAME || parts[1] === MANUSCRIPT_DIR_NAME;
}

export function NovelEditorPane({ relPath, standaloneBuffer }: NovelEditorPaneProps) {
  const storeBuffer = useWorkspaceStore((s) => s.openFiles[relPath]);
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const settings = useWorkspaceStore((s) => s.settings);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const activeRelPath = useWorkspaceStore((s) => s.activeRelPath);
  const savedViewState = useWorkspaceStore((s) => s.viewStates[relPath]);
  const updateFileContent = useWorkspaceStore((s) => s.updateFileContent);
  const syncRestoredFileContent = useWorkspaceStore((s) => s.syncRestoredFileContent);
  const saveFile = useWorkspaceStore((s) => s.saveFile);
  const setViewState = useWorkspaceStore((s) => s.setViewState);
  const flashStatus = useWorkspaceStore((s) => s.flashStatus);
  const autoSaveEnabled = settings?.autoSaveEnabled !== false;

  const {
    livePreview,
    firstLineIndent,
    entityHighlightEnabled,
    typewriterMode,
    expansionSyntax,
    expansionPrefix,
    autoIncludeMaterials,
    expansionDefaultLength,
    bookIndexById,
    toggleFirstLineIndent,
    toggleEntityHighlight,
    toggleTypewriterMode
  } = useEditorPrefsStore();
  const openSettingsModal = useSettingsStore((s) => s.openModal);

  const [backlinksOpen, setBacklinksOpen] = useState(false);
  const [timeMachineOpen, setTimeMachineOpen] = useState(false);
  const [localToast, setLocalToast] = useState<string | null>(null);
  const [hintDismissed, setHintDismissed] = useState(false);
  const [selectionTick, setSelectionTick] = useState(0);
  const [mountedView, setMountedView] = useState<EditorView | null>(null);
  const [editorContextMenu, setEditorContextMenu] = useState<
    { kind: "selection" | "cursor"; x: number; y: number } | null
  >(null);
  const mainRowRef = useRef<HTMLDivElement | null>(null);

  const buffer = standaloneBuffer ?? storeBuffer;
  const isManuscript = isManuscriptRelPath(relPath);
  const isReady = Boolean(buffer && !buffer.loading && !buffer.error);

  const ownerBook = useMemo(() => {
    if (!snapshot) return null;
    const resolvedId = resolveBookIdForRelPath(snapshot, relPath) ?? activeBookId;
    return snapshot.books.find((b) => b.id === resolvedId) ?? snapshot.books[0] ?? null;
  }, [snapshot, relPath, activeBookId]);

  const bookIndex = ownerBook ? bookIndexById[ownerBook.id] : undefined;
  const backlinks = useMemo(
    () => bookIndex?.backlinksByTarget[relPath] ?? [],
    [bookIndex, relPath]
  );

  const notify = useCallback(
    (msg: string) => {
      if (standaloneBuffer?.onNotify) standaloneBuffer.onNotify(msg);
      else if (standaloneBuffer) {
        setLocalToast(msg);
        setTimeout(() => setLocalToast(null), 2600);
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
    else updateFileContent(relPath, next);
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
      else syncRestoredFileContent(relPath, restored, contentHash);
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
    const ok = await saveFile(relPath);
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

  const initialContent = buffer?.content ?? "";
  const latestSelectionRef = useRef<{ anchor: number; head: number }>({
    anchor: savedViewState?.anchor ?? 0,
    head: savedViewState?.head ?? 0
  });
  const savedViewStateRef = useRef(savedViewState);
  savedViewStateRef.current = savedViewState;

  useEffect(() => {
    setHintDismissed(false);
    setEditorContextMenu(null);
  }, [relPath]);

  const closeEditorContextMenu = useCallback(() => {
    setEditorContextMenu(null);
  }, []);

  const hasActiveExpansionSession = expansionFeature.hasActiveSession;
  const hasActiveExpansionRef = useRef(hasActiveExpansionSession);
  hasActiveExpansionRef.current = hasActiveExpansionSession;

  useEffect(() => {
    if (hasActiveExpansionSession) {
      setEditorContextMenu(null);
    }
  }, [hasActiveExpansionSession]);

  useEffect(() => {
    if (!mountedView) return;
    const onContextMenu = (e: MouseEvent) => {
      if (hasActiveExpansionRef.current) return;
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
  }, [mountedView]);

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
        setSelectionTick((t) => t + 1);
      }
    });

    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;
    setMountedView(view);
    expansionFeature.attachViewCallbacks(view);
    const detachHover = entityLinksFeature.attachHoverListeners(view.dom);
    const detachViewState = attachViewStateTracking({
      view,
      viewRef,
      standalone: Boolean(standaloneBuffer),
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
    isManuscript,
    bookIndex
  ]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !buffer || buffer.loading) return;
    if (buffer.content === lastSyncedContentRef.current) return;
    const docText = view.state.doc.toString();
    if (buffer.content !== docText) {
      lastSyncedContentRef.current = buffer.content;
      view.dispatch({
        changes: { from: 0, to: docText.length, insert: buffer.content },
        annotations: [externalSyncAnnotation.of(true), Transaction.addToHistory.of(false)]
      });
    }
  }, [buffer]);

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
    storeBuffer,
    workspaceRoot: snapshot?.workspaceRoot,
    relPath,
    autoSaveEnabled,
    hasExpSession: expansionFeature.hasActiveSession,
    onSaveRef
  });

  useEffect(() => {
    if (!viewRef.current) return;
    reconfigureExpansionScrollMargins(
      viewRef.current,
      compartmentsRef.current,
      expansionFeature.hasActiveSession
    );
  }, [expansionFeature.hasActiveSession]);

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
        <AlertCircle size={18} />
        <span>无法打开文件：{buffer.error}</span>
      </div>
    );
  }

  return (
    <div className="ns-editor-pane" onKeyDownCapture={handleContainerKeyDown}>
      <EditorSubbar
        relPath={relPath}
        isManuscript={isManuscript}
        localToast={localToast}
        firstLineIndent={firstLineIndent}
        entityHighlightEnabled={entityHighlightEnabled}
        typewriterMode={typewriterMode}
        backlinksCount={backlinks.length}
        backlinksOpen={backlinksOpen}
        timeMachineOpen={timeMachineOpen}
        netWords={netWords}
        dirty={buffer.dirty}
        saving={buffer.saving}
        lastSavedAt={buffer.lastSavedAt}
        onToggleFirstLineIndent={() => void toggleFirstLineIndent(ownerBook?.id, ownerBook?.bookRoot)}
        onToggleEntityHighlight={() => void toggleEntityHighlight(ownerBook?.id, ownerBook?.bookRoot)}
        onToggleTypewriterMode={() => void toggleTypewriterMode(ownerBook?.id, ownerBook?.bookRoot)}
        onTriggerExpansion={() => void expansionFeature.triggerAtCursor(false)}
        onCopyPureManuscript={() => void copyPureManuscript()}
        onToggleBacklinks={() => setBacklinksOpen((v) => !v)}
        onToggleTimeMachine={() => setTimeMachineOpen((v) => !v)}
        onSave={() => onSaveRef.current()}
      />

      {isManuscript && !autoSaveEnabled && buffer.dirty && buffer.savedContent.length === 0 && !hintDismissed && (
        <div className="ns-first-edit-hint" role="status">
          <span>
            当前空白章节有未保存内容，请按 <kbd>{formatShortcut("Mod+S")}</kbd> 保存原稿。
          </span>
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            onClick={() => setHintDismissed(true)}
          >
            知道了
          </button>
        </div>
      )}

      <div ref={mainRowRef} className="ns-editor-main-row">
        <div className="ns-cm-wrapper">
          <div ref={hostRef} className="ns-cm-host" />
          <SelectionFloatingBar
            view={mountedView}
            plugins={plugins}
            relPath={relPath}
            bookRelPath={foreshadowFeature.bookRelPath}
            selectionTick={selectionTick}
            anchorPoint={
              editorContextMenu?.kind === "selection"
                ? { x: editorContextMenu.x, y: editorContextMenu.y }
                : null
            }
            disabled={expansionFeature.hasActiveSession}
            onApplyHeadingLevel={(level) => {
              if (viewRef.current) {
                applyHeadingLevelInView(viewRef.current, level);
                viewRef.current.focus();
              }
            }}
            onApplyColor={(color) => {
              if (viewRef.current) {
                applyColorMarkInView(viewRef.current, color);
                viewRef.current.focus();
              }
            }}
            onClose={closeEditorContextMenu}
            onNotify={notify}
          />
          <EditorCursorContextMenu
            view={mountedView}
            anchorPoint={
              editorContextMenu?.kind === "cursor"
                ? { x: editorContextMenu.x, y: editorContextMenu.y }
                : null
            }
            disabled={expansionFeature.hasActiveSession}
            onApplyHeadingLevel={(level) => {
              if (viewRef.current) {
                applyHeadingLevelInView(viewRef.current, level);
                viewRef.current.focus();
              }
            }}
            onClose={closeEditorContextMenu}
            onNotify={notify}
          />
        </div>
        {isManuscript && (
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
        )}
      </div>

      <BacklinksPanel
        open={backlinksOpen}
        backlinks={backlinks}
        onToggle={() => setBacklinksOpen((v) => !v)}
        onOpenNote={handleOpenLinkedNote}
      />

      {plugins.map((plugin) => (
        <Fragment key={plugin.id}>{plugin.overlaySlot}</Fragment>
      ))}
    </div>
  );
}

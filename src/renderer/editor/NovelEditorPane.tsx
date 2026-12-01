import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EditorView } from "@codemirror/view";
import { AlertCircle } from "lucide-react";
import { MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import { cleanMarkdownForPureCopy, countNovelNetWords } from "../../shared/markdown-clean";
import { formatShortcut } from "../../shared/shortcut-label";
import type { BookNoteIndexItem, EntityDictionaryItem } from "../../shared/types";
import { openWorkspaceTab } from "../layout/dockview-bridge";
import { useIsNarrowElement } from "../layout/useLayoutBudget";
import { useAssistantDraftStore } from "../stores/assistant-draft-store";
import {
  registerActiveEditorHandlers,
  useEditorPrefsStore
} from "../stores/editor-prefs-store";
import { useSettingsStore } from "../stores/settings-store";
import { resolveBookIdForRelPath } from "../stores/workspace-state-types";
import { useWorkspaceStore } from "../stores/workspace-store";
import { BacklinksPanel } from "./BacklinksPanel";
import {
  copyTextToClipboard,
  createEditorCompartments,
  createNovelEditorState,
  externalSyncAnnotation,
  reconfigureExpansionScrollMargins,
  reconfigureNovelEditor,
  Transaction
} from "./cm6-setup";
import { EditorSubbar } from "./EditorSubbar";
import { EntityHoverCard } from "./EntityHoverCard";
import { ExpansionModal } from "./ExpansionModal";
import { countPreviewChars } from "./expansion-runner";
import {
  findNextExpansionTargetInView,
  selectExpansionRangeInView
} from "./extensions/expansion-targets";
import { InlineReviewBar } from "./InlineReviewBar";
import { TimeMachineDrawer, useChapterTimeMachine } from "./TimeMachineDrawer";
import type { NovelEditorPaneProps, StandaloneEditorBuffer } from "./editor-pane-types";
import { useEditorHoverCard } from "./useEditorHoverCard";
import { attachViewStateTracking, useEditorDraftAndAutoSave } from "./useEditorPersistence";
import { useInlineExpansion } from "./useInlineExpansion";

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
  const rightSidebarOpen = useWorkspaceStore((s) => s.rightSidebarOpen);
  const toggleRightSidebar = useWorkspaceStore((s) => s.toggleRightSidebar);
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
    toggleLivePreview,
    toggleFirstLineIndent,
    toggleEntityHighlight,
    toggleTypewriterMode
  } = useEditorPrefsStore();
  const addAttachment = useAssistantDraftStore((s) => s.addAttachment);
  const openSettingsModal = useSettingsStore((s) => s.openModal);

  const [backlinksOpen, setBacklinksOpen] = useState(false);
  const [timeMachineOpen, setTimeMachineOpen] = useState(false);
  const [localToast, setLocalToast] = useState<string | null>(null);
  const [hintDismissed, setHintDismissed] = useState(false);
  const mainRowRef = useRef<HTMLDivElement | null>(null);

  const buffer = standaloneBuffer ?? storeBuffer;
  const isManuscript = isManuscriptRelPath(relPath);

  const ownerBook = useMemo(() => {
    if (!snapshot) return null;
    const resolvedId = resolveBookIdForRelPath(snapshot, relPath) ?? activeBookId;
    return snapshot.books.find((b) => b.id === resolvedId) ?? snapshot.books[0] ?? null;
  }, [snapshot, relPath, activeBookId]);

  const bookIndex = ownerBook ? bookIndexById[ownerBook.id] : undefined;
  const notesRef = useRef<ReadonlyArray<BookNoteIndexItem>>([]);
  const entitiesRef = useRef<ReadonlyArray<EntityDictionaryItem>>([]);
  notesRef.current = bookIndex?.notes ?? [];
  entitiesRef.current = bookIndex?.entities ?? [];

  const backlinks = useMemo(
    () => bookIndex?.backlinksByTarget[relPath] ?? [],
    [bookIndex, relPath]
  );

  const notify = useCallback(
    (msg: string) => {
      if (standaloneBuffer?.onNotify) {
        standaloneBuffer.onNotify(msg);
      } else if (standaloneBuffer) {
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
    enabled: isManuscript && Boolean(buffer && !buffer.loading && !buffer.error),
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

  const expansion = useInlineExpansion({
    viewRef,
    relPath,
    chapterName: buffer?.name.replace(/\.md$/i, "") ?? relPath,
    activeBook: ownerBook,
    notify,
    onContentCommitted: (next) => onContentChangeRef.current(next)
  });

  const hover = useEditorHoverCard(notesRef);

  const handleOpenLinkedNote = useCallback(
    (targetRelPath: string, splitRight: boolean) => {
      hover.setHoverCard(null);
      if (standaloneBuffer && window.novelApi) {
        void window.novelApi.window.openPopout({ relPath: targetRelPath });
        return;
      }
      void openWorkspaceTab(targetRelPath, splitRight ? { direction: "right" } : undefined);
    },
    [hover, standaloneBuffer]
  );

  const handleOpenLinkRef = useRef(handleOpenLinkedNote);
  handleOpenLinkRef.current = handleOpenLinkedNote;

  const isReady = Boolean(buffer && !buffer.loading && !buffer.error);
  const initialContent = buffer?.content ?? "";
  const latestSelectionRef = useRef<{ anchor: number; head: number }>({
    anchor: savedViewState?.anchor ?? 0,
    head: savedViewState?.head ?? 0
  });
  const savedViewStateRef = useRef(savedViewState);
  savedViewStateRef.current = savedViewState;

  useEffect(() => {
    setHintDismissed(false);
  }, [relPath]);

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
      entityHighlightEnabled,
      typewriterMode,
      isManuscript,
      expansionSyntax,
      expansionPrefix,
      getNotes: () => notesRef.current,
      getEntities: () => entitiesRef.current,
      onOpenLink: (target, opts) => handleOpenLinkRef.current(target, opts.splitRight),
      onDocChanged: (next) => onContentChangeRef.current(next),
      onSelectionChanged: (anchor, head) => {
        latestSelectionRef.current = { anchor, head };
      }
    });

    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;
    expansion.attachViewCallbacks(view);
    const detachHover = hover.attachHoverListeners(view.dom);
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
      if (viewRef.current === view) viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isReady, relPath]);

  useEffect(() => {
    if (!viewRef.current) return;
    reconfigureNovelEditor(viewRef.current, compartmentsRef.current, {
      livePreview, firstLineIndent, entityHighlightEnabled, typewriterMode,
      isManuscript, expansionSyntax, expansionPrefix, getEntities: () => entitiesRef.current
    });
  }, [livePreview, firstLineIndent, entityHighlightEnabled, typewriterMode, expansionSyntax, expansionPrefix, isManuscript, bookIndex]);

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

  const jumpToNextExpansion = useCallback(() => {
    const view = viewRef.current;
    if (!view) return;
    const next = findNextExpansionTargetInView(view, {
      syntax: expansionSyntax,
      prefix: expansionPrefix
    });
    if (!next) {
      notify("当前章节没有待扩写括号。");
      return;
    }
    selectExpansionRangeInView(view, next.from, next.to);
    view.focus();
  }, [expansionPrefix, expansionSyntax, notify]);

  const copyPureManuscript = useCallback(async () => {
    const docText = viewRef.current?.state.doc.toString() ?? buffer?.content ?? "";
    const pure = cleanMarkdownForPureCopy(docText, {
      syntax: expansionSyntax,
      prefix: expansionPrefix
    });
    if (!pure) {
      notify("当前文档清洗后为空，未复制。");
      return;
    }
    const ok = await copyTextToClipboard(pure);
    notify(
      ok
        ? `已复制纯净正文（${countNovelNetWords(pure).toLocaleString("zh-CN")} 字）`
        : "写入剪贴板失败，请检查系统剪贴板权限。"
    );
  }, [buffer?.content, expansionPrefix, expansionSyntax, notify]);

  const sendSelectionToAssistant = useCallback(() => {
    const view = viewRef.current;
    if (!view) return;
    const sel = view.state.selection.main;
    const line = view.state.doc.lineAt(sel.head);
    const from = sel.empty ? line.from : sel.from;
    const to = sel.empty ? line.to : sel.to;
    const text = view.state.sliceDoc(from, to).trim();
    if (!text) {
      notify("请先选中正文内容或将光标置于非空行再按 Alt+L。");
      return;
    }
    const startLine = view.state.doc.lineAt(from).number;
    const endLine = view.state.doc.lineAt(Math.max(from, to - (to > from ? 1 : 0))).number;
    addAttachment({ relPath, startLine, endLine, text });
    if (!standaloneBuffer && !rightSidebarOpen) toggleRightSidebar();
    notify(`已投递 L${startLine}${endLine > startLine ? `-L${endLine}` : ""} 选区到右侧助手`);
  }, [addAttachment, notify, relPath, rightSidebarOpen, standaloneBuffer, toggleRightSidebar]);

  useEffect(() => {
    if (standaloneBuffer || activeRelPath !== relPath) return;
    registerActiveEditorHandlers({ jumpToNextExpansion, copyPureManuscript });
    return () => registerActiveEditorHandlers(null);
  }, [activeRelPath, copyPureManuscript, jumpToNextExpansion, relPath, standaloneBuffer]);

  const handleContainerKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const mod = event.ctrlKey || event.metaKey;
    const lower = event.key.toLowerCase();
    if (mod && !event.shiftKey && lower === "s") {
      event.preventDefault();
      onSaveRef.current();
    } else if (mod && event.shiftKey && lower === "c") {
      event.preventDefault();
      void copyPureManuscript();
    } else if (event.altKey && !mod && lower === "e") {
      event.preventDefault();
      event.stopPropagation();
      void expansion.triggerAtCursor(event.shiftKey);
    } else if (event.altKey && !mod && !event.shiftKey && lower === "l") {
      event.preventDefault();
      event.stopPropagation();
      sendSelectionToAssistant();
    } else if (event.key === "F2" && !mod && !event.altKey) {
      event.preventDefault();
      jumpToNextExpansion();
    }
  };

  const netWords = useMemo(() => {
    if (!buffer) return 0;
    return countNovelNetWords(buffer.content, { syntax: expansionSyntax, prefix: expansionPrefix });
  }, [buffer, expansionPrefix, expansionSyntax]);

  const expSnap = expansion.snapshot;
  const modalTarget = expansion.modalState.target;
  const hasExpSession = Boolean(expSnap);
  const isNarrowEditor = useIsNarrowElement(mainRowRef, 720, isReady ? relPath : "");

  useEditorDraftAndAutoSave({
    standaloneBuffer,
    storeBuffer,
    workspaceRoot: snapshot?.workspaceRoot,
    relPath,
    autoSaveEnabled,
    hasExpSession,
    onSaveRef
  });

  useEffect(() => {
    if (!viewRef.current) return;
    reconfigureExpansionScrollMargins(viewRef.current, compartmentsRef.current, hasExpSession);
  }, [hasExpSession]);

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
        livePreview={livePreview}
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
        onToggleLivePreview={toggleLivePreview}
        onToggleFirstLineIndent={() => void toggleFirstLineIndent(ownerBook?.id, ownerBook?.bookRoot)}
        onToggleEntityHighlight={() => void toggleEntityHighlight(ownerBook?.id, ownerBook?.bookRoot)}
        onToggleTypewriterMode={() => void toggleTypewriterMode(ownerBook?.id, ownerBook?.bookRoot)}
        onTriggerExpansion={() => void expansion.triggerAtCursor(false)}
        onCopyPureManuscript={() => void copyPureManuscript()}
        onToggleBacklinks={() => setBacklinksOpen((v) => !v)}
        onToggleTimeMachine={() => setTimeMachineOpen((v) => !v)}
        onSave={() => onSaveRef.current()}
      />

      {isManuscript && buffer.dirty && buffer.savedContent.length === 0 && !hintDismissed && (
        <div className="ns-first-edit-hint" role="status">
          <span>
            当前空白章节有未保存内容，请按 <kbd>{formatShortcut("Mod+S")}</kbd> 保存原稿（可在「设置 → 编辑与扩写」开启停笔自动保存）。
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
          {expSnap && (
            <InlineReviewBar
              status={expSnap.status}
              promptPreview={expSnap.promptPreview}
              draftCharCount={countPreviewChars(expSnap.draftText)}
              versionIndex={expSnap.versionIdx}
              versionCount={expSnap.versions.length}
              escArmed={expSnap.escArmed}
              errorMessage={expSnap.errorMessage}
              errorCode={expSnap.errorCode}
              onStopGenerating={expansion.stopGenerating}
              onScrollToPreview={expansion.scrollToPreview}
              onSwitchVersion={expansion.switchVersion}
              onToggleEditing={expansion.toggleEditing}
              onReopenSettings={expansion.reopenSettingsModal}
              onOpenProviderSettings={() => void openSettingsModal("providers")}
              onRegenerate={expansion.regenerate}
              onDiscard={expansion.discard}
              onCommit={expansion.commit}
            />
          )}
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

      <BacklinksPanel open={backlinksOpen} backlinks={backlinks} onToggle={() => setBacklinksOpen((v) => !v)} onOpenNote={handleOpenLinkedNote} />
      <EntityHoverCard
        card={hover.hoverCard}
        onMouseEnterCard={hover.cancelHideHover}
        onMouseLeaveCard={hover.scheduleHideHover}
        onOpenNote={handleOpenLinkedNote}
        onClose={() => hover.setHoverCard(null)}
      />

      <ExpansionModal
        open={expansion.modalState.open}
        book={ownerBook}
        chapterName={buffer.name.replace(/\.md$/i, "")}
        originalPrompt={modalTarget?.prompt ?? ""}
        beforeText={modalTarget ? expansion.modalState.chapterText.slice(0, modalTarget.from) : ""}
        afterText={modalTarget ? expansion.modalState.chapterText.slice(modalTarget.to) : ""}
        autoIncludeMaterials={autoIncludeMaterials}
        defaultTargetLength={expansionDefaultLength}
        initialUseMaterials={expansion.modalState.initialUseMaterials}
        initialMaterials={expansion.modalState.initialMaterials}
        initialKbCards={expansion.modalState.initialKbCards}
        initialPromptOverride={expansion.modalState.initialPromptOverride}
        initialExtraInstruction={expansion.modalState.initialExtraInstruction}
        initialTargetLength={expansion.modalState.initialTargetLength}
        onClose={expansion.closeModal}
        onSubmit={expansion.handleModalSubmit}
      />
    </div>
  );
}

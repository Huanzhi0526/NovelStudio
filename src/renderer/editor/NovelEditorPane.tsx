import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EditorView } from "@codemirror/view";
import { WarningCircle } from "@phosphor-icons/react";
import { MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import { stripInlineColorTags } from "../../shared/editor-formatting";
import { countNovelNetWords } from "../../shared/markdown-clean";
import { useEntityLinksFeature } from "../features/entity-links/entity-links-plugin";
import { useExpansionFeature } from "../features/expansion/expansion-plugin";
import { useForeshadowFeature } from "../features/foreshadow/foreshadow-plugin";
import { openWorkspaceTab, syncRenamedWorkspaceTabs } from "../layout/dockview-bridge";
import { useIsNarrowElement } from "../layout/useLayoutBudget";
import { useCardStore } from "../stores/card-store";
import { normalizeBookCacheKey, useEditorPrefsStore } from "../stores/editor-prefs-store";
import { useSettingsStore } from "../stores/settings-store";
import { flattenWorkspaceFiles, resolveBookIdForRelPath } from "../stores/workspace-state-types";
import { useWorkspaceStore } from "../stores/workspace-store";
import { BacklinksPanel } from "./BacklinksPanel";
import { DocumentTitleHeader } from "./DocumentTitleHeader";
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

function computeMinimalStringDiff(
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

export function NovelEditorPane({
  relPath,
  standaloneBuffer,
  isSecondary = false
}: NovelEditorPaneProps) {
  const storeBuffer = useWorkspaceStore((s) => s.openFiles[relPath]);
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const settings = useWorkspaceStore((s) => s.settings);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const activeRelPath = useWorkspaceStore((s) => s.activeRelPath);
  const savedViewState = useWorkspaceStore((s) => s.viewStates[relPath]);
  const updateFileContent = useWorkspaceStore((s) => s.updateFileContent);
  const syncRestoredFileContent = useWorkspaceStore((s) => s.syncRestoredFileContent);
  const saveFile = useWorkspaceStore((s) => s.saveFile);
  const renameEntry = useWorkspaceStore((s) => s.renameEntry);
  const setViewState = useWorkspaceStore((s) => s.setViewState);
  const flashStatus = useWorkspaceStore((s) => s.flashStatus);
  const pendingEditorJump = useWorkspaceStore((s) => s.pendingEditorJump);
  const clearPendingEditorJump = useWorkspaceStore((s) => s.clearPendingEditorJump);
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

  const bookIndex = ownerBook
    ? bookIndexById[normalizeBookCacheKey(ownerBook.id, ownerBook.bookRoot)]
    : undefined;
  const backlinks = useMemo(
    () => bookIndex?.backlinksByTarget[relPath] ?? [],
    [bookIndex, relPath]
  );
  const outgoingLinks = useMemo(
    () => bookIndex?.outgoingBySource?.[relPath] ?? [],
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

  const initialContent = buffer?.content ?? "";
  const latestSelectionRef = useRef<{ anchor: number; head: number }>({
    anchor: savedViewState?.anchor ?? 0,
    head: savedViewState?.head ?? 0
  });
  const savedViewStateRef = useRef(savedViewState);
  savedViewStateRef.current = savedViewState;

  useEffect(() => {
    setEditorContextMenu(null);
  }, [relPath]);

  const handleRenameFromHeader = useCallback(
    async (nextFileName: string): Promise<boolean> => {
      if (standaloneBuffer) return false;
      const nextRel = await renameEntry(relPath, nextFileName);
      if (!nextRel) return false;
      syncRenamedWorkspaceTabs(relPath, nextRel);
      const ws = useWorkspaceStore.getState();
      if (ws.compareRelPath === relPath) {
        ws.setCompareRelPath(nextRel);
      }
      return true;
    },
    [relPath, renameEntry, standaloneBuffer]
  );

  const handleFocusEditorBody = useCallback(() => {
    const view = viewRef.current;
    if (!view) return;
    view.focus();
  }, []);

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
    const diff = computeMinimalStringDiff(docText, buffer.content);
    if (diff) {
      lastSyncedContentRef.current = buffer.content;
      view.dispatch({
        changes: diff,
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
    storeBuffer: isSecondary ? undefined : storeBuffer,
    workspaceRoot: snapshot?.workspaceRoot,
    relPath,
    autoSaveEnabled: !isSecondary && autoSaveEnabled,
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
      const clampedLine = Math.max(1, Math.min(mountedView.state.doc.lines, Math.floor(pendingEditorJump.line)));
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

  const handleSearchSelection = useCallback((cleanSelected: string) => {
    const q = cleanSelected.replace(/\s+/g, " ").trim().slice(0, 80);
    if (!q) return;
    const ws = useWorkspaceStore.getState();
    ws.setSearchQuery(q);
    ws.setSidebarTab("search");
    void ws.runSearch(q);
  }, []);

  const handleCreateCardFromSelection = useCallback(
    async (cleanSelected: string, fromOffset: number) => {
      if (!ownerBook) {
        notify("请先打开一部作品后再创建卡片");
        return;
      }
      const flat = cleanSelected.replace(/\s+/g, " ").trim();
      const title = flat.length > 18 ? `${flat.slice(0, 18)}…` : flat || "选段摘录";
      const createdAtLine = viewRef.current
        ? viewRef.current.state.doc.lineAt(Math.max(0, Math.min(fromOffset, viewRef.current.state.doc.length))).number
        : undefined;
      const result = await useCardStore.getState().upsertCardForBook(
        ownerBook.id,
        ownerBook.bookRoot,
        {
          title,
          content: cleanSelected.trim(),
          origin: {
            kind: "doc-excerpt",
            relPath: foreshadowFeature.bookRelPath,
            anchorSnippet: cleanSelected.trim().slice(0, 64),
            ...(createdAtLine !== undefined ? { createdAtLine } : {})
          }
        }
      );
      if (!result.ok) {
        notify(`创建卡片失败：${result.error}`);
        return;
      }
      notify(`已创建卡片「${result.card.title}」`);
    },
    [ownerBook, foreshadowFeature.bookRelPath, notify]
  );

  const handleQuickCreateEntity = useCallback(
    async (kind: "character" | "setting", rawName: string) => {
      const cleanedName = rawName
        .replace(/[\r\n]+/g, " ")
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, "")
        .replace(/^\.+/, "")
        .trim()
        .slice(0, 24)
        .trim();
      if (!cleanedName) {
        notify("所选文本无法作为有效文档名称");
        return;
      }
      const ws = useWorkspaceStore.getState();
      const folder = kind === "character" ? "人物" : "设定";
      const targetRelPath =
        snapshot?.mode === "vault" && ownerBook
          ? `${ownerBook.id}/${folder}/${cleanedName}.md`
          : `${folder}/${cleanedName}.md`;

      const exists = snapshot
        ? flattenWorkspaceFiles(snapshot.tree).some((f) => f.relPath === targetRelPath)
        : false;
      if (!exists) {
        const template =
          kind === "character"
            ? `# ${cleanedName}\n\n## 基础信息\n- 身份：\n- 性格：\n- 目标：\n\n## 人物弧光\n\n`
            : `# ${cleanedName}\n\n## 核心设定\n\n## 规则与限制\n\n`;
        const ok = await ws.createFile(targetRelPath, template);
        if (!ok) return;
      }
      ws.openEntityDocModal(targetRelPath);
      notify(exists ? `已打开${kind === "character" ? "人物" : "设定"}「${cleanedName}」` : `已新建${kind === "character" ? "人物" : "设定"}「${cleanedName}」`);
    },
    [notify, ownerBook, snapshot]
  );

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
        onToggleFirstLineIndent={() => void toggleFirstLineIndent(ownerBook?.id, ownerBook?.bookRoot)}
        onToggleEntityHighlight={() => void toggleEntityHighlight(ownerBook?.id, ownerBook?.bookRoot)}
        onToggleTypewriterMode={() => void toggleTypewriterMode(ownerBook?.id, ownerBook?.bookRoot)}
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
            onSearchSelection={handleSearchSelection}
            onCreateCardFromSelection={(clean, fromOff) => void handleCreateCardFromSelection(clean, fromOff)}
            onQuickCreateEntity={(kind, clean) => void handleQuickCreateEntity(kind, clean)}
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
        {isManuscript && !isSecondary && (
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

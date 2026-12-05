import { useCallback, useEffect, useRef, useState } from "react";
import { EditorView } from "@codemirror/view";
import type {
  BookContextInfo,
  ExpansionTargetLength,
  ResolvedMaterial
} from "../../shared/types";
import { useEditorPrefsStore } from "../stores/editor-prefs-store";
import {
  resolveMaterialsForQuickExpansion,
  useExpansionSessionHotkeys
} from "./expansion-runner";
import {
  applyAtomicExpansion,
  findExpansionTargetInView,
  findExplicitBracketTargetInView,
  selectExpansionRangeInView,
  type EditorExpansionTarget
} from "./extensions/expansion-targets";
import {
  inlinePreviewField,
  registerInlinePreviewCallbacks
} from "./extensions/inline-preview-field";
import type { ExpansionKbCardRef, ExpansionModalSubmitPayload } from "./ExpansionModal";
import {
  buildExpansionSessionSnapshot,
  cancelSessionRequest,
  clearSessionEscTimer,
  createInternalExpansionSession,
  dispatchInlinePreviewEffect,
  formatExpansionCursorHint,
  resolveCurrentExpansionTarget,
  runExpansionSessionGeneration,
  useExpansionChunkSubscription,
  type ExpansionModalState,
  type InlineExpansionSessionSnapshot,
  type InternalExpansionSession
} from "./inline-expansion-helpers";

export type { ExpansionModalState, InlineExpansionSessionSnapshot };

export function useInlineExpansion(options: {
  viewRef: React.MutableRefObject<EditorView | null>;
  relPath: string;
  chapterName: string;
  activeBook: BookContextInfo | null;
  notify: (msg: string) => void;
  onContentCommitted: (nextContent: string) => void;
}) {
  const { viewRef, relPath, chapterName, activeBook, notify, onContentCommitted } = options;

  const expansionSyntax = useEditorPrefsStore((s) => s.expansionSyntax);
  const expansionPrefix = useEditorPrefsStore((s) => s.expansionPrefix);
  const expansionQuickMode = useEditorPrefsStore((s) => s.expansionQuickMode);
  const expansionDefaultLength = useEditorPrefsStore((s) => s.expansionDefaultLength);
  const autoIncludeMaterials = useEditorPrefsStore((s) => s.autoIncludeMaterials);
  const setLastLostDraft = useEditorPrefsStore((s) => s.setLastLostDraft);

  const sessionRef = useRef<InternalExpansionSession | null>(null);
  const [snapshot, setSnapshot] = useState<InlineExpansionSessionSnapshot | null>(null);
  const [modalState, setModalState] = useState<ExpansionModalState>({
    open: false,
    target: null,
    chapterText: ""
  });

  const syncSnapshot = useCallback(() => {
    setSnapshot(buildExpansionSessionSnapshot(sessionRef.current));
  }, []);

  const dispatchPreview = useCallback(
    (
      next: Parameters<typeof dispatchInlinePreviewEffect>[1],
      opts?: { scrollIntoView?: boolean; programmaticClear?: boolean }
    ) => dispatchInlinePreviewEffect(viewRef.current, next, opts),
    [viewRef]
  );

  const getCurrentTarget = useCallback(
    (s: InternalExpansionSession) => resolveCurrentExpansionTarget(viewRef.current, s),
    [viewRef]
  );

  const applySessionStatusPreview = useCallback(
    (s: InternalExpansionSession, status: "ready" | "editing", scrollIntoView = false) => {
      const cur = getCurrentTarget(s);
      s.status = status;
      dispatchPreview(
        {
          from: cur.from,
          to: cur.to,
          originalSlice: cur.originalSlice,
          status,
          draftText: s.draftText
        },
        scrollIntoView ? { scrollIntoView: true } : undefined
      );
      syncSnapshot();
    },
    [dispatchPreview, getCurrentTarget, syncSnapshot]
  );

  const cleanupSession = useCallback(
    (opts: { clearDecoration: boolean; restoreSelection: boolean }) => {
      const s = sessionRef.current;
      if (!s) return;
      sessionRef.current = null;
      clearSessionEscTimer(s);
      cancelSessionRequest(s);
      const view = viewRef.current;
      const field = view?.state.field(inlinePreviewField, false);
      const from = field?.from ?? s.target.from;
      const to = field?.to ?? s.target.to;
      if (opts.clearDecoration) dispatchPreview(null, { programmaticClear: true });
      if (opts.restoreSelection && view && to <= view.state.doc.length) {
        selectExpansionRangeInView(view, from, to);
        view.focus();
      }
      syncSnapshot();
    },
    [dispatchPreview, syncSnapshot, viewRef]
  );

  const saveLostDraft = useCallback(
    (s: InternalExpansionSession): boolean => {
      if ((s.status === "ready" || s.status === "editing") && s.draftText.trim()) {
        setLastLostDraft(s.draftText);
        return true;
      }
      return false;
    },
    [setLastLostDraft]
  );

  const runGeneration = useCallback(
    async (session: InternalExpansionSession) => {
      await runExpansionSessionGeneration({
        session,
        getCurrentSession: () => sessionRef.current,
        getView: () => viewRef.current,
        activeBook,
        chapterName,
        relPath,
        syncSnapshot,
        cleanupSession
      });
    },
    [activeBook, chapterName, cleanupSession, relPath, syncSnapshot, viewRef]
  );

  const startSession = useCallback(
    (params: {
      target: EditorExpansionTarget;
      useMaterials: boolean;
      materials: ResolvedMaterial[];
      kbCards?: ExpansionKbCardRef[];
      promptOverride?: string;
      extraInstruction?: string;
      targetLength: ExpansionTargetLength;
      preserveDraft?: boolean;
    }) => {
      const view = viewRef.current;
      if (!view) return;
      if (
        params.target.to > view.state.doc.length ||
        view.state.sliceDoc(params.target.from, params.target.to) !== params.target.originalSlice
      ) {
        notify("正文或括号选区已发生变化，请重新触发扩写。");
        return;
      }
      const prev = params.preserveDraft ? sessionRef.current : null;
      cleanupSession({ clearDecoration: true, restoreSelection: false });
      const session = createInternalExpansionSession(params, prev);
      sessionRef.current = session;
      syncSnapshot();
      void runGeneration(session);
    },
    [cleanupSession, notify, runGeneration, syncSnapshot, viewRef]
  );

  const commit = useCallback(() => {
    const s = sessionRef.current;
    const view = viewRef.current;
    if (!s || !view) return;
    clearSessionEscTimer(s);
    const finalText = s.draftText.trim();
    if (!finalText) {
      s.errorMessage = "扩写正文不能为空，请微调或重新生成。";
      return syncSnapshot();
    }
    const cur = getCurrentTarget(s);
    const res = applyAtomicExpansion(view, {
      from: cur.from,
      to: cur.to,
      originalSlice: cur.originalSlice,
      insertText: finalText
    });
    if (!res.ok) {
      s.errorMessage = res.error ?? "替换失败，请检查正文是否已变化。";
      return syncSnapshot();
    }
    onContentCommitted(view.state.doc.toString());
    cleanupSession({ clearDecoration: false, restoreSelection: false });
    view.focus();
    notify("已采纳扩写（Ctrl+Z 可单步撤回）");
  }, [cleanupSession, getCurrentTarget, notify, onContentCommitted, syncSnapshot, viewRef]);

  const discard = useCallback(() => {
    if (sessionRef.current) saveLostDraft(sessionRef.current);
    cleanupSession({ clearDecoration: true, restoreSelection: true });
  }, [cleanupSession, saveLostDraft]);

  const stopGenerating = useCallback(() => {
    const s = sessionRef.current;
    if (!s) return;
    cancelSessionRequest(s);
    if (s.previousDraftText !== null) {
      s.draftText = s.previousDraftText;
      s.errorMessage = null;
      applySessionStatusPreview(s, "ready");
    } else {
      cleanupSession({ clearDecoration: true, restoreSelection: true });
    }
  }, [applySessionStatusPreview, cleanupSession]);

  const exitEditing = useCallback(() => {
    const s = sessionRef.current;
    if (!s || s.status !== "editing") return;
    clearSessionEscTimer(s);
    applySessionStatusPreview(s, "ready");
  }, [applySessionStatusPreview]);

  const toggleEditing = useCallback(() => {
    const s = sessionRef.current;
    if (!s) return;
    if (s.status === "editing") return exitEditing();
    clearSessionEscTimer(s);
    applySessionStatusPreview(s, "editing");
  }, [applySessionStatusPreview, exitEditing]);

  const regenerate = useCallback(() => {
    const s = sessionRef.current;
    if (!s) return;
    clearSessionEscTimer(s);
    cancelSessionRequest(s);
    if (s.status === "ready" || s.status === "editing") s.previousDraftText = s.draftText;
    void runGeneration(s);
  }, [runGeneration]);

  const switchVersion = useCallback(
    (delta: -1 | 1) => {
      const s = sessionRef.current;
      if (!s || s.versions.length <= 1) return;
      const nextIdx = s.versionIdx + delta;
      if (nextIdx < 0 || nextIdx >= s.versions.length) return;
      clearSessionEscTimer(s);
      s.versionIdx = nextIdx;
      s.draftText = s.versions[nextIdx];
      s.previousDraftText = s.draftText;
      applySessionStatusPreview(s, "ready", true);
    },
    [applySessionStatusPreview]
  );

  const scrollToPreview = useCallback(() => {
    const s = sessionRef.current;
    const view = viewRef.current;
    if (s && view) {
      view.dispatch({ effects: EditorView.scrollIntoView(getCurrentTarget(s).from, { y: "center" }) });
    }
  }, [getCurrentTarget, viewRef]);

  const reopenSettingsModal = useCallback(() => {
    const s = sessionRef.current;
    const view = viewRef.current;
    if (!s || !view) return;
    clearSessionEscTimer(s);
    setModalState({
      open: true,
      target: getCurrentTarget(s),
      chapterText: view.state.doc.toString(),
      initialUseMaterials: s.useMaterials,
      initialMaterials: s.materials,
      initialKbCards: s.kbCards,
      initialPromptOverride: s.promptOverride,
      initialExtraInstruction: s.extraInstruction,
      initialTargetLength: s.targetLength,
      preserveDraft: true
    });
  }, [getCurrentTarget, viewRef]);

  const startOrPromptTarget = useCallback(
    async (view: EditorView, target: EditorExpansionTarget, forceModal: boolean) => {
      if (forceModal || !expansionQuickMode) {
        setModalState({ open: true, target, chapterText: view.state.doc.toString(), preserveDraft: false });
        return;
      }
      const materials = await resolveMaterialsForQuickExpansion(
        activeBook,
        autoIncludeMaterials,
        target,
        view.state.doc.toString()
      );
      startSession({
        target,
        useMaterials: Boolean(autoIncludeMaterials && activeBook),
        materials,
        targetLength: expansionDefaultLength,
        preserveDraft: false
      });
    },
    [activeBook, autoIncludeMaterials, expansionDefaultLength, expansionQuickMode, startSession]
  );

  const triggerAtCursor = useCallback(
    async (forceModal: boolean) => {
      const view = viewRef.current;
      if (!view) return;
      const target = findExpansionTargetInView(view, { syntax: expansionSyntax, prefix: expansionPrefix });
      if (!target) {
        notify(formatExpansionCursorHint(expansionSyntax, expansionPrefix));
        return;
      }
      await startOrPromptTarget(view, target, forceModal);
    },
    [expansionPrefix, expansionSyntax, notify, startOrPromptTarget, viewRef]
  );

  const triggerForRange = useCallback(
    async (from: number, to: number, forceModal = false) => {
      const view = viewRef.current;
      if (!view) return;
      const target = findExplicitBracketTargetInView(view, from, to, {
        syntax: expansionSyntax,
        prefix: expansionPrefix
      });
      if (!target) {
        notify("请选中完整括号指令后再触发 AI 扩写");
        return;
      }
      await startOrPromptTarget(view, target, forceModal);
    },
    [expansionPrefix, expansionSyntax, notify, startOrPromptTarget, viewRef]
  );

  const handleModalSubmit = useCallback(
    (payload: ExpansionModalSubmitPayload) => {
      if (!modalState.target) return;
      startSession({
        target: modalState.target,
        useMaterials: payload.useMaterials,
        materials: payload.materials,
        kbCards: payload.kbCards,
        promptOverride: payload.promptOverride,
        extraInstruction: payload.extraInstruction,
        targetLength: payload.targetLength,
        preserveDraft: modalState.preserveDraft
      });
    },
    [modalState.preserveDraft, modalState.target, startSession]
  );

  const attachViewCallbacks = useCallback(
    (view: EditorView | null) => {
      if (!view) return;
      registerInlinePreviewCallbacks(view, {
        getDraftText: () => sessionRef.current?.draftText ?? "",
        onDraftChange: (nextText) => {
          const s = sessionRef.current;
          if (!s) return;
          s.draftText = nextText;
          if (s.versionIdx >= 0 && s.versionIdx < s.versions.length) s.versions[s.versionIdx] = nextText;
          syncSnapshot();
        },
        onCommit: commit,
        onExitEdit: exitEditing,
        onExternalClear: () => {
          const s = sessionRef.current;
          if (!s) return;
          const hadDraft = saveLostDraft(s);
          cleanupSession({ clearDecoration: false, restoreSelection: false });
          if (hadDraft) {
            notify("扩写预览已取消（正文被修改）。可在命令面板「复制上次未采纳的扩写」找回。");
          }
        }
      });
    },
    [cleanupSession, commit, exitEditing, notify, saveLostDraft, syncSnapshot]
  );

  const handleReadyEsc = useCallback(() => {
    const s = sessionRef.current;
    if (!s) return;
    const now = Date.now();
    if (s.escArmedAt !== null && now - s.escArmedAt < 1500) return discard();
    clearSessionEscTimer(s);
    s.escArmedAt = now;
    s.escTimer = setTimeout(() => {
      if (sessionRef.current === s) {
        s.escArmedAt = null;
        s.escTimer = null;
        syncSnapshot();
      }
    }, 1500);
    syncSnapshot();
  }, [discard, syncSnapshot]);

  useExpansionSessionHotkeys({
    modalOpen: modalState.open,
    getStatus: () => sessionRef.current?.status ?? null,
    onCommit: commit,
    onExitEditing: exitEditing,
    onStopGenerating: stopGenerating,
    onDiscard: discard,
    onReadyEsc: handleReadyEsc
  });

  useExpansionChunkSubscription({ sessionRef, viewRef, syncSnapshot });

  useEffect(
    () => () => cleanupSession({ clearDecoration: true, restoreSelection: false }),
    [cleanupSession]
  );

  return {
    snapshot,
    modalState,
    closeModal: () => setModalState((prev) => ({ ...prev, open: false })),
    handleModalSubmit,
    triggerAtCursor,
    triggerForRange,
    attachViewCallbacks,
    stopGenerating,
    scrollToPreview,
    switchVersion,
    toggleEditing,
    reopenSettingsModal,
    regenerate,
    discard,
    commit
  };
}

import { useCallback, useEffect, useRef, useState } from "react";
import { EditorView } from "@codemirror/view";
import type {
  BookContextInfo,
  ExpansionTargetLength,
  ResolvedMaterial
} from "../../shared/types";
import { useEditorPrefsStore } from "../stores/editor-prefs-store";
import {
  invokeExpansionGeneration,
  makeExpansionRequestId,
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
  extractPromptPreview,
  inlinePreviewField,
  programmaticPreviewAnnotation,
  registerInlinePreviewCallbacks,
  setInlinePreviewEffect
} from "./extensions/inline-preview-field";
import type { ExpansionKbCardRef, ExpansionModalSubmitPayload } from "./ExpansionModal";
import type { ReviewBarStatus } from "./InlineReviewBar";

export interface InlineExpansionSessionSnapshot {
  status: ReviewBarStatus;
  promptPreview: string;
  draftText: string;
  versions: string[];
  versionIdx: number;
  escArmed: boolean;
  errorMessage: string | null;
  errorCode?: string;
}

export interface ExpansionModalState {
  open: boolean;
  target: EditorExpansionTarget | null;
  chapterText: string;
  initialUseMaterials?: boolean;
  initialMaterials?: ResolvedMaterial[];
  initialKbCards?: ExpansionKbCardRef[];
  initialPromptOverride?: string;
  initialExtraInstruction?: string;
  initialTargetLength?: ExpansionTargetLength;
  preserveDraft?: boolean;
}

interface InternalSession {
  target: EditorExpansionTarget;
  useMaterials: boolean;
  materials: ResolvedMaterial[];
  kbCards?: ExpansionKbCardRef[];
  promptOverride?: string;
  extraInstruction?: string;
  targetLength: ExpansionTargetLength;
  status: ReviewBarStatus;
  draftText: string;
  previousDraftText: string | null;
  versions: string[];
  versionIdx: number;
  escArmedAt: number | null;
  escTimer: ReturnType<typeof setTimeout> | null;
  requestId: string | null;
  errorMessage: string | null;
  errorCode?: string;
}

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

  const sessionRef = useRef<InternalSession | null>(null);
  const [snapshot, setSnapshot] = useState<InlineExpansionSessionSnapshot | null>(null);
  const [modalState, setModalState] = useState<ExpansionModalState>({ open: false, target: null, chapterText: "" });

  const syncSnapshot = useCallback(() => {
    const s = sessionRef.current;
    if (!s) return setSnapshot(null);
    setSnapshot({
      status: s.status,
      promptPreview: extractPromptPreview(s.target.originalSlice, s.promptOverride),
      draftText: s.draftText,
      versions: [...s.versions],
      versionIdx: s.versionIdx,
      escArmed: s.escArmedAt !== null,
      errorMessage: s.errorMessage,
      errorCode: s.errorCode
    });
  }, []);

  const clearEscTimer = useCallback((s: InternalSession) => {
    s.escArmedAt = null;
    if (s.escTimer) {
      clearTimeout(s.escTimer);
      s.escTimer = null;
    }
  }, []);

  const dispatchPreview = useCallback(
    (next: Parameters<typeof setInlinePreviewEffect.of>[0], opts?: { scrollIntoView?: boolean; programmaticClear?: boolean }) => {
      const view = viewRef.current;
      if (!view) return;
      try {
        const effects = [
          setInlinePreviewEffect.of(next),
          ...(opts?.scrollIntoView && next ? [EditorView.scrollIntoView(next.from, { y: "center" })] : [])
        ];
        view.dispatch({ effects, annotations: opts?.programmaticClear ? programmaticPreviewAnnotation.of(true) : undefined });
      } catch {
        // view already destroyed
      }
    },
    [viewRef]
  );

  const cleanupSession = useCallback(
    (opts: { clearDecoration: boolean; restoreSelection: boolean }) => {
      const s = sessionRef.current;
      if (!s) return;
      sessionRef.current = null;
      clearEscTimer(s);
      if (s.requestId && window.novelApi) {
        const rid = s.requestId;
        s.requestId = null;
        void window.novelApi.expansion.cancel(rid).catch(() => {});
      }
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
    [clearEscTimer, dispatchPreview, syncSnapshot, viewRef]
  );

  const saveLostDraft = useCallback(
    (s: InternalSession): boolean => {
      if ((s.status === "ready" || s.status === "editing") && s.draftText.trim()) {
        setLastLostDraft(s.draftText);
        return true;
      }
      return false;
    },
    [setLastLostDraft]
  );

  const getCurrentTarget = useCallback(
    (s: InternalSession): EditorExpansionTarget => {
      const field = viewRef.current?.state.field(inlinePreviewField, false);
      return field ? { ...s.target, from: field.from, to: field.to, originalSlice: field.originalSlice } : s.target;
    },
    [viewRef]
  );

  const runGeneration = useCallback(
    async (s: InternalSession) => {
      const view = viewRef.current;
      if (!view) return;
      s.target = getCurrentTarget(s);
      clearEscTimer(s);

      const requestId = makeExpansionRequestId();
      s.requestId = requestId;
      s.status = "generating";
      s.errorMessage = null;
      s.errorCode = undefined;

      dispatchPreview(
        {
          from: s.target.from,
          to: s.target.to,
          originalSlice: s.target.originalSlice,
          status: "generating",
          draftText: "",
          promptPreview: extractPromptPreview(s.target.originalSlice, s.promptOverride)
        },
        { scrollIntoView: true }
      );
      syncSnapshot();

      const res = await invokeExpansionGeneration({
        requestId,
        activeBook,
        chapterTitle: chapterName,
        chapterRelPath: relPath,
        chapterText: view.state.doc.toString(),
        target: s.target,
        useMaterials: s.useMaterials,
        materials: s.materials,
        kbCardDocIds: s.kbCards?.map((c) => c.docId),
        promptOverride: s.promptOverride,
        extraInstruction: s.extraInstruction,
        targetLength: s.targetLength
      });

      if (sessionRef.current !== s || s.requestId !== requestId) return;
      s.requestId = null;

      if (!res.ok) {
        if (res.code === "CANCELLED") return;
        s.errorCode = res.code;
        s.errorMessage = res.error;
        if (s.previousDraftText !== null) {
          const cur = getCurrentTarget(s);
          s.draftText = s.previousDraftText;
          s.status = "ready";
          dispatchPreview({ from: cur.from, to: cur.to, originalSlice: cur.originalSlice, status: "ready", draftText: s.draftText });
        } else {
          s.status = "error";
          dispatchPreview(null, { programmaticClear: true });
        }
        syncSnapshot();
        return;
      }

      const activeField = viewRef.current?.state.field(inlinePreviewField, false);
      if (!activeField) return cleanupSession({ clearDecoration: false, restoreSelection: false });

      s.target = { ...s.target, from: activeField.from, to: activeField.to, originalSlice: activeField.originalSlice };
      s.versions.push(res.text);
      s.versionIdx = s.versions.length - 1;
      s.draftText = res.text;
      s.previousDraftText = res.text;
      s.status = "ready";
      s.errorMessage = null;
      s.errorCode = undefined;

      dispatchPreview(
        { from: activeField.from, to: activeField.to, originalSlice: activeField.originalSlice, status: "ready", draftText: s.draftText },
        { scrollIntoView: true }
      );
      syncSnapshot();
    },
    [activeBook, chapterName, cleanupSession, clearEscTimer, dispatchPreview, getCurrentTarget, relPath, syncSnapshot, viewRef]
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
      if (params.target.to > view.state.doc.length || view.state.sliceDoc(params.target.from, params.target.to) !== params.target.originalSlice) {
        notify("正文或括号选区已发生变化，请重新触发扩写。");
        return;
      }

      const prev = params.preserveDraft ? sessionRef.current : null;
      const previousDraftText = prev ? (prev.status === "ready" || prev.status === "editing" ? prev.draftText : prev.previousDraftText) : null;
      const preservedVersions = prev ? [...prev.versions] : [];
      const preservedIdx = prev ? prev.versionIdx : -1;

      cleanupSession({ clearDecoration: true, restoreSelection: false });
      const session: InternalSession = {
        target: { ...params.target },
        useMaterials: params.useMaterials,
        materials: params.materials.map((m) => ({ ...m })),
        kbCards: params.kbCards ? params.kbCards.map((c) => ({ ...c })) : undefined,
        promptOverride: params.promptOverride,
        extraInstruction: params.extraInstruction,
        targetLength: params.targetLength,
        status: "generating",
        draftText: previousDraftText ?? "",
        previousDraftText,
        versions: preservedVersions,
        versionIdx: preservedIdx,
        escArmedAt: null,
        escTimer: null,
        requestId: null,
        errorMessage: null
      };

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
    clearEscTimer(s);
    const finalText = s.draftText.trim();
    if (!finalText) {
      s.errorMessage = "扩写正文不能为空，请微调或重新生成。";
      return syncSnapshot();
    }
    const cur = getCurrentTarget(s);
    const res = applyAtomicExpansion(view, { from: cur.from, to: cur.to, originalSlice: cur.originalSlice, insertText: finalText });
    if (!res.ok) {
      s.errorMessage = res.error ?? "替换失败，请检查正文是否已变化。";
      return syncSnapshot();
    }
    onContentCommitted(view.state.doc.toString());
    cleanupSession({ clearDecoration: false, restoreSelection: false });
    view.focus();
    notify("已采纳扩写（Ctrl+Z 可单步撤回）");
  }, [cleanupSession, clearEscTimer, getCurrentTarget, notify, onContentCommitted, syncSnapshot, viewRef]);

  const discard = useCallback(() => {
    if (sessionRef.current) saveLostDraft(sessionRef.current);
    cleanupSession({ clearDecoration: true, restoreSelection: true });
  }, [cleanupSession, saveLostDraft]);

  const stopGenerating = useCallback(() => {
    const s = sessionRef.current;
    if (!s) return;
    const rid = s.requestId;
    s.requestId = null;
    if (rid && window.novelApi) void window.novelApi.expansion.cancel(rid).catch(() => {});
    if (s.previousDraftText !== null) {
      const cur = getCurrentTarget(s);
      s.draftText = s.previousDraftText;
      s.status = "ready";
      s.errorMessage = null;
      dispatchPreview({ from: cur.from, to: cur.to, originalSlice: cur.originalSlice, status: "ready", draftText: s.draftText });
      syncSnapshot();
    } else {
      cleanupSession({ clearDecoration: true, restoreSelection: true });
    }
  }, [cleanupSession, dispatchPreview, getCurrentTarget, syncSnapshot]);

  const exitEditing = useCallback(() => {
    const s = sessionRef.current;
    if (!s || s.status !== "editing") return;
    clearEscTimer(s);
    const cur = getCurrentTarget(s);
    s.status = "ready";
    dispatchPreview({ from: cur.from, to: cur.to, originalSlice: cur.originalSlice, status: "ready", draftText: s.draftText });
    syncSnapshot();
  }, [clearEscTimer, dispatchPreview, getCurrentTarget, syncSnapshot]);

  const toggleEditing = useCallback(() => {
    const s = sessionRef.current;
    if (!s) return;
    if (s.status === "editing") return exitEditing();
    clearEscTimer(s);
    const cur = getCurrentTarget(s);
    s.status = "editing";
    dispatchPreview({ from: cur.from, to: cur.to, originalSlice: cur.originalSlice, status: "editing", draftText: s.draftText });
    syncSnapshot();
  }, [clearEscTimer, dispatchPreview, exitEditing, getCurrentTarget, syncSnapshot]);

  const regenerate = useCallback(() => {
    const s = sessionRef.current;
    if (!s) return;
    clearEscTimer(s);
    if (s.requestId && window.novelApi) {
      void window.novelApi.expansion.cancel(s.requestId).catch(() => {});
      s.requestId = null;
    }
    if (s.status === "ready" || s.status === "editing") s.previousDraftText = s.draftText;
    void runGeneration(s);
  }, [clearEscTimer, runGeneration]);

  const switchVersion = useCallback(
    (delta: -1 | 1) => {
      const s = sessionRef.current;
      if (!s || s.versions.length <= 1) return;
      const nextIdx = s.versionIdx + delta;
      if (nextIdx < 0 || nextIdx >= s.versions.length) return;
      clearEscTimer(s);
      s.versionIdx = nextIdx;
      s.draftText = s.versions[nextIdx];
      s.previousDraftText = s.draftText;
      s.status = "ready";
      const cur = getCurrentTarget(s);
      dispatchPreview({ from: cur.from, to: cur.to, originalSlice: cur.originalSlice, status: "ready", draftText: s.draftText }, { scrollIntoView: true });
      syncSnapshot();
    },
    [clearEscTimer, dispatchPreview, getCurrentTarget, syncSnapshot]
  );

  const scrollToPreview = useCallback(() => {
    const s = sessionRef.current;
    const view = viewRef.current;
    if (s && view) view.dispatch({ effects: EditorView.scrollIntoView(getCurrentTarget(s).from, { y: "center" }) });
  }, [getCurrentTarget, viewRef]);

  const reopenSettingsModal = useCallback(() => {
    const s = sessionRef.current;
    const view = viewRef.current;
    if (!s || !view) return;
    clearEscTimer(s);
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
  }, [clearEscTimer, getCurrentTarget, viewRef]);

  const triggerAtCursor = useCallback(
    async (forceModal: boolean) => {
      const view = viewRef.current;
      if (!view) return;
      const target = findExpansionTargetInView(view, { syntax: expansionSyntax, prefix: expansionPrefix });
      if (!target) {
        notify(
          expansionSyntax === "prefixed"
            ? `请将光标置于 (${expansionPrefix}: 提示) 括号内再触发扩写`
            : expansionSyntax === "double"
              ? "请将光标置于 ((提示)) 双括号内再触发扩写"
              : "请将光标置于 (提示) 括号内或选中整对括号"
        );
        return;
      }
      if (forceModal || !expansionQuickMode) {
        return setModalState({ open: true, target, chapterText: view.state.doc.toString(), preserveDraft: false });
      }
      const materials = await resolveMaterialsForQuickExpansion(activeBook, autoIncludeMaterials, target, view.state.doc.toString());
      startSession({ target, useMaterials: Boolean(autoIncludeMaterials && activeBook), materials, targetLength: expansionDefaultLength, preserveDraft: false });
    },
    [activeBook, autoIncludeMaterials, expansionDefaultLength, expansionPrefix, expansionQuickMode, expansionSyntax, notify, startSession, viewRef]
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
      if (forceModal || !expansionQuickMode) {
        return setModalState({
          open: true,
          target,
          chapterText: view.state.doc.toString(),
          preserveDraft: false
        });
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
    [activeBook, autoIncludeMaterials, expansionDefaultLength, expansionPrefix, expansionQuickMode, expansionSyntax, notify, startSession, viewRef]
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
          if (hadDraft) notify("扩写预览已取消（正文被修改）。可在命令面板「复制上次未采纳的扩写」找回。");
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
    clearEscTimer(s);
    s.escArmedAt = now;
    s.escTimer = setTimeout(() => {
      if (sessionRef.current === s) {
        s.escArmedAt = null;
        s.escTimer = null;
        syncSnapshot();
      }
    }, 1500);
    syncSnapshot();
  }, [clearEscTimer, discard, syncSnapshot]);

  useExpansionSessionHotkeys({
    modalOpen: modalState.open,
    getStatus: () => sessionRef.current?.status ?? null,
    onCommit: commit,
    onExitEditing: exitEditing,
    onStopGenerating: stopGenerating,
    onDiscard: discard,
    onReadyEsc: handleReadyEsc
  });

  useEffect(() => {
    const api = typeof window !== "undefined" ? window.novelApi : undefined;
    if (!api?.onExpansionChunk) return;
    return api.onExpansionChunk((ev) => {
      const s = sessionRef.current;
      if (!s || s.status !== "generating" || s.requestId !== ev.requestId) return;
      s.draftText = ev.accumulated;
      const cur = getCurrentTarget(s);
      dispatchPreview({
        from: cur.from,
        to: cur.to,
        originalSlice: cur.originalSlice,
        status: "generating",
        draftText: ev.accumulated,
        promptPreview: extractPromptPreview(cur.originalSlice, s.promptOverride)
      });
      syncSnapshot();
    });
  }, [dispatchPreview, getCurrentTarget, syncSnapshot]);

  useEffect(() => () => cleanupSession({ clearDecoration: true, restoreSelection: false }), [cleanupSession]);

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

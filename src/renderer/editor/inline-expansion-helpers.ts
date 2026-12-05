import { useEffect, type MutableRefObject } from "react";
import { EditorView } from "@codemirror/view";
import type {
  BookContextInfo,
  ExpansionTargetLength,
  ExpansionTriggerSyntax,
  ResolvedMaterial
} from "../../shared/types";
import { useEditorPrefsStore } from "../stores/editor-prefs-store";
import { invokeExpansionGeneration, makeExpansionRequestId } from "./expansion-runner";
import type { EditorExpansionTarget } from "./extensions/expansion-targets";
import {
  extractPromptPreview,
  inlinePreviewField,
  programmaticPreviewAnnotation,
  setInlinePreviewEffect
} from "./extensions/inline-preview-field";
import type { ExpansionKbCardRef } from "./ExpansionModal";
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

export interface InternalExpansionSession {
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

export function buildExpansionSessionSnapshot(
  s: InternalExpansionSession | null
): InlineExpansionSessionSnapshot | null {
  if (!s) return null;
  return {
    status: s.status,
    promptPreview: extractPromptPreview(s.target.originalSlice, s.promptOverride),
    draftText: s.draftText,
    versions: [...s.versions],
    versionIdx: s.versionIdx,
    escArmed: s.escArmedAt !== null,
    errorMessage: s.errorMessage,
    errorCode: s.errorCode
  };
}

export function clearSessionEscTimer(s: InternalExpansionSession): void {
  s.escArmedAt = null;
  if (s.escTimer) {
    clearTimeout(s.escTimer);
    s.escTimer = null;
  }
}

export function cancelSessionRequest(s: InternalExpansionSession): void {
  if (s.requestId && window.novelApi) {
    const rid = s.requestId;
    s.requestId = null;
    void window.novelApi.expansion.cancel(rid).catch(() => {});
  }
}

export function resolveCurrentExpansionTarget(
  view: EditorView | null,
  s: InternalExpansionSession
): EditorExpansionTarget {
  const field = view?.state.field(inlinePreviewField, false);
  return field
    ? { ...s.target, from: field.from, to: field.to, originalSlice: field.originalSlice }
    : s.target;
}

export function dispatchInlinePreviewEffect(
  view: EditorView | null,
  next: Parameters<typeof setInlinePreviewEffect.of>[0],
  opts?: { scrollIntoView?: boolean; programmaticClear?: boolean }
): void {
  if (!view) return;
  try {
    const effects = [
      setInlinePreviewEffect.of(next),
      ...(opts?.scrollIntoView && next ? [EditorView.scrollIntoView(next.from, { y: "center" })] : [])
    ];
    view.dispatch({
      effects,
      annotations: opts?.programmaticClear ? programmaticPreviewAnnotation.of(true) : undefined
    });
  } catch {
    // view already destroyed
  }
}

export function formatExpansionCursorHint(
  syntax: ExpansionTriggerSyntax,
  prefix: string
): string {
  if (syntax === "prefixed") return `请将光标置于 (${prefix}: 提示) 括号内再触发扩写`;
  if (syntax === "double") return "请将光标置于 ((提示)) 双括号内再触发扩写";
  return "请将光标置于 (提示) 括号内或选中整对括号";
}

export function createInternalExpansionSession(
  params: {
    target: EditorExpansionTarget;
    useMaterials: boolean;
    materials: ResolvedMaterial[];
    kbCards?: ExpansionKbCardRef[];
    promptOverride?: string;
    extraInstruction?: string;
    targetLength: ExpansionTargetLength;
  },
  prev: InternalExpansionSession | null
): InternalExpansionSession {
  const previousDraftText = prev
    ? prev.status === "ready" || prev.status === "editing"
      ? prev.draftText
      : prev.previousDraftText
    : null;
  return {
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
    versions: prev ? [...prev.versions] : [],
    versionIdx: prev ? prev.versionIdx : -1,
    escArmedAt: null,
    escTimer: null,
    requestId: null,
    errorMessage: null
  };
}

export async function runExpansionSessionGeneration(options: {
  session: InternalExpansionSession;
  getCurrentSession: () => InternalExpansionSession | null;
  getView: () => EditorView | null;
  activeBook: BookContextInfo | null;
  chapterName: string;
  relPath: string;
  syncSnapshot: () => void;
  cleanupSession: (opts: { clearDecoration: boolean; restoreSelection: boolean }) => void;
}): Promise<void> {
  const s = options.session;
  const view = options.getView();
  if (!view) return;
  s.target = resolveCurrentExpansionTarget(view, s);
  clearSessionEscTimer(s);

  const requestId = makeExpansionRequestId();
  s.requestId = requestId;
  s.status = "generating";
  s.errorMessage = null;
  s.errorCode = undefined;

  dispatchInlinePreviewEffect(
    view,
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
  options.syncSnapshot();

  const res = await invokeExpansionGeneration({
    requestId,
    activeBook: options.activeBook,
    chapterTitle: options.chapterName,
    chapterRelPath: options.relPath,
    chapterText: view.state.doc.toString(),
    target: s.target,
    useMaterials: s.useMaterials,
    materials: s.materials,
    kbCardDocIds: s.kbCards?.map((c) => c.docId),
    promptOverride: s.promptOverride,
    extraInstruction: s.extraInstruction,
    stylePrompt: useEditorPrefsStore.getState().expansionStylePrompt.trim().slice(0, 300),
    targetLength: s.targetLength
  });

  if (options.getCurrentSession() !== s || s.requestId !== requestId) return;
  s.requestId = null;

  const latestView = options.getView();
  if (!res.ok) {
    if (res.code === "CANCELLED") return;
    s.errorCode = res.code;
    s.errorMessage = res.error;
    if (s.previousDraftText !== null) {
      const cur = resolveCurrentExpansionTarget(latestView, s);
      s.draftText = s.previousDraftText;
      s.status = "ready";
      dispatchInlinePreviewEffect(latestView, {
        from: cur.from,
        to: cur.to,
        originalSlice: cur.originalSlice,
        status: "ready",
        draftText: s.draftText
      });
    } else {
      s.status = "error";
      dispatchInlinePreviewEffect(latestView, null, { programmaticClear: true });
    }
    options.syncSnapshot();
    return;
  }

  const activeField = latestView?.state.field(inlinePreviewField, false);
  if (!activeField) {
    options.cleanupSession({ clearDecoration: false, restoreSelection: false });
    return;
  }

  s.target = {
    ...s.target,
    from: activeField.from,
    to: activeField.to,
    originalSlice: activeField.originalSlice
  };
  s.versions.push(res.text);
  s.versionIdx = s.versions.length - 1;
  s.draftText = res.text;
  s.previousDraftText = res.text;
  s.status = "ready";
  s.errorMessage = null;
  s.errorCode = undefined;

  dispatchInlinePreviewEffect(
    latestView,
    {
      from: activeField.from,
      to: activeField.to,
      originalSlice: activeField.originalSlice,
      status: "ready",
      draftText: s.draftText
    },
    { scrollIntoView: true }
  );
  options.syncSnapshot();
}

export function useExpansionChunkSubscription(options: {
  sessionRef: MutableRefObject<InternalExpansionSession | null>;
  viewRef: MutableRefObject<EditorView | null>;
  syncSnapshot: () => void;
}): void {
  const { sessionRef, viewRef, syncSnapshot } = options;
  useEffect(() => {
    const api = typeof window !== "undefined" ? window.novelApi : undefined;
    if (!api?.onExpansionChunk) return;
    return api.onExpansionChunk((ev) => {
      const s = sessionRef.current;
      if (!s || s.status !== "generating" || s.requestId !== ev.requestId) return;
      s.draftText = ev.accumulated;
      const view = viewRef.current;
      const cur = resolveCurrentExpansionTarget(view, s);
      dispatchInlinePreviewEffect(view, {
        from: cur.from,
        to: cur.to,
        originalSlice: cur.originalSlice,
        status: "generating",
        draftText: ev.accumulated,
        promptPreview: extractPromptPreview(cur.originalSlice, s.promptOverride)
      });
      syncSnapshot();
    });
  }, [sessionRef, syncSnapshot, viewRef]);
}

import { ArrowsLeftRight, X } from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { AGENTS_FILENAME, CREATION_LOG_FILENAME } from "../../shared/brand";
import type {
  AssistantActiveDocument,
  AssistantManuscriptPermissionScope,
  AssistantRuntimeState,
  BookContextInfo
} from "../../shared/types";
import { useAssistantDraftStore } from "../stores/assistant-draft-store";
import { useAssistantStore } from "../stores/assistant-store";
import { normalizeBookCacheKey, useEditorPrefsStore } from "../stores/editor-prefs-store";
import { useSettingsStore } from "../stores/settings-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import "../styles/bookshelf-kb-v07.css";
import {
  buildActiveDocumentPayload,
  flushPendingDocsBeforeAssistantSend,
  resolveCurrentTargetInfo,
  SLASH_COMMANDS,
  type SlashCommandDef
} from "./composer-helpers";
import { ComposerContextRow } from "./ComposerContextRow";
import { ComposerMentionPopup } from "./ComposerMentionPopup";
import { ComposerTargetControlsBar } from "./ComposerTargetControlsBar";
import { ManuscriptPermissionModal } from "./ManuscriptPermissionModal";

export interface AssistantComposerProps {
  runtime: AssistantRuntimeState | null;
  activeBook?: BookContextInfo | null;
  onSend: (params: {
    text: string;
    mentions: string[];
    attachments: Array<{ relPath: string; startLine: number; endLine: number; text: string }>;
    activeDocument?: AssistantActiveDocument;
    kbPriorityEnabled: boolean;
  }) => Promise<boolean>;
  onStop: () => Promise<void>;
}

export function AssistantComposer({
  runtime,
  activeBook: propActiveBook,
  onSend,
  onStop
}: AssistantComposerProps) {
  const attachments = useAssistantDraftStore((s) => s.attachments);
  const draftPrompt = useAssistantDraftStore((s) => s.draftPrompt);
  const removeAttachment = useAssistantDraftStore((s) => s.removeAttachment);
  const clearAttachments = useAssistantDraftStore((s) => s.clearAttachments);
  const setDraftPrompt = useAssistantDraftStore((s) => s.setDraftPrompt);
  const applyQuickAction = useAssistantDraftStore((s) => s.applyQuickAction);

  const selectionQuickActions = useEditorPrefsStore((s) => s.selectionQuickActions);
  const bookIndexById = useEditorPrefsStore((s) => s.bookIndexById);
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const activeRelPath = useWorkspaceStore((s) => s.activeRelPath);
  const hasUsableActiveDoc = useWorkspaceStore((s) => {
    const buf = s.activeRelPath ? s.openFiles[s.activeRelPath] : undefined;
    return Boolean(s.activeRelPath && buf && !buf.loading && !buf.error);
  });
  const activeDocDirty = useWorkspaceStore((s) =>
    Boolean(s.activeRelPath && s.openFiles[s.activeRelPath]?.dirty)
  );
  const appSettings = useSettingsStore((s) => s.appSettings);
  const apiConnections = useSettingsStore((s) => s.apiConnections);
  const clis = useSettingsStore((s) => s.clis);
  const setKbPriorityEnabled = useSettingsStore((s) => s.setKbPriorityEnabled);
  const kbPriorityEnabled = appSettings?.kbPriorityEnabled !== false;
  const activeKbCount = runtime?.activeKbCount ?? 0;

  const fallbackBook =
    snapshot?.books.find((b) => b.id === activeBookId) ?? snapshot?.books[0] ?? null;
  const activeBook = propActiveBook !== undefined ? propActiveBook : fallbackBook;

  const [includeActiveDoc, setIncludeActiveDoc] = useState(true);
  const [mentions, setMentions] = useState<string[]>([]);
  const [popupKind, setPopupKind] = useState<"slash" | "mention" | null>(null);
  const [popupQuery, setPopupQuery] = useState("");
  const [popupIdx, setPopupIdx] = useState(0);
  const [dismissedHandoffKey, setDismissedHandoffKey] = useState<string | null>(null);
  const [compactHandoffKey, setCompactHandoffKey] = useState<string | null>(null);
  const [kbPopoverOpen, setKbPopoverOpen] = useState(false);
  const [kbCountOverride, setKbCountOverride] = useState<number | null>(null);
  const [permissionModalOpen, setPermissionModalOpen] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const kbMountAnchorRef = useRef<HTMLButtonElement | null>(null);
  const submittingRef = useRef(false);

  useEffect(() => {
    setKbCountOverride(null);
  }, [runtime?.activeKbCount, activeBook?.bookRoot]);

  useEffect(() => {
    setKbPopoverOpen(false);
    setPermissionModalOpen(false);
  }, [activeBook?.bookRoot]);

  const displayKbCount = kbCountOverride ?? activeKbCount;

  const currentTargetInfo = useMemo(
    () => resolveCurrentTargetInfo(runtime, appSettings, apiConnections, clis),
    [apiConnections, appSettings, clis, runtime]
  );

  const hasPriorChat = useMemo(
    () =>
      (runtime?.activeThread.messages ?? []).some(
        (m) => m.kind === "chat" && (m.role === "user" || m.role === "assistant")
      ),
    [runtime?.activeThread.messages]
  );

  const threadLastSignature = runtime?.activeThread.lastTargetSignature;
  const handoffKey = `${runtime?.activeThreadId ?? ""}:${currentTargetInfo.signature}`;
  const isHandoffPending = Boolean(
    hasPriorChat &&
      threadLastSignature &&
      currentTargetInfo.hasModel &&
      threadLastSignature !== currentTargetInfo.signature
  );
  const showHandoffBanner = isHandoffPending && dismissedHandoffKey !== handoffKey;
  const isHandoffCompact = compactHandoffKey === handoffKey;

  useEffect(() => {
    if (!showHandoffBanner) return;
    setCompactHandoffKey((prev) => (prev === handoffKey ? null : prev));
    const timer = setTimeout(() => {
      setCompactHandoffKey(handoffKey);
    }, 3500);
    return () => clearTimeout(timer);
  }, [showHandoffBanner, handoffKey]);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const minH = 44; // ~2 rows
    const maxH = 160; // ~8 rows
    el.style.height = "auto";
    const nextH = Math.min(maxH, Math.max(minH, el.scrollHeight));
    el.style.height = `${nextH}px`;
    el.style.overflowY = el.scrollHeight > maxH ? "auto" : "hidden";
  }, [draftPrompt]);

  const bookFiles = useMemo(() => {
    const cacheKey = activeBook
      ? normalizeBookCacheKey(activeBook.id, activeBook.bookRoot)
      : normalizeBookCacheKey(activeBookId);
    const idx = cacheKey ? bookIndexById[cacheKey] : undefined;
    const base = [
      { relPath: AGENTS_FILENAME, title: "本书记忆" },
      { relPath: CREATION_LOG_FILENAME, title: "创作日志" }
    ];
    if (!idx) return base;
    const mapped = idx.notes
      .filter((n) => n.bookRelPath !== AGENTS_FILENAME && n.bookRelPath !== CREATION_LOG_FILENAME)
      .map((n) => ({ relPath: n.bookRelPath, title: n.title }));
    return [...base, ...mapped];
  }, [activeBook, activeBookId, bookIndexById]);

  const slashCandidates = useMemo(() => {
    if (popupKind !== "slash") return [];
    const q = popupQuery.toLowerCase();
    return SLASH_COMMANDS.filter(
      (item) => item.cmd.toLowerCase().includes(q) || item.desc.toLowerCase().includes(q)
    );
  }, [popupKind, popupQuery]);

  const mentionCandidates = useMemo(() => {
    if (popupKind !== "mention") return [];
    const q = popupQuery.toLowerCase();
    return bookFiles
      .filter((f) => f.relPath.toLowerCase().includes(q) || f.title.toLowerCase().includes(q))
      .slice(0, 12);
  }, [bookFiles, popupKind, popupQuery]);

  const activeListLen =
    popupKind === "slash"
      ? slashCandidates.length
      : popupKind === "mention"
        ? mentionCandidates.length
        : 0;

  useEffect(() => {
    setPopupIdx((i) => (activeListLen === 0 ? 0 : Math.min(i, activeListLen - 1)));
  }, [activeListLen]);

  const updateTriggerPopup = (value: string, caret: number) => {
    const beforeCaret = value.slice(0, caret);
    const trimmed = beforeCaret.trimStart();
    if (trimmed.startsWith("/") && !trimmed.includes(" ") && !trimmed.includes("\n")) {
      setPopupKind("slash");
      setPopupQuery(trimmed);
      setPopupIdx(0);
      return;
    }
    const mentionMatch = /(?:^|\s)@([^\s@]*)$/.exec(beforeCaret);
    if (mentionMatch) {
      setPopupKind("mention");
      setPopupQuery(mentionMatch[1] ?? "");
      setPopupIdx(0);
      return;
    }
    setPopupKind(null);
  };

  const applySlashCommand = (cmd: SlashCommandDef) => {
    setDraftPrompt(cmd.needsArg ? `${cmd.cmd} ` : cmd.cmd);
    setPopupKind(null);
    textareaRef.current?.focus();
  };

  const applyMention = (relPath: string) => {
    const el = textareaRef.current;
    const caret = el?.selectionStart ?? draftPrompt.length;
    const before = draftPrompt.slice(0, caret);
    const after = draftPrompt.slice(caret);
    const replacedBefore = before.replace(/@([^\s@]*)$/, `@${relPath} `);
    setDraftPrompt(`${replacedBefore}${after}`);
    setMentions((prev) => (prev.includes(relPath) ? prev : [...prev, relPath]));
    setPopupKind(null);
    requestAnimationFrame(() => el?.focus());
  };

  const handleSubmit = async () => {
    const text = draftPrompt.trim();
    if (!text || runtime?.busy || submittingRef.current) return;
    submittingRef.current = true;
    try {
      const usedMentions = mentions.filter((m) => text.includes(`@${m}`));
      const flushed = await flushPendingDocsBeforeAssistantSend({
        activeBookId: activeBook?.id ?? null,
        activeRelPath,
        includeActiveDoc,
        usedMentions,
        manuscriptWriteEnabled: Boolean(runtime?.manuscriptEditPermission?.enabled)
      });
      if (!flushed) return;

      const payloadAttachments = attachments.map((a) => ({
        relPath: a.relPath,
        startLine: a.startLine,
        endLine: a.endLine,
        text: a.text
      }));
      const activeDocument = includeActiveDoc
        ? buildActiveDocumentPayload(activeRelPath)
        : undefined;

      const ok = await onSend({
        text,
        mentions: usedMentions,
        attachments: payloadAttachments,
        kbPriorityEnabled,
        ...(activeDocument ? { activeDocument } : {})
      });
      if (ok) {
        setDraftPrompt("");
        setMentions([]);
        clearAttachments();
        setPopupKind(null);
        setDismissedHandoffKey(null);
      }
    } finally {
      submittingRef.current = false;
    }
  };

  const handleRevokeManuscriptPermission = async () => {
    if (runtime?.busy) return;
    const ok = await useAssistantStore.getState().setManuscriptPermission(false);
    if (ok) {
      useWorkspaceStore.getState().flashStatus("已收回创作助手的正文编辑权限");
    }
  };

  const handleConfirmManuscriptPermission = async (
    permissionScope: AssistantManuscriptPermissionScope
  ) => {
    const ok = await useAssistantStore.getState().setManuscriptPermission(true, permissionScope);
    if (ok) {
      setPermissionModalOpen(false);
      useWorkspaceStore
        .getState()
        .flashStatus(
          permissionScope === "book"
            ? "已为本书开启创作助手编辑正文权限"
            : "已为本次会话开启创作助手编辑正文权限"
        );
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (popupKind && activeListLen > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setPopupIdx((i) => (i + 1) % activeListLen);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setPopupIdx((i) => (i - 1 + activeListLen) % activeListLen);
        return;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing)) {
        e.preventDefault();
        if (popupKind === "slash" && slashCandidates[popupIdx]) {
          applySlashCommand(slashCandidates[popupIdx]);
        } else if (popupKind === "mention" && mentionCandidates[popupIdx]) {
          applyMention(mentionCandidates[popupIdx].relPath);
        }
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setPopupKind(null);
        return;
      }
    }

    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  return (
    <div className="ns-asst-composer">
      {showHandoffBanner && (
        <div
          className={`ns-asst-handoff-notice ${isHandoffCompact ? "is-compact" : ""}`}
          role="status"
          title={`已切换至 ${currentTargetInfo.label} · 发送消息将自动交接前序上下文`}
        >
          <ArrowsLeftRight size={13} className="ns-asst-handoff-notice-icon" />
          <span className="ns-asst-handoff-notice-text">
            {isHandoffCompact
              ? `待交接上下文 · ${currentTargetInfo.label}`
              : `已切换至 ${currentTargetInfo.label} · 发送消息将自动交接前序上下文`}
          </span>
          <button
            type="button"
            className="ns-icon-btn ns-asst-handoff-notice-close"
            onClick={() => setDismissedHandoffKey(handoffKey)}
            title="收起交接提示"
            aria-label="收起交接提示"
          >
            <X size={11} />
          </button>
        </div>
      )}

      <div className="ns-asst-composer-card">
        <ComposerMentionPopup
          popupKind={popupKind}
          popupIdx={popupIdx}
          slashCandidates={slashCandidates}
          mentionCandidates={mentionCandidates}
          onHoverIndex={setPopupIdx}
          onSelectSlash={applySlashCommand}
          onSelectMention={applyMention}
        />

        <ComposerContextRow
          modes={runtime?.modes ?? []}
          activeModeId={runtime?.activeModeId}
          busy={Boolean(runtime?.busy)}
          manuscriptEditEnabled={Boolean(runtime?.manuscriptEditPermission?.enabled)}
          manuscriptPermissionScopeLabel={
            runtime?.manuscriptEditPermission?.bookAllowed ? "本书已记住" : "本会话有效"
          }
          kbPriorityEnabled={kbPriorityEnabled}
          displayKbCount={displayKbCount}
          kbPopoverOpen={kbPopoverOpen}
          kbMountAnchorRef={kbMountAnchorRef}
          activeBookRoot={activeBook?.bookRoot ?? null}
          activeBookTitle={activeBook?.title ?? null}
          hasUsableActiveDoc={hasUsableActiveDoc}
          activeRelPath={activeRelPath}
          includeActiveDoc={includeActiveDoc}
          activeDocDirty={activeDocDirty}
          attachments={attachments}
          selectionQuickActions={selectionQuickActions}
          onOpenManuscriptPermissionModal={() => setPermissionModalOpen(true)}
          onRevokeManuscriptPermission={() => void handleRevokeManuscriptPermission()}
          onToggleKbPriority={() => void setKbPriorityEnabled(!kbPriorityEnabled)}
          onToggleKbPopover={() => setKbPopoverOpen((v) => !v)}
          onCloseKbPopover={() => setKbPopoverOpen(false)}
          onKbCountChanged={setKbCountOverride}
          onToggleIncludeActiveDoc={() => setIncludeActiveDoc((v) => !v)}
          onRemoveAttachment={removeAttachment}
          onClearAttachments={clearAttachments}
          onApplyQuickAction={(act) => {
            applyQuickAction(act);
            textareaRef.current?.focus();
          }}
        />

        <textarea
          ref={textareaRef}
          className="ns-asst-textarea"
          rows={2}
          placeholder="向创作助手提问…（/ 指令 · @ 引用）"
          value={draftPrompt}
          onChange={(e) => {
            setDraftPrompt(e.target.value);
            updateTriggerPopup(e.target.value, e.target.selectionStart ?? e.target.value.length);
          }}
          onKeyDown={handleKeyDown}
        />

        <ComposerTargetControlsBar
          busy={Boolean(runtime?.busy)}
          canSubmit={Boolean(draftPrompt.trim())}
          onStop={() => void onStop()}
          onSubmit={() => void handleSubmit()}
        />
      </div>

      <ManuscriptPermissionModal
        open={permissionModalOpen}
        bookTitle={activeBook?.title ?? runtime?.bookTitle ?? ""}
        onClose={() => setPermissionModalOpen(false)}
        onConfirm={handleConfirmManuscriptPermission}
      />
    </div>
  );
}

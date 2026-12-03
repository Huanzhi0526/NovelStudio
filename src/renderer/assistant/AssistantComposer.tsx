import {
  ArrowUp,
  ArrowsLeftRight,
  Books,
  CaretDown,
  Eye,
  EyeSlash,
  FileText,
  Paperclip,
  Stop,
  Trash,
  X
} from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { AGENTS_FILENAME, CREATION_LOG_FILENAME } from "../../shared/brand";
import { stripDocExtension } from "../../shared/doc-templates";
import {
  CLI_DEFAULT_MODEL_ID,
  type AssistantActiveDocument,
  type AssistantRuntimeState
} from "../../shared/types";
import { BookKbMountPopover } from "../components/BookKbMountPopover";
import { ChannelTargetControls } from "../components/ChannelTargetControls";
import { useAssistantDraftStore } from "../stores/assistant-draft-store";
import { normalizeBookCacheKey, useEditorPrefsStore } from "../stores/editor-prefs-store";
import { useSettingsStore } from "../stores/settings-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import "../styles/bookshelf-kb-v07.css";

interface SlashCommandDef {
  cmd: string;
  desc: string;
  needsArg?: boolean;
}

const SLASH_COMMANDS: readonly SlashCommandDef[] = [
  { cmd: "/search", desc: "检索本地参考书架", needsArg: true },
  { cmd: "/compact", desc: "压缩当前会话并写入创作日志" },
  { cmd: "/clear", desc: "归档日志并开启新对话" },
  { cmd: "/status", desc: "查看当前通道、模型与本书状态" },
  { cmd: "/memory", desc: "查看或更新本书记忆" },
  { cmd: "/log", desc: "查看最近 5 条创作日志" },
  { cmd: "/init", desc: "检查并初始化本书记忆文件" }
];

export interface AssistantComposerProps {
  runtime: AssistantRuntimeState | null;
  onSend: (params: {
    text: string;
    mentions: string[];
    attachments: Array<{ relPath: string; startLine: number; endLine: number; text: string }>;
    activeDocument?: AssistantActiveDocument;
    kbPriorityEnabled: boolean;
  }) => Promise<boolean>;
  onStop: () => Promise<void>;
}

export function AssistantComposer({ runtime, onSend, onStop }: AssistantComposerProps) {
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
  const openFiles = useWorkspaceStore((s) => s.openFiles);
  const appSettings = useSettingsStore((s) => s.appSettings);
  const apiConnections = useSettingsStore((s) => s.apiConnections);
  const clis = useSettingsStore((s) => s.clis);
  const setKbPriorityEnabled = useSettingsStore((s) => s.setKbPriorityEnabled);
  const kbPriorityEnabled = appSettings?.kbPriorityEnabled !== false;
  const activeKbCount = runtime?.activeKbCount ?? 0;

  const activeBook =
    snapshot?.books.find((b) => b.id === activeBookId) ?? snapshot?.books[0] ?? null;

  const [includeActiveDoc, setIncludeActiveDoc] = useState(true);
  const [mentions, setMentions] = useState<string[]>([]);
  const [popupKind, setPopupKind] = useState<"slash" | "mention" | null>(null);
  const [popupQuery, setPopupQuery] = useState("");
  const [popupIdx, setPopupIdx] = useState(0);
  const [dismissedHandoffKey, setDismissedHandoffKey] = useState<string | null>(null);
  const [compactHandoffKey, setCompactHandoffKey] = useState<string | null>(null);
  const [kbPopoverOpen, setKbPopoverOpen] = useState(false);
  const [kbCountOverride, setKbCountOverride] = useState<number | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const kbMountAnchorRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setKbCountOverride(null);
  }, [runtime?.activeKbCount, activeBook?.bookRoot]);

  useEffect(() => {
    setKbPopoverOpen(false);
  }, [activeBook?.bookRoot]);

  const displayKbCount = kbCountOverride ?? activeKbCount;

  const activeDocBuffer = activeRelPath ? openFiles[activeRelPath] : undefined;
  const hasUsableActiveDoc = Boolean(
    activeRelPath && activeDocBuffer && !activeDocBuffer.loading && !activeDocBuffer.error
  );

  const currentTargetInfo = useMemo(() => {
    if (runtime?.currentTargetSignature) {
      return {
        signature: runtime.currentTargetSignature,
        label: runtime.currentTargetLabel || runtime.activeModel || "当前模型",
        hasModel: true
      };
    }
    const raw = appSettings?.assistantTarget;
    if (raw?.kind === "external-cli") {
      const cliId = raw.cliInstanceId?.trim() || "agy";
      const cli = clis.find((c) => c.id === cliId);
      const modelId = raw.modelId?.trim() || CLI_DEFAULT_MODEL_ID;
      const modelLabel =
        modelId === CLI_DEFAULT_MODEL_ID
          ? cli?.probe.defaultModelId
            ? `默认 (${cli.probe.defaultModelId})`
            : "CLI 默认模型"
          : modelId;
      return {
        signature: `external-cli:${cliId}:${modelId}`,
        label: `${cli?.name ?? cliId} (${modelLabel})`,
        hasModel: true
      };
    }

    const fallbackConn = apiConnections[0];
    const connId =
      raw?.connectionId?.trim() ||
      raw?.providerId ||
      appSettings?.activeProviderId ||
      fallbackConn?.id ||
      "builtin";
    const conn = apiConnections.find((c) => c.id === connId);
    const modelId = raw?.modelId?.trim() || conn?.defaultModel || conn?.enabledModels[0] || "";
    return {
      signature: `builtin-pi:${connId}:${modelId}`,
      label: `${conn?.name ?? connId} (${modelId || "未选择模型"})`,
      hasModel: Boolean(modelId)
    };
  }, [apiConnections, appSettings, clis, runtime?.activeModel, runtime?.currentTargetLabel, runtime?.currentTargetSignature]);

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
    const activeBook =
      snapshot?.books.find((b) => b.id === activeBookId) ?? snapshot?.books[0] ?? null;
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
  }, [activeBookId, bookIndexById, snapshot]);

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
      .filter(
        (f) => f.relPath.toLowerCase().includes(q) || f.title.toLowerCase().includes(q)
      )
      .slice(0, 12);
  }, [bookFiles, popupKind, popupQuery]);

  const activeListLen =
    popupKind === "slash" ? slashCandidates.length : popupKind === "mention" ? mentionCandidates.length : 0;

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
    if (!text || runtime?.busy) return;
    const usedMentions = mentions.filter((m) => text.includes(`@${m}`));
    const payloadAttachments = attachments.map((a) => ({
      relPath: a.relPath,
      startLine: a.startLine,
      endLine: a.endLine,
      text: a.text
    }));
    let activeDocument: AssistantActiveDocument | undefined;
    if (includeActiveDoc && activeRelPath) {
      const ws = useWorkspaceStore.getState();
      const buf = ws.openFiles[activeRelPath];
      if (buf && !buf.loading && !buf.error) {
        const raw = buf.content;
        const head = ws.viewStates[activeRelPath]?.head ?? 0;
        const clampedHead = Math.max(0, Math.min(head, raw.length));
        const maxTransferChars = 3600;
        if (raw.length <= maxTransferChars) {
          const cursorLine = raw.slice(0, clampedHead).split("\n").length;
          activeDocument = {
            relPath: activeRelPath,
            content: raw,
            cursorLine,
            startLine: 1,
            dirty: buf.dirty
          };
        } else {
          const half = Math.floor(maxTransferChars / 2);
          let winStart = Math.max(0, clampedHead - half);
          let winEnd = Math.min(raw.length, winStart + maxTransferChars);
          winStart = Math.max(0, winEnd - maxTransferChars);
          const prevNl = winStart > 0 ? raw.lastIndexOf("\n", winStart) : -1;
          if (prevNl >= 0 && winStart - prevNl < 200) winStart = prevNl + 1;
          const nextNl = raw.indexOf("\n", winEnd);
          if (nextNl >= 0 && nextNl - winEnd < 200) winEnd = nextNl;
          const startLine = raw.slice(0, winStart).split("\n").length;
          const relCursorLine = raw.slice(winStart, clampedHead).split("\n").length;
          activeDocument = {
            relPath: activeRelPath,
            content: raw.slice(winStart, winEnd),
            cursorLine: relCursorLine,
            startLine,
            dirty: buf.dirty
          };
        }
      }
    }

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
        {popupKind === "slash" && slashCandidates.length > 0 && (
          <div className="ns-asst-popup" role="listbox" aria-label="斜杠指令菜单">
            {slashCandidates.map((item, idx) => (
              <button
                key={item.cmd}
                type="button"
                className={`ns-asst-popup-item ${idx === popupIdx ? "is-selected" : ""}`}
                onMouseEnter={() => setPopupIdx(idx)}
                onClick={() => applySlashCommand(item)}
              >
                <span className="ns-asst-slash-glyph">/</span>
                <span className="ns-asst-popup-key">{item.cmd}</span>
                <span className="ns-asst-popup-desc">{item.desc}</span>
              </button>
            ))}
          </div>
        )}

        {popupKind === "mention" && mentionCandidates.length > 0 && (
          <div className="ns-asst-popup" role="listbox" aria-label="引用本书文件">
            {mentionCandidates.map((file, idx) => (
              <button
                key={file.relPath}
                type="button"
                className={`ns-asst-popup-item ${idx === popupIdx ? "is-selected" : ""}`}
                onMouseEnter={() => setPopupIdx(idx)}
                onClick={() => applyMention(file.relPath)}
              >
                <FileText size={13} />
                <span className="ns-asst-popup-key">{file.title}</span>
                <span className="ns-asst-popup-desc">{file.relPath}</span>
              </button>
            ))}
          </div>
        )}

        <div className="ns-asst-composer-top">
          <div className="ns-asst-composer-context-row">
            <div className={`ns-asst-kb-split-pill ${kbPriorityEnabled ? "is-active" : ""}`}>
              <button
                type="button"
                className="ns-asst-kb-split-toggle"
                aria-pressed={kbPriorityEnabled}
                onClick={() => void setKbPriorityEnabled(!kbPriorityEnabled)}
                title={
                  kbPriorityEnabled
                    ? `已开启知识库优先（当前生效 ${displayKbCount} 库）：回答优先遵循与引用本地知识库方法论和卡片（点击关闭）`
                    : "已暂停知识库优先预检索（点击开启）"
                }
              >
                <Books size={12} />
                <span>{kbPriorityEnabled ? "知识库优先" : "知识库已关"}</span>
              </button>
              <button
                ref={kbMountAnchorRef}
                type="button"
                className={`ns-asst-kb-split-mount ${kbPopoverOpen ? "is-open" : ""}`}
                aria-haspopup="dialog"
                aria-expanded={kbPopoverOpen}
                onClick={() => setKbPopoverOpen((v) => !v)}
                title="点击勾选当前作品挂载的知识库与参考书架"
              >
                <span>· {displayKbCount}库</span>
                <CaretDown size={10} weight="bold" />
              </button>
            </div>

            <BookKbMountPopover
              open={kbPopoverOpen}
              mode="popover"
              placement="up"
              align="left"
              bookKey={activeBook?.bookRoot ?? null}
              bookTitle={activeBook?.title ?? null}
              anchorEl={kbMountAnchorRef.current}
              onClose={() => setKbPopoverOpen(false)}
              onChanged={(summary) => setKbCountOverride(summary.totalActiveCount)}
            />

            {hasUsableActiveDoc && activeRelPath && (
              <button
                type="button"
                className={`ns-asst-active-doc-chip ${includeActiveDoc ? "is-active" : ""}`}
                aria-pressed={includeActiveDoc}
                onClick={() => setIncludeActiveDoc((v) => !v)}
                title={
                  includeActiveDoc
                    ? "发送时将附带当前正在编辑的章节内容（点击关闭）"
                    : "已暂停附带当前文档内容（点击开启）"
                }
              >
                {includeActiveDoc ? <Eye size={12} /> : <EyeSlash size={12} />}
                <span className="ns-ellipsis">
                  {stripDocExtension(activeRelPath)}
                  {activeDocBuffer?.dirty ? " · 未保存" : ""}
                </span>
              </button>
            )}

            {attachments.map((att) => (
              <span
                key={att.id}
                className="ns-asst-composer-att-chip"
                title={`${att.relPath} (L${att.startLine}${att.endLine > att.startLine ? `-${att.endLine}` : ""})\n${att.text}`}
              >
                <Paperclip size={11} />
                <span className="ns-ellipsis">
                  {att.relPath.split("/").pop()} · L{att.startLine}
                  {att.endLine > att.startLine ? `-${att.endLine}` : ""}
                </span>
                <button
                  type="button"
                  className="ns-asst-chip-remove"
                  onClick={() => removeAttachment(att.id)}
                  aria-label="移除选区附件"
                  title="移除选区附件"
                >
                  <X size={10} />
                </button>
              </span>
            ))}

            {attachments.length > 1 && (
              <button
                type="button"
                className="ns-icon-btn ns-asst-att-clear-btn"
                onClick={clearAttachments}
                title="清空全部选区附件"
                aria-label="清空全部选区附件"
              >
                <Trash size={11} />
              </button>
            )}
          </div>

          {attachments.length > 0 && selectionQuickActions.length > 0 && (
            <div className="ns-asst-composer-quick-row">
              {selectionQuickActions.map((act) => (
                <button
                  key={act.id}
                  type="button"
                  className="ns-asst-quick-pill"
                  onClick={() => {
                    applyQuickAction(act);
                    textareaRef.current?.focus();
                  }}
                  title={act.prompt}
                >
                  {act.label}
                </button>
              ))}
            </div>
          )}
        </div>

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

        <div className="ns-asst-composer-bar">
          <div className="ns-asst-composer-selectors">
            <ChannelTargetControls
              slot="assistant"
              compact
              placement="up"
              disabled={Boolean(runtime?.busy)}
            />
          </div>

          <div className="ns-asst-composer-actions">
            {runtime?.busy ? (
              <button
                type="button"
                className="ns-asst-send-circle-btn is-stop"
                onClick={() => void onStop()}
                title="停止生成"
                aria-label="停止生成"
              >
                <Stop size={13} weight="fill" />
              </button>
            ) : (
              <button
                type="button"
                className="ns-asst-send-circle-btn"
                disabled={!draftPrompt.trim()}
                onClick={() => void handleSubmit()}
                title="发送消息 (Enter)"
                aria-label="发送消息"
              >
                <ArrowUp size={15} weight="bold" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

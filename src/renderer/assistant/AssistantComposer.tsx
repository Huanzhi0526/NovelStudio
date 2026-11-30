import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  Cpu,
  FileText,
  Paperclip,
  Send,
  Slash,
  Square,
  Trash2,
  X
} from "lucide-react";
import { AGENTS_FILENAME, CREATION_LOG_FILENAME } from "../../shared/brand";
import type { AssistantRuntimeState } from "../../shared/types";
import { useAssistantDraftStore } from "../stores/assistant-draft-store";
import { useEditorPrefsStore } from "../stores/editor-prefs-store";
import { useSettingsStore } from "../stores/settings-store";
import { useWorkspaceStore } from "../stores/workspace-store";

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
  { cmd: "/memory", desc: "查看或更新 AGENTS.md 记忆" },
  { cmd: "/log", desc: "查看最近 5 条创作日志" },
  { cmd: "/init", desc: "检查并初始化本书记忆文件" }
];

export interface AssistantComposerProps {
  runtime: AssistantRuntimeState | null;
  onSend: (params: {
    text: string;
    mentions: string[];
    attachments: Array<{ relPath: string; startLine: number; endLine: number; text: string }>;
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
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const openSettingsModal = useSettingsStore((s) => s.openModal);

  const [mentions, setMentions] = useState<string[]>([]);
  const [popupKind, setPopupKind] = useState<"slash" | "mention" | null>(null);
  const [popupQuery, setPopupQuery] = useState("");
  const [popupIdx, setPopupIdx] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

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
    const idx = activeBookId ? bookIndexById[activeBookId] : undefined;
    const base = [
      { relPath: AGENTS_FILENAME, title: "AGENTS.md (长期记忆)" },
      { relPath: CREATION_LOG_FILENAME, title: "创作日志.md" }
    ];
    if (!idx) return base;
    const mapped = idx.notes
      .filter((n) => n.bookRelPath !== AGENTS_FILENAME && n.bookRelPath !== CREATION_LOG_FILENAME)
      .map((n) => ({ relPath: n.bookRelPath, title: n.title }));
    return [...base, ...mapped];
  }, [activeBookId, bookIndexById]);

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
    const ok = await onSend({
      text,
      mentions: usedMentions,
      attachments: payloadAttachments
    });
    if (ok) {
      setDraftPrompt("");
      setMentions([]);
      clearAttachments();
      setPopupKind(null);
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
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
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
      {attachments.length > 0 && (
        <>
          <div className="ns-asst-att-bar">
            <div className="ns-asst-att-bar-head">
              <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                <Paperclip size={11} />
                <span>已附选区 ({attachments.length})</span>
              </span>
              <button
                type="button"
                className="ns-icon-btn"
                style={{ width: 20, height: 20 }}
                onClick={clearAttachments}
                title="清空选区胶囊"
              >
                <Trash2 size={11} />
              </button>
            </div>
            <div className="ns-att-capsule-list">
              {attachments.map((att) => (
                <div key={att.id} className="ns-att-capsule">
                  <div className="ns-att-capsule-top">
                    <span className="ns-ellipsis" title={att.relPath}>
                      {att.relPath.split("/").pop()} · L{att.startLine}
                      {att.endLine > att.startLine ? `-${att.endLine}` : ""}
                    </span>
                    <button
                      type="button"
                      className="ns-icon-btn"
                      style={{ width: 18, height: 18 }}
                      onClick={() => removeAttachment(att.id)}
                      aria-label="移除选区胶囊"
                    >
                      <X size={11} />
                    </button>
                  </div>
                  <div className="ns-att-capsule-text">{att.text}</div>
                </div>
              ))}
            </div>
          </div>

          <div className="ns-quick-actions-grid">
            {selectionQuickActions.map((act) => (
              <button
                key={act.id}
                type="button"
                className="ns-btn ns-btn-compact"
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
        </>
      )}

      <div className="ns-asst-input-wrap">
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
                <Slash size={12} />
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
                <FileText size={12} />
                <span className="ns-asst-popup-key">{file.title}</span>
                <span className="ns-asst-popup-desc">{file.relPath}</span>
              </button>
            ))}
          </div>
        )}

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
          <button
            type="button"
            className="ns-asst-model-pill"
            onClick={() => void openSettingsModal("providers", runtime?.bookKey)}
            title="切换模型平台、API Key 或 AI 引擎"
          >
            <Cpu size={12} />
            <span className="ns-ellipsis">
              {runtime ? `${runtime.resolvedHarness} · ${runtime.activeModel}` : "配置模型"}
            </span>
          </button>

          <div className="ns-asst-composer-actions">
            {runtime?.busy ? (
              <button
                type="button"
                className="ns-btn ns-btn-compact ns-btn-danger"
                onClick={() => void onStop()}
              >
                <Square size={11} />
                <span>停止</span>
              </button>
            ) : (
              <button
                type="button"
                className="ns-btn ns-btn-compact ns-btn-primary"
                disabled={!draftPrompt.trim()}
                onClick={() => void handleSubmit()}
              >
                <Send size={12} />
                <span>发送</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

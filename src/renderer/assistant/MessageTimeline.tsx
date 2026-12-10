import {
  Archive,
  ArrowDown,
  ArrowsLeftRight,
  BookOpenText,
  Books,
  CaretDown,
  CaretRight,
  Check,
  Copy,
  FileText,
  Info,
  Paperclip
} from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatRelativeTime } from "../../shared/diff";
import type { AssistantRuntimeState } from "../../shared/types";
import { useWorkspaceStore } from "../stores/workspace-store";
import { AssistantMarkdown } from "./AssistantMarkdown";
import { AssistantModeIconGlyph } from "./AssistantModeIcon";
import { FileChangeDiffCard } from "./FileChangeDiffCard";
import { PermissionPromptCard } from "./PermissionPromptCard";
import { ThinkingBlock } from "./ThinkingBlock";

export interface MessageTimelineProps {
  runtime: AssistantRuntimeState;
  onSelectStarterPrompt: (text: string) => void;
  onRespondPermission: (id: string, optionId: string, rememberForSession?: boolean) => void;
}

const STARTER_PROMPTS = [
  "梳理本书当前大纲与人物关系，检查是否有设定矛盾",
  "帮我新建/完善主角的人物设定卡与出场前伏笔",
  "基于当前创作进度，推演下一卷的三条剧情冲突线"
];

export function MessageTimeline({
  runtime,
  onSelectStarterPrompt,
  onRespondPermission
}: MessageTimelineProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef(true);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedHandoffs, setExpandedHandoffs] = useState<Record<string, boolean>>({});
  const openEvidenceReader = useWorkspaceStore((s) => s.openEvidenceReader);
  const openKbReader = useWorkspaceStore((s) => s.openKbReader);
  const messages = runtime.activeThread.messages;

  const updateScrollState = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    const near = dist < 80;
    isNearBottomRef.current = near;
    setShowScrollBottom(!near && el.scrollHeight > el.clientHeight + 60);
  }, []);

  const scrollToBottom = useCallback((smooth = false) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({
      top: el.scrollHeight,
      behavior: smooth ? "smooth" : "auto"
    });
    isNearBottomRef.current = true;
    setShowScrollBottom(false);
  }, []);

  useEffect(() => {
    if (isNearBottomRef.current) {
      scrollToBottom(false);
    } else {
      updateScrollState();
    }
  }, [
    messages.length,
    runtime.partial,
    runtime.partialThought,
    runtime.liveToolSteps.length,
    runtime.liveFileChanges.length,
    runtime.permissions.length,
    scrollToBottom,
    updateScrollState
  ]);

  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    };
  }, []);

  const handleCopyMessage = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = setTimeout(() => {
        copiedTimerRef.current = null;
        setCopiedId((cur) => (cur === id ? null : cur));
      }, 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const toggleHandoffDetail = (id: string) => {
    setExpandedHandoffs((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  if (messages.length === 0 && !runtime.busy) {
    const activeMode =
      runtime.modes?.find((m) => m.id === runtime.activeModeId) ?? runtime.modes?.[0] ?? null;
    const starterPrompts =
      activeMode?.starterPrompts && activeMode.starterPrompts.length > 0
        ? activeMode.starterPrompts.slice(0, 3)
        : STARTER_PROMPTS;
    const manuscriptWritable = Boolean(runtime.manuscriptEditPermission?.enabled);

    return (
      <div className="ns-asst-timeline-wrap">
        <div ref={scrollRef} className="ns-asst-timeline">
          <div className="ns-asst-welcome">
            <div className="ns-asst-welcome-icon">
              <AssistantModeIconGlyph icon={activeMode?.icon} size={20} weight="duotone" />
            </div>
            <h4>《{runtime.bookTitle}》创作助手</h4>
            {activeMode && (
              <div className="ns-asst-welcome-mode">
                <span className="ns-badge is-accent">{activeMode.name}</span>
                {activeMode.description && <span>{activeMode.description}</span>}
              </div>
            )}
            <p>
              {manuscriptWritable ? (
                <span className="ns-asst-welcome-safety is-writable">
                  当前已授权经受控工具编辑正文（改前自动备份时光机快照）。
                </span>
              ) : (
                "默认不直接修改正文。"
              )}
              输入 <code>/</code> 调用快捷指令，输入 <code>@</code> 引用本书文档。
            </p>
            <div className="ns-asst-starter-list">
              {starterPrompts.map((p) => (
                <button
                  key={p}
                  type="button"
                  className="ns-asst-starter-btn"
                  onClick={() => onSelectStarterPrompt(p)}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="ns-asst-timeline-wrap">
      <div ref={scrollRef} className="ns-asst-timeline" onScroll={updateScrollState}>
        {messages.map((msg) => {
          if (msg.kind === "compact") {
            return (
              <div key={msg.id} className="ns-asst-msg is-compact">
                <div className="ns-asst-compact-head">
                  <Archive size={13} />
                  <span>上下文已压缩归档</span>
                  <span className="ns-asst-msg-time">{formatRelativeTime(msg.createdAt)}</span>
                </div>
                <div className="ns-asst-msg-text">{msg.text}</div>
                {msg.fileChanges?.map((ch) => (
                  <FileChangeDiffCard key={ch.changeId} change={ch} busy={runtime.busy} />
                ))}
                {msg.kbCitations && msg.kbCitations.length > 0 && (
                  <div className="ns-kb-citations-bar" aria-label="压缩保留的知识库引用">
                    <span className="ns-kb-citations-label">历史知识库引用：</span>
                    {msg.kbCitations.map((cit) => (
                      <button
                        key={`${cit.docId}:${cit.paragraphStart}-${cit.paragraphEnd}`}
                        type="button"
                        className="ns-kb-citation-pill"
                        title={`${cit.mountName}/${cit.relPath}（${cit.source === "tool_read" ? "已精读证据" : "预检索线索"} · 点击精读）`}
                        onClick={() =>
                          openKbReader({
                            docId: cit.docId,
                            title: cit.title,
                            mountName: cit.mountName,
                            relPath: cit.relPath,
                            docKind: cit.docKind,
                            startOrdinal: cit.paragraphStart,
                            endOrdinal: cit.paragraphEnd
                          })
                        }
                      >
                        <Books size={12} />
                        <span className="ns-ellipsis">{cit.title}</span>
                        <span className="ns-kb-citation-mount">{cit.mountName}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          }

          if (msg.kind === "handoff") {
            const meta = msg.handoffMeta;
            const isExpanded = Boolean(expandedHandoffs[msg.id]);
            return (
              <div key={msg.id} className="ns-asst-handoff-card" role="status">
                <div className="ns-asst-handoff-row">
                  <span className="ns-asst-handoff-line" aria-hidden="true" />
                  <button
                    type="button"
                    className={`ns-asst-handoff-pill is-interactive ${isExpanded ? "is-expanded" : ""}`}
                    aria-expanded={meta ? isExpanded : undefined}
                    disabled={!meta}
                    title={
                      meta
                        ? `${meta.fromLabel} → ${meta.toLabel}（点击查看交接摘要）`
                        : msg.text
                    }
                    onClick={() => meta && toggleHandoffDetail(msg.id)}
                  >
                    <ArrowsLeftRight size={12} />
                    <span className="ns-ellipsis">{msg.text}</span>
                    {meta && (
                      <span className="ns-asst-handoff-toggle">
                        <span>{isExpanded ? "收起" : "查看摘要"}</span>
                        {isExpanded ? <CaretDown size={11} /> : <CaretRight size={11} />}
                      </span>
                    )}
                  </button>
                  <span className="ns-asst-handoff-line" aria-hidden="true" />
                </div>

                {isExpanded && meta && (
                  <div className="ns-asst-handoff-drawer">
                    <div className="ns-asst-handoff-route">
                      <span className="ns-asst-handoff-route-label">
                        {meta.fromLabel} → {meta.toLabel}
                      </span>
                      {meta.omittedCount > 0 && (
                        <span className="ns-badge">归档 {meta.omittedCount} 条早期消息</span>
                      )}
                    </div>
                    <pre className="ns-asst-handoff-summary">
                      {meta.handoffSummary || "已完整衔接前序对话脉络。"}
                    </pre>
                  </div>
                )}
              </div>
            );
          }

          if (msg.kind === "system") {
            return (
              <div key={msg.id} className="ns-asst-msg is-system">
                <div className="ns-asst-compact-head">
                  <Info size={13} />
                  <span>系统状态</span>
                  <span className="ns-asst-msg-time">{formatRelativeTime(msg.createdAt)}</span>
                </div>
                <pre className="ns-asst-system-text">{msg.text}</pre>
                {msg.fileChanges?.map((ch) => (
                  <FileChangeDiffCard key={ch.changeId} change={ch} busy={runtime.busy} />
                ))}
              </div>
            );
          }

          if (msg.role === "user") {
            return (
              <div key={msg.id} className="ns-asst-msg is-user">
                {Boolean(msg.mentions?.length || msg.attachments?.length) && (
                  <div className="ns-asst-msg-chips">
                    {msg.mentions?.map((m) => (
                      <span key={m} className="ns-asst-ref-chip">
                        <FileText size={12} />
                        <span>@{m}</span>
                      </span>
                    ))}
                    {msg.attachments?.map((a, idx) => (
                      <span key={`${a.filePath}-${idx}`} className="ns-asst-ref-chip">
                        <Paperclip size={12} />
                        <span>
                          {a.filePath.split("/").pop()}:L{a.startLine}-{a.endLine}
                        </span>
                      </span>
                    ))}
                  </div>
                )}
                <div className="ns-asst-msg-text">{msg.text}</div>
              </div>
            );
          }

          return (
            <div key={msg.id} className="ns-asst-msg is-assistant">
              {(msg.thought?.trim() || (msg.toolSteps && msg.toolSteps.length > 0)) && (
                <ThinkingBlock thought={msg.thought} steps={msg.toolSteps} />
              )}
              {msg.text && <AssistantMarkdown content={msg.text} />}
              {msg.referenceSearch && msg.referenceSearch.hits.length > 0 && (
                <div className="ns-asst-ref-hits">
                  {msg.referenceSearch.hits.slice(0, 8).map((hit) => (
                    <div key={hit.hitId} className="ns-asst-ref-hit-card">
                      <div className="ns-asst-ref-hit-meta">
                        <span className="ns-asst-ref-hit-work">《{hit.workTitle}》</span>
                        <span className="ns-asst-ref-hit-chap">{hit.chapterTitle}</span>
                        <span className="ns-badge">
                          {hit.source === "external" ? "外部" : "本地"} · #{hit.startOrdinal}-
                          {hit.endOrdinal}
                        </span>
                      </div>
                      <div className="ns-asst-ref-hit-snippet">{hit.snippet}</div>
                      <button
                        type="button"
                        className="ns-btn ns-btn-compact"
                        disabled={!hit.volumeId}
                        onClick={() =>
                          openEvidenceReader({
                            workId: hit.workId,
                            volumeId: hit.volumeId,
                            source: hit.source,
                            startOrdinal: hit.startOrdinal,
                            endOrdinal: hit.endOrdinal,
                            workTitle: hit.workTitle,
                            chapterTitle: hit.chapterTitle
                          })
                        }
                      >
                        <BookOpenText size={12} />
                        <span>精读前后文</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {msg.fileChanges?.map((ch) => (
                <FileChangeDiffCard key={ch.changeId} change={ch} busy={runtime.busy} />
              ))}
              {msg.kbCitations && msg.kbCitations.length > 0 && (
                <div className="ns-kb-citations-bar" aria-label="知识库参考来源">
                  <span className="ns-kb-citations-label">参考来源：</span>
                  {msg.kbCitations.map((cit) => (
                    <button
                      key={`${cit.docId}:${cit.paragraphStart}-${cit.paragraphEnd}`}
                      type="button"
                      className="ns-kb-citation-pill"
                      title={`${cit.mountName}/${cit.relPath}（${cit.source === "tool_read" ? "已精读证据" : "预检索线索"} · #${cit.paragraphStart}-${cit.paragraphEnd} · 点击打开只读精读）`}
                      onClick={() =>
                        openKbReader({
                          docId: cit.docId,
                          title: cit.title,
                          mountName: cit.mountName,
                          relPath: cit.relPath,
                          docKind: cit.docKind,
                          startOrdinal: cit.paragraphStart,
                          endOrdinal: cit.paragraphEnd
                        })
                      }
                    >
                      <Books size={12} />
                      <span className="ns-ellipsis">{cit.title}</span>
                      <span className="ns-kb-citation-mount">{cit.mountName}</span>
                    </button>
                  ))}
                </div>
              )}
              <div className="ns-asst-msg-footer">
                {msg.text && (
                  <button
                    type="button"
                    className="ns-icon-btn ns-asst-msg-copy"
                    onClick={() => void handleCopyMessage(msg.id, msg.text)}
                    title={copiedId === msg.id ? "已复制" : "复制回复"}
                    aria-label={copiedId === msg.id ? "已复制" : "复制回复"}
                  >
                    {copiedId === msg.id ? <Check size={13} /> : <Copy size={13} />}
                  </button>
                )}
                <span className="ns-asst-msg-time">{formatRelativeTime(msg.createdAt)}</span>
              </div>
            </div>
          );
        })}

        {runtime.busy && (
          <div className="ns-asst-msg is-assistant is-streaming">
            <ThinkingBlock
              thought={runtime.partialThought}
              steps={runtime.liveToolSteps}
              activity={runtime.activity}
              streaming
            />
            {runtime.partial && <AssistantMarkdown content={runtime.partial} streaming />}
            {runtime.liveFileChanges.map((ch) => (
              <FileChangeDiffCard key={ch.changeId} change={ch} busy />
            ))}
          </div>
        )}

        {runtime.permissions.map((perm) => (
          <PermissionPromptCard key={perm.id} prompt={perm} onRespond={onRespondPermission} />
        ))}
      </div>

      {showScrollBottom && (
        <button
          type="button"
          className="ns-asst-scroll-bottom-btn"
          onClick={() => scrollToBottom(true)}
        >
          <ArrowDown size={13} />
          <span>回到最新</span>
        </button>
      )}
    </div>
  );
}

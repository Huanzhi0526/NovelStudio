import { useCallback, useEffect, useRef, useState } from "react";
import {
  Archive,
  ArrowDown,
  ArrowRightLeft,
  BookOpen,
  Check,
  Copy,
  FileText,
  Info,
  Library,
  Paperclip,
  Sparkles
} from "lucide-react";
import { formatRelativeTime } from "../../shared/diff";
import type { AssistantRuntimeState } from "../../shared/types";
import { useWorkspaceStore } from "../stores/workspace-store";
import { AssistantMarkdown } from "./AssistantMarkdown";
import { FileChangeDiffCard } from "./FileChangeDiffCard";
import { PermissionPromptCard } from "./PermissionPromptCard";
import { ThinkingBlock } from "./ThinkingBlock";
import { ToolStepsTrace } from "./ToolStepsTrace";

export interface MessageTimelineProps {
  runtime: AssistantRuntimeState;
  onSelectStarterPrompt: (text: string) => void;
  onRespondPermission: (id: string, optionId: string) => void;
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

  const handleCopyMessage = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  if (messages.length === 0 && !runtime.busy) {
    return (
      <div className="ns-asst-timeline-wrap">
        <div ref={scrollRef} className="ns-asst-timeline">
          <div className="ns-asst-welcome">
            <div className="ns-asst-welcome-icon">
              <Sparkles size={18} />
            </div>
            <h4>《{runtime.bookTitle}》创作助手</h4>
            <p>
              可阅读全书并协助整理大纲、人物与设定，不会直接修改正文。输入 <code>/</code> 调用快捷指令，输入{" "}
              <code>@</code> 引用本书文档。
            </p>
            <div className="ns-asst-starter-list">
              {STARTER_PROMPTS.map((p) => (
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
                  <Archive size={12} />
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
                        <Library size={11} />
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
            return (
              <div key={msg.id} className="ns-asst-handoff-row" role="status">
                <span className="ns-asst-handoff-line" aria-hidden="true" />
                <span
                  className="ns-asst-handoff-pill"
                  title={
                    msg.handoffMeta
                      ? `${msg.handoffMeta.fromLabel} → ${msg.handoffMeta.toLabel}（已交接前序 ${msg.handoffMeta.omittedCount} 条消息上下文）`
                      : msg.text
                  }
                >
                  <ArrowRightLeft size={11} />
                  <span className="ns-ellipsis">{msg.text}</span>
                </span>
                <span className="ns-asst-handoff-line" aria-hidden="true" />
              </div>
            );
          }

          if (msg.kind === "system") {
            return (
              <div key={msg.id} className="ns-asst-msg is-system">
                <div className="ns-asst-compact-head">
                  <Info size={12} />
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
                <div className="ns-asst-msg-meta">
                  <span>作者</span>
                  <span className="ns-asst-msg-time">{formatRelativeTime(msg.createdAt)}</span>
                </div>
                {Boolean(msg.mentions?.length || msg.attachments?.length) && (
                  <div className="ns-asst-msg-chips">
                    {msg.mentions?.map((m) => (
                      <span key={m} className="ns-asst-ref-chip">
                        <FileText size={11} />
                        <span>@{m}</span>
                      </span>
                    ))}
                    {msg.attachments?.map((a, idx) => (
                      <span key={`${a.filePath}-${idx}`} className="ns-asst-ref-chip">
                        <Paperclip size={11} />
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
              <div className="ns-asst-msg-meta">
                <span>创作助手</span>
                {msg.text && (
                  <button
                    type="button"
                    className="ns-icon-btn ns-asst-msg-copy"
                    onClick={() => void handleCopyMessage(msg.id, msg.text)}
                    title="复制回复"
                    aria-label="复制回复"
                  >
                    {copiedId === msg.id ? <Check size={12} /> : <Copy size={12} />}
                  </button>
                )}
                <span className="ns-asst-msg-time">{formatRelativeTime(msg.createdAt)}</span>
              </div>
              {msg.thought && <ThinkingBlock thought={msg.thought} />}
              {msg.toolSteps && msg.toolSteps.length > 0 && <ToolStepsTrace steps={msg.toolSteps} />}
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
                        <BookOpen size={11} />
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
                  <span className="ns-kb-citations-label">知识库引用：</span>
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
                      <Library size={11} />
                      <span className="ns-ellipsis">{cit.title}</span>
                      <span className="ns-kb-citation-mount">{cit.mountName}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}

        {runtime.busy && (
          <div className="ns-asst-msg is-assistant is-streaming">
            <div className="ns-asst-msg-meta">
              <span className="ns-asst-live-dot" />
              <span>{runtime.activity || "正在思考与处理…"}</span>
            </div>
            {runtime.partialThought && (
              <ThinkingBlock thought={runtime.partialThought} streaming />
            )}
            {runtime.liveToolSteps.length > 0 && (
              <ToolStepsTrace steps={runtime.liveToolSteps} live />
            )}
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

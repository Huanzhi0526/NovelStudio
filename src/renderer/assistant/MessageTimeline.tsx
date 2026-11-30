import { useEffect, useRef } from "react";
import { Archive, BookOpen, FileText, Info, Paperclip, Sparkles } from "lucide-react";
import { formatRelativeTime } from "../../shared/diff";
import type { AssistantRuntimeState } from "../../shared/types";
import { useWorkspaceStore } from "../stores/workspace-store";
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
  const openEvidenceReader = useWorkspaceStore((s) => s.openEvidenceReader);
  const messages = runtime.activeThread.messages;

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [
    messages.length,
    runtime.partial,
    runtime.partialThought,
    runtime.liveToolSteps.length,
    runtime.liveFileChanges.length,
    runtime.permissions.length
  ]);

  if (messages.length === 0 && !runtime.busy) {
    return (
      <div ref={scrollRef} className="ns-asst-timeline">
        <div className="ns-asst-welcome">
          <div className="ns-asst-welcome-icon">
            <Sparkles size={18} />
          </div>
          <h4>《{runtime.bookTitle}》创作助手</h4>
          <p>
            已绑定单书受控沙盒（<code>正文/</code> 严格只读，设定与大纲可自动修改并支持逆序撤回）。输入{" "}
            <code>/</code> 调用快捷指令，或输入 <code>@</code> 引用本书文档。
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
    );
  }

  return (
    <div ref={scrollRef} className="ns-asst-timeline">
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
              {(msg.mentions?.length || msg.attachments?.length) && (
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
              <span className="ns-asst-msg-time">{formatRelativeTime(msg.createdAt)}</span>
            </div>
            {msg.thought && <ThinkingBlock thought={msg.thought} />}
            {msg.toolSteps && msg.toolSteps.length > 0 && <ToolStepsTrace steps={msg.toolSteps} />}
            <div className="ns-asst-msg-text">{msg.text}</div>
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
          {runtime.partial && <div className="ns-asst-msg-text">{runtime.partial}</div>}
          {runtime.liveFileChanges.map((ch) => (
            <FileChangeDiffCard key={ch.changeId} change={ch} busy />
          ))}
        </div>
      )}

      {runtime.permissions.map((perm) => (
        <PermissionPromptCard key={perm.id} prompt={perm} onRespond={onRespondPermission} />
      ))}
    </div>
  );
}

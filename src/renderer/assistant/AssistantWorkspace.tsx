import { ChatTeardropDots, Lock, Trash, WarningCircle, X } from "@phosphor-icons/react";
import { useEffect, useMemo } from "react";
import type { AssistantActiveDocument, BookContextInfo } from "../../shared/types";
import { FlatSelect, type FlatSelectOption } from "../components/ui";
import { useAssistantDraftStore } from "../stores/assistant-draft-store";
import { useAssistantStore } from "../stores/assistant-store";
import { AssistantComposer } from "./AssistantComposer";
import { MessageTimeline } from "./MessageTimeline";

export interface AssistantWorkspaceProps {
  activeBook: BookContextInfo | null;
}

export function AssistantWorkspace({ activeBook }: AssistantWorkspaceProps) {
  const runtime = useAssistantStore((s) => s.runtime);
  const errorMessage = useAssistantStore((s) => s.errorMessage);
  const syncBookScope = useAssistantStore((s) => s.syncBookScope);
  const send = useAssistantStore((s) => s.send);
  const stop = useAssistantStore((s) => s.stop);
  const newThread = useAssistantStore((s) => s.newThread);
  const selectThread = useAssistantStore((s) => s.selectThread);
  const deleteThread = useAssistantStore((s) => s.deleteThread);
  const respondPermission = useAssistantStore((s) => s.respondPermission);
  const clearError = useAssistantStore((s) => s.clearError);
  const setDraftPrompt = useAssistantDraftStore((s) => s.setDraftPrompt);

  useEffect(() => {
    void syncBookScope(
      activeBook
        ? { bookId: activeBook.id, bookRoot: activeBook.bookRoot, bookTitle: activeBook.title }
        : { bookId: "__global__", bookRoot: null, bookTitle: "通用创作助手" }
    );
  }, [activeBook, syncBookScope]);

  const threadOptions = useMemo<FlatSelectOption[]>(
    () =>
      (runtime?.threads ?? []).map((t) => ({
        value: t.id,
        label: t.title
      })),
    [runtime?.threads]
  );

  const handleSend = async (params: {
    text: string;
    mentions: string[];
    attachments: Array<{ relPath: string; startLine: number; endLine: number; text: string }>;
    activeDocument?: AssistantActiveDocument;
    kbPriorityEnabled: boolean;
  }) => {
    return send({
      ...(activeBook
        ? { bookId: activeBook.id, bookRoot: activeBook.bookRoot, bookTitle: activeBook.title }
        : {}),
      text: params.text,
      mentions: params.mentions,
      attachments: params.attachments,
      kbPriorityEnabled: params.kbPriorityEnabled,
      ...(params.activeDocument ? { activeDocument: params.activeDocument } : {})
    });
  };

  return (
    <div className="ns-asst-workspace">
      <div className="ns-asst-thread-bar">
        <FlatSelect
          compact
          ariaLabel="切换助手对话线程"
          className="ns-asst-thread-select"
          value={runtime?.activeThreadId ?? ""}
          options={threadOptions}
          placeholder="对话线程…"
          disabled={!runtime || runtime.busy}
          onChange={(val) => void selectThread(val)}
        />

        <button
          type="button"
          className="ns-icon-btn"
          disabled={!runtime || runtime.busy}
          onClick={() => void newThread()}
          title="新建对话线程"
        >
          <ChatTeardropDots size={15} />
        </button>

        <button
          type="button"
          className="ns-icon-btn"
          disabled={!runtime || runtime.busy || (runtime.threads.length <= 1 && runtime.activeThread.messages.length === 0)}
          onClick={() => runtime && void deleteThread(runtime.activeThreadId)}
          title="删除当前对话线程"
        >
          <Trash size={14} />
        </button>
      </div>

      {runtime?.pendingScopeSync && (
        <div className="ns-asst-freeze-banner">
          <Lock size={13} />
          <span>回复生成中，已冻结切书上下文以防止串书；完成后将自动同步到新作品。</span>
        </div>
      )}

      {errorMessage && (
        <div className="ns-asst-error-banner" role="alert">
          <WarningCircle size={14} />
          <span className="ns-ellipsis" title={errorMessage}>
            {errorMessage}
          </span>
          <button
            type="button"
            className="ns-icon-btn"
            style={{ width: 20, height: 20 }}
            onClick={clearError}
            aria-label="关闭助手错误提示"
          >
            <X size={12} />
          </button>
        </div>
      )}

      {runtime ? (
        <MessageTimeline
          runtime={runtime}
          onSelectStarterPrompt={(text) => setDraftPrompt(text)}
          onRespondPermission={(id, optionId, rememberForSession) =>
            void respondPermission(id, optionId, rememberForSession)
          }
        />
      ) : (
        <div className="ns-sidebar-empty">正在初始化创作助手…</div>
      )}

      <AssistantComposer
        runtime={runtime}
        activeBook={activeBook}
        onSend={handleSend}
        onStop={stop}
      />
    </div>
  );
}

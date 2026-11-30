import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import { BookText, FileClock, Lock, Paperclip, Sparkles, Trash2, Unlock, X } from "lucide-react";
import { AGENTS_FILENAME, CREATION_LOG_FILENAME } from "../../shared/brand";
import { useAssistantDraftStore } from "../stores/assistant-draft-store";
import { useEditorPrefsStore } from "../stores/editor-prefs-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import { openWorkspaceTab } from "./dockview-bridge";

export function RightAssistantShell() {
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const bookLocked = useWorkspaceStore((s) => s.bookLocked);
  const rightSidebarWidth = useWorkspaceStore((s) => s.rightSidebarWidth);
  const setRightSidebarWidth = useWorkspaceStore((s) => s.setRightSidebarWidth);
  const toggleBookLock = useWorkspaceStore((s) => s.toggleBookLock);

  const attachments = useAssistantDraftStore((s) => s.attachments);
  const draftPrompt = useAssistantDraftStore((s) => s.draftPrompt);
  const removeAttachment = useAssistantDraftStore((s) => s.removeAttachment);
  const clearAttachments = useAssistantDraftStore((s) => s.clearAttachments);
  const setDraftPrompt = useAssistantDraftStore((s) => s.setDraftPrompt);
  const applyQuickAction = useAssistantDraftStore((s) => s.applyQuickAction);

  const selectionQuickActions = useEditorPrefsStore((s) => s.selectionQuickActions);

  const dragStartRef = useRef<{ x: number; width: number } | null>(null);

  const activeBook = snapshot?.books.find((b) => b.id === activeBookId) ?? snapshot?.books[0] ?? null;

  const openBookDoc = (filename: string) => {
    if (!snapshot || !activeBook) return;
    const relPath = snapshot.mode === "single-book" ? filename : `${activeBook.id}/${filename}`;
    void openWorkspaceTab(relPath);
  };

  const handleResizePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragStartRef.current = { x: e.clientX, width: rightSidebarWidth };

    const onMove = (ev: PointerEvent) => {
      if (!dragStartRef.current) return;
      const delta = dragStartRef.current.x - ev.clientX;
      setRightSidebarWidth(dragStartRef.current.width + delta);
    };
    const onUp = () => {
      dragStartRef.current = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <aside
      className="ns-right-sidebar"
      style={{ width: `${rightSidebarWidth}px` }}
      aria-label="右侧创作助手面板"
    >
      <div
        className="ns-sash-vertical is-left"
        onPointerDown={handleResizePointerDown}
        title="左右拖拽调节助手栏宽度"
      />

      <div className="ns-pane-header">
        <div className="ns-pane-title">
          <Sparkles size={14} style={{ color: "var(--accent-primary)" }} />
          <span>创作助手</span>
        </div>
        {activeBook && (
          <button
            type="button"
            className={`ns-btn ns-btn-compact ${bookLocked ? "ns-btn-primary" : ""}`}
            onClick={toggleBookLock}
            title={bookLocked ? "已锁定当前作品上下文" : "自动跟随当前打开文件切换作品"}
          >
            {bookLocked ? <Lock size={11} /> : <Unlock size={11} />}
            <span>{bookLocked ? "已锁定" : "自动跟随"}</span>
          </button>
        )}
      </div>

      <div className="ns-assistant-shell-body">
        {activeBook ? (
          <>
            <div className="ns-assistant-book-card">
              <div className="ns-assistant-book-label">当前绑定作品上下文</div>
              <div className="ns-assistant-book-title">《{activeBook.title}》</div>
              <div className="ns-assistant-book-actions">
                <button
                  type="button"
                  className="ns-btn ns-btn-compact"
                  onClick={() => openBookDoc(AGENTS_FILENAME)}
                >
                  <BookText size={12} />
                  <span>打开 AGENTS.md</span>
                </button>
                <button
                  type="button"
                  className="ns-btn ns-btn-compact"
                  onClick={() => openBookDoc(CREATION_LOG_FILENAME)}
                >
                  <FileClock size={12} />
                  <span>打开创作日志</span>
                </button>
              </div>
            </div>

            <div className="ns-assistant-attachments">
              <div className="ns-assistant-att-header">
                <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                  <Paperclip size={12} />
                  <span>选区投递胶囊 ({attachments.length})</span>
                </span>
                {attachments.length > 0 && (
                  <button
                    type="button"
                    className="ns-icon-btn"
                    title="清空已投递选区"
                    onClick={clearAttachments}
                  >
                    <Trash2 size={12} />
                  </button>
                )}
              </div>

              {attachments.length === 0 ? (
                <div className="ns-word-stat">
                  在正文选中片段后按 <kbd className="ns-kbd-hint">Alt+L</kbd> 即可投递带行号引用胶囊。
                </div>
              ) : (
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
                          aria-label="移除选区胶囊"
                          onClick={() => removeAttachment(att.id)}
                        >
                          <X size={11} />
                        </button>
                      </div>
                      <div className="ns-att-capsule-text">{att.text}</div>
                    </div>
                  ))}
                </div>
              )}

              <div className="ns-quick-actions-grid">
                {selectionQuickActions.map((act) => (
                  <button
                    key={act.id}
                    type="button"
                    className="ns-btn ns-btn-compact"
                    onClick={() => applyQuickAction(act)}
                    title={act.prompt}
                  >
                    {act.label}
                  </button>
                ))}
              </div>

              <textarea
                className="ns-assistant-draft-preview"
                placeholder="草稿提示词（点击上方快捷动作预填，Milestone 3 接入 Agent 会话直发）…"
                value={draftPrompt}
                onChange={(e) => setDraftPrompt(e.target.value)}
              />
            </div>

            <div className="ns-assistant-slot-card">
              <h4>NovelIdeWorkspace 插槽已就绪</h4>
              <p>
                Milestone 3 将在此注入多通道 Agent Harness（内置 OpenCode ACP + 本机 CLI
                探测）、16 工具受控沙盒、中文字符级 Diff 审阅与逆序撤回能力。
              </p>
              <ul>
                <li>正文目录严格只读（FORBIDDEN_MANUSCRIPT_WRITE）</li>
                <li>单书 realpath 边界与自动切书锁定已打通</li>
              </ul>
            </div>
          </>
        ) : (
          <div className="ns-sidebar-empty">
            打开工作区后，创作助手会自动识别并绑定当前作品上下文。
          </div>
        )}
      </div>
    </aside>
  );
}

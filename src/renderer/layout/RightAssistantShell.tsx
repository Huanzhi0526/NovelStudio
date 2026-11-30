import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import { BookText, FileClock, Lock, Settings2, Sparkles, Unlock } from "lucide-react";
import { AGENTS_FILENAME, CREATION_LOG_FILENAME } from "../../shared/brand";
import { AssistantWorkspace } from "../assistant/AssistantWorkspace";
import { useSettingsStore } from "../stores/settings-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import { openWorkspaceTab } from "./dockview-bridge";

export function RightAssistantShell() {
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const bookLocked = useWorkspaceStore((s) => s.bookLocked);
  const rightSidebarWidth = useWorkspaceStore((s) => s.rightSidebarWidth);
  const setRightSidebarWidth = useWorkspaceStore((s) => s.setRightSidebarWidth);
  const toggleBookLock = useWorkspaceStore((s) => s.toggleBookLock);
  const openSettingsModal = useSettingsStore((s) => s.openModal);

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
          {activeBook && <span className="ns-asst-book-pill">《{activeBook.title}》</span>}
        </div>
        <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          {activeBook && (
            <button
              type="button"
              className={`ns-btn ns-btn-compact ${bookLocked ? "ns-btn-primary" : ""}`}
              onClick={toggleBookLock}
              title={bookLocked ? "已锁定当前作品上下文" : "自动跟随当前打开文件切换作品"}
            >
              {bookLocked ? <Lock size={11} /> : <Unlock size={11} />}
              <span>{bookLocked ? "锁定" : "跟随"}</span>
            </button>
          )}
          <button
            type="button"
            className="ns-icon-btn"
            onClick={() => void openSettingsModal("providers")}
            title="打开模型与助手设置中心"
          >
            <Settings2 size={14} />
          </button>
        </div>
      </div>

      {activeBook && (
        <div className="ns-asst-book-strip">
          <button
            type="button"
            className="ns-btn ns-btn-compact ns-btn-ghost"
            onClick={() => openBookDoc(AGENTS_FILENAME)}
          >
            <BookText size={12} />
            <span>AGENTS.md</span>
          </button>
          <button
            type="button"
            className="ns-btn ns-btn-compact ns-btn-ghost"
            onClick={() => openBookDoc(CREATION_LOG_FILENAME)}
          >
            <FileClock size={12} />
            <span>创作日志</span>
          </button>
        </div>
      )}

      <AssistantWorkspace activeBook={activeBook} />
    </aside>
  );
}

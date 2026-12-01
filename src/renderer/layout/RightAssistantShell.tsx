import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { AlertTriangle, BookText, FileClock, Settings2, ShieldCheck, Sparkles } from "lucide-react";
import { AGENTS_FILENAME, CREATION_LOG_FILENAME } from "../../shared/brand";
import { getChannelSafetyBadge } from "../../shared/types";
import { AssistantWorkspace } from "../assistant/AssistantWorkspace";
import { useAssistantStore } from "../stores/assistant-store";
import { useSettingsStore } from "../stores/settings-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import { openWorkspaceTab } from "./dockview-bridge";

export interface RightAssistantShellProps {
  overlay?: boolean;
}

export function RightAssistantShell({ overlay = false }: RightAssistantShellProps) {
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const rightSidebarWidth = useWorkspaceStore((s) => s.rightSidebarWidth);
  const setRightSidebarWidth = useWorkspaceStore((s) => s.setRightSidebarWidth);
  const appSettings = useSettingsStore((s) => s.appSettings);
  const clis = useSettingsStore((s) => s.clis);
  const ensureChannelsLoaded = useSettingsStore((s) => s.ensureChannelsLoaded);
  const openSettingsModal = useSettingsStore((s) => s.openModal);
  const runtime = useAssistantStore((s) => s.runtime);

  useEffect(() => {
    void ensureChannelsLoaded();
  }, [ensureChannelsLoaded]);

  const activeTarget = appSettings?.assistantTarget;
  const activeCliProtocol =
    activeTarget?.kind === "external-cli"
      ? clis.find((c) => c.id === activeTarget.cliInstanceId)?.protocol ?? runtime?.activeCliProtocol
      : runtime?.activeCliProtocol;
  const safety = getChannelSafetyBadge(activeTarget ?? runtime, activeCliProtocol);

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
      className={`ns-right-sidebar ${overlay ? "is-overlay" : ""}`}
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
        <button
          type="button"
          className="ns-icon-btn"
          onClick={() => void openSettingsModal("providers")}
          title="打开模型与助手设置中心"
          aria-label="打开模型与助手设置中心"
        >
          <Settings2 size={14} />
        </button>
      </div>

      <div
        className={`ns-asst-safety-strip ${safety.tier === "external-cli" ? "is-warning" : "is-strict"}`}
        title={safety.detail}
      >
        {safety.tier === "external-cli" ? <AlertTriangle size={11} /> : <ShieldCheck size={11} />}
        <span className="ns-ellipsis">{safety.badgeLabel}</span>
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

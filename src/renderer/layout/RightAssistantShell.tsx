import { useEffect } from "react";
import { AlertTriangle, BookText, FileClock, Settings2, ShieldCheck, Sparkles } from "lucide-react";
import { AGENTS_FILENAME, CREATION_LOG_FILENAME } from "../../shared/brand";
import { getChannelSafetyBadge } from "../../shared/types";
import { AssistantWorkspace } from "../assistant/AssistantWorkspace";
import { useAssistantStore } from "../stores/assistant-store";
import { useSettingsStore } from "../stores/settings-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import { openWorkspaceTab } from "./dockview-bridge";
import { useSidebarResize } from "./useSidebarResize";

export interface RightAssistantShellProps {
  overlay?: boolean;
  collapsed?: boolean;
}

export function RightAssistantShell({
  overlay = false,
  collapsed = false
}: RightAssistantShellProps) {
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const rightSidebarWidth = useWorkspaceStore((s) => s.rightSidebarWidth);
  const setRightSidebarWidth = useWorkspaceStore((s) => s.setRightSidebarWidth);
  const setRightSidebarOpen = useWorkspaceStore((s) => s.setRightSidebarOpen);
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

  const { isResizing, handlePointerDown: handleResizePointerDown } = useSidebarResize({
    side: "right",
    width: rightSidebarWidth,
    setWidth: setRightSidebarWidth,
    onAutoCollapse: () => setRightSidebarOpen(false)
  });

  const activeBook = snapshot?.books.find((b) => b.id === activeBookId) ?? snapshot?.books[0] ?? null;

  const openBookDoc = (filename: string) => {
    if (!snapshot || !activeBook) return;
    const relPath = snapshot.mode === "single-book" ? filename : `${activeBook.id}/${filename}`;
    void openWorkspaceTab(relPath);
  };

  return (
    <aside
      className={[
        "ns-right-sidebar",
        overlay ? "is-overlay" : "",
        collapsed ? "is-collapsed" : "",
        isResizing ? "is-resizing" : ""
      ]
        .filter(Boolean)
        .join(" ")}
      style={collapsed ? undefined : { width: `${rightSidebarWidth}px` }}
      aria-hidden={collapsed || undefined}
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
          <span
            className={`ns-asst-safety-icon ${safety.tier === "external-cli" ? "is-warning" : "is-strict"}`}
            title={`${safety.badgeLabel}：${safety.detail}`}
            aria-label={safety.badgeLabel}
          >
            {safety.tier === "external-cli" ? (
              <AlertTriangle size={12} />
            ) : (
              <ShieldCheck size={12} />
            )}
          </span>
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

      {activeBook && (
        <div className="ns-asst-book-strip">
          <button
            type="button"
            className="ns-btn ns-btn-compact ns-btn-ghost"
            onClick={() => openBookDoc(AGENTS_FILENAME)}
          >
            <BookText size={12} />
            <span>本书记忆</span>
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

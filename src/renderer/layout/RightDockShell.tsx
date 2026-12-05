import {
  ArrowSquareOut,
  BookmarkSimple,
  BookOpenText,
  Books,
  CaretRight,
  ClockCounterClockwise,
  FileText,
  GearSix,
  ShieldCheck,
  Sparkle,
  Warning,
  X
} from "@phosphor-icons/react";
import { useEffect } from "react";
import { AGENTS_FILENAME, CREATION_LOG_FILENAME } from "../../shared/brand";
import { stripDocExtension } from "../../shared/doc-templates";
import { getChannelSafetyBadge } from "../../shared/types";
import { AssistantWorkspace } from "../assistant/AssistantWorkspace";
import { CardBoxPanel } from "../cards/CardBoxPanel";
import { NovelEditorPane } from "../editor/NovelEditorPane";
import { ForeshadowSidebarPanel } from "../features/foreshadow/ForeshadowSidebarPanel";
import { useAssistantStore } from "../stores/assistant-store";
import { useSettingsStore } from "../stores/settings-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import { openWorkspaceTab } from "./dockview-bridge";
import { SidebarKnowledgePanel } from "./SidebarKnowledgePanel";
import { SplitComparePane } from "./SplitComparePane";
import { useSidebarResize } from "./useSidebarResize";

export interface RightDockShellProps {
  overlay?: boolean;
  collapsed?: boolean;
  effectiveWidth?: number;
}

export function RightDockShell({
  overlay = false,
  collapsed = false,
  effectiveWidth
}: RightDockShellProps) {
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const rightRailTab = useWorkspaceStore((s) => s.rightRailTab);
  const dockedDocRelPath = useWorkspaceStore((s) => s.dockedDocRelPath);
  const dockedBufferLoaded = useWorkspaceStore((s) =>
    Boolean(s.dockedDocRelPath && s.openFiles[s.dockedDocRelPath])
  );
  const openFile = useWorkspaceStore((s) => s.openFile);
  const rightSidebarWidth = useWorkspaceStore((s) => s.rightSidebarWidth);
  const setRightSidebarWidth = useWorkspaceStore((s) => s.setRightSidebarWidth);
  const setRightSidebarOpen = useWorkspaceStore((s) => s.setRightSidebarOpen);
  const openEntityDocModal = useWorkspaceStore((s) => s.openEntityDocModal);
  const closeDockedDoc = useWorkspaceStore((s) => s.closeDockedDoc);

  const appSettings = useSettingsStore((s) => s.appSettings);
  const clis = useSettingsStore((s) => s.clis);
  const ensureChannelsLoaded = useSettingsStore((s) => s.ensureChannelsLoaded);
  const openSettingsModal = useSettingsStore((s) => s.openModal);
  const runtime = useAssistantStore((s) => s.runtime);

  useEffect(() => {
    void ensureChannelsLoaded();
  }, [ensureChannelsLoaded]);

  useEffect(() => {
    if (rightRailTab === "docked-doc" && dockedDocRelPath && !dockedBufferLoaded) {
      void openFile(dockedDocRelPath, false, { activate: false });
    }
  }, [rightRailTab, dockedDocRelPath, dockedBufferLoaded, openFile]);

  const activeTarget = appSettings?.assistantTarget;
  const activeCliProtocol =
    activeTarget?.kind === "external-cli"
      ? clis.find((c) => c.id === activeTarget.cliInstanceId)?.protocol ?? runtime?.activeCliProtocol
      : runtime?.activeCliProtocol;
  const safety = getChannelSafetyBadge(activeTarget ?? runtime, activeCliProtocol);

  const renderedWidth = effectiveWidth ?? rightSidebarWidth;
  const { isResizing, handlePointerDown: handleResizePointerDown } = useSidebarResize({
    side: "right",
    width: renderedWidth,
    setWidth: setRightSidebarWidth,
    onAutoCollapse: () => setRightSidebarOpen(false)
  });

  const activeBook = snapshot?.books.find((b) => b.id === activeBookId) ?? snapshot?.books[0] ?? null;

  const openBookDoc = (filename: string) => {
    if (!snapshot || !activeBook) return;
    const relPath = snapshot.mode === "single-book" ? filename : `${activeBook.id}/${filename}`;
    void openWorkspaceTab(relPath);
  };

  const effectiveTab = rightRailTab === "docked-doc" && !dockedDocRelPath ? "assistant" : rightRailTab;
  const dockedTitle = dockedDocRelPath
    ? stripDocExtension(dockedDocRelPath.split("/").pop() ?? dockedDocRelPath)
    : "";

  const handlePopoutDockedToModal = () => {
    if (!dockedDocRelPath) return;
    const target = dockedDocRelPath;
    closeDockedDoc();
    openEntityDocModal(target);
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
      style={collapsed ? undefined : { width: `${renderedWidth}px` }}
      aria-hidden={collapsed || undefined}
      aria-label="右侧多功能工作区"
    >
      <div
        className="ns-sash-vertical is-left"
        onPointerDown={handleResizePointerDown}
        title="左右拖拽调节右侧栏宽度"
      >
        <button
          type="button"
          className="ns-sash-collapse-btn is-right-sash"
          aria-label="收起右侧辅助栏"
          title="收起右侧辅助栏"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            setRightSidebarOpen(false);
          }}
        >
          <CaretRight size={11} weight="bold" aria-hidden="true" />
        </button>
      </div>

      {effectiveTab === "assistant" && (
        <>
          <div className="ns-pane-header">
            <div className="ns-pane-title">
              <Sparkle size={15} weight="duotone" style={{ color: "var(--accent-primary)" }} />
              <span>创作助手</span>
              <span
                className={`ns-asst-safety-icon ${safety.tier === "external-cli" ? "is-warning" : "is-strict"}`}
                title={`${safety.badgeLabel}：${safety.detail}`}
                aria-label={safety.badgeLabel}
              >
                {safety.tier === "external-cli" ? (
                  <Warning size={13} />
                ) : (
                  <ShieldCheck size={13} />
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
              <GearSix size={15} />
            </button>
          </div>

          {activeBook && (
            <div className="ns-asst-book-strip">
              <button
                type="button"
                className="ns-btn ns-btn-compact ns-btn-ghost"
                onClick={() => openBookDoc(AGENTS_FILENAME)}
              >
                <BookOpenText size={13} />
                <span>本书记忆</span>
              </button>
              <button
                type="button"
                className="ns-btn ns-btn-compact ns-btn-ghost"
                onClick={() => openBookDoc(CREATION_LOG_FILENAME)}
              >
                <ClockCounterClockwise size={13} />
                <span>创作日志</span>
              </button>
            </div>
          )}

          <AssistantWorkspace activeBook={activeBook} />
        </>
      )}

      {effectiveTab === "cards" && (
        <CardBoxPanel activeBook={activeBook} snapshot={snapshot} />
      )}

      {effectiveTab === "compare" && (
        <SplitComparePane activeBook={activeBook} snapshot={snapshot} />
      )}

      {effectiveTab === "kb" && (
        <>
          <div className="ns-pane-header">
            <div className="ns-pane-title">
              <Books size={15} weight="duotone" style={{ color: "var(--accent-primary)" }} />
              <span>参考书架</span>
            </div>
            <button
              type="button"
              className="ns-icon-btn"
              onClick={() => setRightSidebarOpen(false)}
              title="收起右侧栏"
              aria-label="收起右侧栏"
            >
              <X size={14} />
            </button>
          </div>
          <div className="ns-right-dock-panel-body">
            <SidebarKnowledgePanel />
          </div>
        </>
      )}

      {effectiveTab === "foreshadow" && (
        <>
          <div className="ns-pane-header">
            <div className="ns-pane-title">
              <BookmarkSimple size={15} weight="duotone" style={{ color: "var(--accent-primary)" }} />
              <span>伏笔台账</span>
            </div>
            <button
              type="button"
              className="ns-icon-btn"
              onClick={() => setRightSidebarOpen(false)}
              title="收起右侧栏"
              aria-label="收起右侧栏"
            >
              <X size={14} />
            </button>
          </div>
          <div className="ns-right-dock-panel-body">
            <ForeshadowSidebarPanel />
          </div>
        </>
      )}

      {effectiveTab === "docked-doc" && dockedDocRelPath && (
        <>
          <div className="ns-pane-header">
            <div className="ns-pane-title ns-ellipsis">
              <FileText size={15} style={{ color: "var(--accent-primary)", flexShrink: 0 }} />
              <span className="ns-ellipsis" title={stripDocExtension(dockedDocRelPath)}>
                {dockedTitle}
              </span>
            </div>
            <div className="ns-docked-doc-actions">
              <button
                type="button"
                className="ns-btn ns-btn-compact"
                onClick={handlePopoutDockedToModal}
                title="恢复居中大弹窗查看与编辑"
              >
                <ArrowSquareOut size={13} />
                <span>弹出窗口</span>
              </button>
              <button
                type="button"
                className="ns-icon-btn"
                onClick={closeDockedDoc}
                title="关闭侧栏停靠资料"
                aria-label="关闭侧栏停靠资料"
              >
                <X size={14} />
              </button>
            </div>
          </div>
          <div className="ns-right-dock-editor-host">
            <NovelEditorPane relPath={dockedDocRelPath} isSecondary />
          </div>
        </>
      )}
    </aside>
  );
}

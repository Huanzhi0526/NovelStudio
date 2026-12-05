import { ArrowsClockwise, MagnifyingGlass, WarningCircle, X } from "@phosphor-icons/react";
import { lazy, Suspense, useEffect, useRef } from "react";
import { FloatingStickyCards } from "../cards/FloatingStickyCards";
import { BookshelfHomeView } from "../home/BookshelfHomeView";
import { useEditorPrefsStore } from "../stores/editor-prefs-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import { BottomBoardDrawer } from "./BottomBoardDrawer";
import { FocusModeHud } from "./FocusModeHud";
import { RightUtilityRail } from "./RightUtilityRail";
import { SidebarFilesTree } from "./SidebarFilesTree";
import { SidebarSearchPanel } from "./SidebarSearchPanel";
import { TopHeaderBar } from "./TopHeaderBar";
import { useLayoutBudget } from "./useLayoutBudget";
import { useSidebarResize } from "./useSidebarResize";
import {
  useActiveBookContextSync,
  useWorkbenchGlobalShortcuts,
  useWorkbenchIpcSubscriptions,
  useWorkbenchSessionPersistence
} from "./useWorkbenchEffects";
import { WorkbenchModalsHost } from "./WorkbenchModalsHost";

const DockviewWorkspace = lazy(() =>
  import("./DockviewWorkspace").then((m) => ({ default: m.DockviewWorkspace }))
);
const RightDockShell = lazy(() =>
  import("./RightDockShell").then((m) => ({ default: m.RightDockShell }))
);

export function WorkbenchShell() {
  const theme = useWorkspaceStore((s) => s.theme);
  const viewMode = useWorkspaceStore((s) => s.viewMode);
  const searchQuery = useWorkspaceStore((s) => s.searchQuery);
  const setSearchQuery = useWorkspaceStore((s) => s.setSearchQuery);
  const refreshWorkspace = useWorkspaceStore((s) => s.refreshWorkspace);
  const leftSidebarOpen = useWorkspaceStore((s) => s.leftSidebarOpen);
  const leftSidebarWidth = useWorkspaceStore((s) => s.leftSidebarWidth);
  const rightSidebarOpen = useWorkspaceStore((s) => s.rightSidebarOpen);
  const rightSidebarWidth = useWorkspaceStore((s) => s.rightSidebarWidth);
  const focusMode = useWorkspaceStore((s) => s.focusMode);
  const errorMessage = useWorkspaceStore((s) => s.errorMessage);
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const expansionPrefs = useWorkspaceStore((s) => s.settings?.expansionPrefs);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const quittingLocked = useWorkspaceStore((s) => s.quittingLocked);
  const setSidebarTab = useWorkspaceStore((s) => s.setSidebarTab);
  const setLeftSidebarOpen = useWorkspaceStore((s) => s.setLeftSidebarOpen);
  const setLeftSidebarWidth = useWorkspaceStore((s) => s.setLeftSidebarWidth);
  const clearError = useWorkspaceStore((s) => s.clearError);
  const syncFromAppSettings = useEditorPrefsStore((s) => s.syncFromAppSettings);

  const mainAreaRef = useRef<HTMLDivElement | null>(null);
  const sidebarSearchInputRef = useRef<HTMLInputElement | null>(null);

  const { isResizing: isLeftResizing, handlePointerDown: handleLeftResizePointerDown } =
    useSidebarResize({
      side: "left",
      width: leftSidebarWidth,
      setWidth: setLeftSidebarWidth,
      onAutoCollapse: () => setLeftSidebarOpen(false)
    });

  const layoutBudget = useLayoutBudget({
    containerRef: mainAreaRef,
    leftWidth: leftSidebarWidth,
    rightWidth: rightSidebarWidth,
    leftOpen: leftSidebarOpen,
    rightOpen: rightSidebarOpen,
    mountKey: Boolean(snapshot)
  });

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  useEffect(() => {
    if (expansionPrefs) {
      syncFromAppSettings(expansionPrefs);
    }
  }, [expansionPrefs, syncFromAppSettings]);

  const activeBook = snapshot?.books.find((b) => b.id === activeBookId) ?? snapshot?.books[0] ?? null;

  useActiveBookContextSync(activeBook?.id ?? null, activeBook?.bookRoot ?? null);
  useWorkbenchIpcSubscriptions();
  useWorkbenchSessionPersistence();
  useWorkbenchGlobalShortcuts(sidebarSearchInputRef);

  const isHomeView = viewMode === "home" || !snapshot;
  const showLeftSidebar = !focusMode && leftSidebarOpen && !layoutBudget.autoCollapsedLeft;
  const showRightSidebar = !focusMode && rightSidebarOpen;

  const platform: NodeJS.Platform =
    window.novelApi?.platform ??
    (typeof navigator !== "undefined" && navigator.platform.toLowerCase().includes("mac")
      ? "darwin"
      : typeof navigator !== "undefined" && navigator.platform.toLowerCase().includes("win")
        ? "win32"
        : "linux");

  return (
    <div
      className={`ns-workbench-root is-platform-${platform} ${focusMode && !isHomeView ? "is-focus-mode" : ""}`}
    >
      {(!focusMode || isHomeView) && <TopHeaderBar />}

      {errorMessage && (
        <div className="ns-error-banner" role="alert">
          <WarningCircle size={15} />
          <span>{errorMessage}</span>
          <button
            type="button"
            className="ns-icon-btn"
            aria-label="关闭错误提示"
            onClick={clearError}
          >
            <X size={13} />
          </button>
        </div>
      )}

      {isHomeView && (
        <div className="ns-home-stage">
          <BookshelfHomeView />
        </div>
      )}

      {snapshot && (
        <div
          ref={mainAreaRef}
          className={`ns-workbench-main ${isHomeView ? "is-hidden-for-home" : ""}`}
          aria-hidden={isHomeView || undefined}
        >
          {!focusMode && (
            <aside
              className={`ns-left-sidebar ${!showLeftSidebar ? "is-collapsed" : ""} ${isLeftResizing ? "is-resizing" : ""}`}
              style={showLeftSidebar ? { width: `${leftSidebarWidth}px` } : undefined}
              aria-hidden={!showLeftSidebar || undefined}
              aria-label="左侧作品目录与全书搜索"
            >
              <div className="ns-sidebar-search-header">
                <div className="ns-search-input-wrap ns-sidebar-inline-search">
                  <MagnifyingGlass size={13} className="ns-search-icon" />
                  <input
                    ref={sidebarSearchInputRef}
                    type="text"
                    className="ns-search-input"
                    placeholder="搜索本书…"
                    aria-label="搜索本书章节、大纲、人物与设定"
                    value={searchQuery}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSearchQuery(val);
                      setSidebarTab(val.trim() ? "search" : "files");
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Escape" && searchQuery) {
                        e.preventDefault();
                        setSearchQuery("");
                        setSidebarTab("files");
                      }
                    }}
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      className="ns-icon-btn ns-search-clear"
                      aria-label="清空本书搜索"
                      onClick={() => {
                        setSearchQuery("");
                        setSidebarTab("files");
                      }}
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  className="ns-icon-btn"
                  title="刷新本书目录"
                  aria-label="刷新本书目录"
                  onClick={() => void refreshWorkspace()}
                >
                  <ArrowsClockwise size={14} />
                </button>
              </div>

              <div className="ns-sidebar-content">
                {searchQuery.trim() ? (
                  <SidebarSearchPanel hideHeaderInput />
                ) : (
                  <SidebarFilesTree />
                )}
              </div>

              <div
                className="ns-sash-vertical is-right"
                onPointerDown={handleLeftResizePointerDown}
                title="左右拖拽调节左侧栏宽度"
              />
            </aside>
          )}

          <div className="ns-center-column">
            <div className="ns-center-editor-area">
              <Suspense fallback={<div className="ns-editor-empty">正在载入工作台…</div>}>
                <DockviewWorkspace />
              </Suspense>
              {!focusMode && !isHomeView && <FloatingStickyCards />}
            </div>
            {!focusMode && <BottomBoardDrawer />}
          </div>

          {!focusMode && (
            <>
              <Suspense fallback={null}>
                <RightDockShell
                  overlay={layoutBudget.rightOverlay}
                  collapsed={!showRightSidebar}
                  effectiveWidth={layoutBudget.effectiveRightWidth}
                />
              </Suspense>
              <RightUtilityRail />
            </>
          )}
        </div>
      )}

      {focusMode && !isHomeView && <FocusModeHud activeBook={activeBook} />}

      <WorkbenchModalsHost />

      {quittingLocked && (
        <div className="ns-quit-lock-overlay" role="status" aria-live="polite">
          <span>正在等待其他窗口确认退出…</span>
        </div>
      )}
    </div>
  );
}

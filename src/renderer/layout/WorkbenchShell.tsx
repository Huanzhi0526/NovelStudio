import {
  ArrowsClockwise,
  ArrowsInLineVertical,
  CaretLeft,
  CrosshairSimple,
  MagnifyingGlass,
  WarningCircle,
  X
} from "@phosphor-icons/react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { FloatingStickyCards } from "../cards/FloatingStickyCards";
import { BookshelfHomeView } from "../home/BookshelfHomeView";
import { useEditorPrefsStore } from "../stores/editor-prefs-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import { BottomBoardDrawer } from "./BottomBoardDrawer";
import { FocusModeHud } from "./FocusModeHud";
import { RightUtilityRail } from "./RightUtilityRail";
import { SidebarEdgeHandles } from "./SidebarEdgeHandles";
import { SidebarFilesTree, type SidebarFilesTreeHandle } from "./SidebarFilesTree";
import { SidebarSearchPanel } from "./SidebarSearchPanel";
import { TopHeaderBar } from "./TopHeaderBar";
import {
  MIN_EDITOR_BUDGET_PX,
  RIGHT_UTILITY_RAIL_PX,
  useLayoutBudget
} from "./useLayoutBudget";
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
  const activeRelPath = useWorkspaceStore((s) => s.activeRelPath);
  const expansionPrefs = useWorkspaceStore((s) => s.settings?.expansionPrefs);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const quittingLocked = useWorkspaceStore((s) => s.quittingLocked);
  const setSidebarTab = useWorkspaceStore((s) => s.setSidebarTab);
  const setLeftSidebarOpen = useWorkspaceStore((s) => s.setLeftSidebarOpen);
  const setLeftSidebarWidth = useWorkspaceStore((s) => s.setLeftSidebarWidth);
  const setRightSidebarOpen = useWorkspaceStore((s) => s.setRightSidebarOpen);
  const clearError = useWorkspaceStore((s) => s.clearError);
  const syncFromAppSettings = useEditorPrefsStore((s) => s.syncFromAppSettings);

  const mainAreaRef = useRef<HTMLDivElement | null>(null);
  const sidebarSearchInputRef = useRef<HTMLInputElement | null>(null);
  const filesTreeRef = useRef<SidebarFilesTreeHandle | null>(null);
  const pendingTreeActionRef = useRef<"reveal" | "collapse" | null>(null);
  const [forceLeftOverlay, setForceLeftOverlay] = useState(false);

  const { isResizing: isLeftResizing, handlePointerDown: handleLeftResizePointerDown } =
    useSidebarResize({
      side: "left",
      width: leftSidebarWidth,
      setWidth: setLeftSidebarWidth,
      onAutoCollapse: () => {
        setForceLeftOverlay(false);
        setLeftSidebarOpen(false);
      }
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

  useEffect(() => {
    if (!layoutBudget.autoCollapsedLeft && forceLeftOverlay) {
      setForceLeftOverlay(false);
    }
  }, [layoutBudget.autoCollapsedLeft, forceLeftOverlay]);

  useEffect(() => {
    if (searchQuery.trim() || !pendingTreeActionRef.current) return;
    const action = pendingTreeActionRef.current;
    pendingTreeActionRef.current = null;
    const rafId = requestAnimationFrame(() => {
      if (action === "reveal") filesTreeRef.current?.revealActiveFile();
      else filesTreeRef.current?.collapseAll();
    });
    return () => cancelAnimationFrame(rafId);
  }, [searchQuery]);

  const activeBook = snapshot?.books.find((b) => b.id === activeBookId) ?? snapshot?.books[0] ?? null;

  useActiveBookContextSync(
    activeBook?.id ?? null,
    activeBook?.bookRoot ?? null,
    activeBook?.title ?? null
  );
  useWorkbenchIpcSubscriptions();
  useWorkbenchSessionPersistence();
  useWorkbenchGlobalShortcuts(sidebarSearchInputRef);

  const isHomeView = viewMode === "home" || !snapshot;
  const leftOverlayActive = Boolean(
    forceLeftOverlay && layoutBudget.autoCollapsedLeft && leftSidebarOpen
  );
  const showLeftSidebar =
    !focusMode && leftSidebarOpen && (!layoutBudget.autoCollapsedLeft || leftOverlayActive);
  const showRightSidebar = !focusMode && rightSidebarOpen;

  const handleExpandLeftSidebar = () => {
    setLeftSidebarOpen(true);
    if (layoutBudget.autoCollapsedLeft) {
      if (rightSidebarOpen) {
        setRightSidebarOpen(false);
      }
      const mainWidth = mainAreaRef.current?.getBoundingClientRect().width ?? window.innerWidth;
      if (
        !rightSidebarOpen ||
        mainWidth < leftSidebarWidth + RIGHT_UTILITY_RAIL_PX + MIN_EDITOR_BUDGET_PX
      ) {
        setForceLeftOverlay(true);
      }
    }
  };

  const handleCollapseLeftSidebar = () => {
    setForceLeftOverlay(false);
    setLeftSidebarOpen(false);
  };

  const triggerTreeAction = (action: "reveal" | "collapse") => {
    if (searchQuery.trim()) {
      pendingTreeActionRef.current = action;
      setSearchQuery("");
      setSidebarTab("files");
      return;
    }
    if (action === "reveal") filesTreeRef.current?.revealActiveFile();
    else filesTreeRef.current?.collapseAll();
  };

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
              className={[
                "ns-left-sidebar",
                !showLeftSidebar ? "is-collapsed" : "",
                leftOverlayActive ? "is-overlay" : "",
                isLeftResizing ? "is-resizing" : ""
              ]
                .filter(Boolean)
                .join(" ")}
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
                <div className="ns-sidebar-header-actions">
                  <button
                    type="button"
                    className="ns-icon-btn"
                    title="定位当前文档"
                    aria-label="定位当前文档"
                    disabled={!activeRelPath}
                    onClick={() => triggerTreeAction("reveal")}
                  >
                    <CrosshairSimple size={14} />
                  </button>
                  <button
                    type="button"
                    className="ns-icon-btn"
                    title="一键全部折叠"
                    aria-label="一键全部折叠"
                    onClick={() => triggerTreeAction("collapse")}
                  >
                    <ArrowsInLineVertical size={14} />
                  </button>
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
              </div>

              <div className="ns-sidebar-content">
                {searchQuery.trim() ? (
                  <SidebarSearchPanel hideHeaderInput />
                ) : (
                  <SidebarFilesTree ref={filesTreeRef} />
                )}
              </div>

              <div
                className="ns-sash-vertical is-right"
                onPointerDown={handleLeftResizePointerDown}
                title="左右拖拽调节左侧栏宽度"
              >
                <button
                  type="button"
                  className="ns-sash-collapse-btn is-left-sash"
                  aria-label="收起左侧目录栏"
                  title="收起左侧目录栏"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleCollapseLeftSidebar();
                  }}
                >
                  <CaretLeft size={11} weight="bold" aria-hidden="true" />
                </button>
              </div>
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

          {!focusMode && !isHomeView && (
            <SidebarEdgeHandles
              showLeftSidebar={showLeftSidebar}
              showRightSidebar={showRightSidebar}
              onExpandLeft={handleExpandLeftSidebar}
              onExpandRight={() => setRightSidebarOpen(true)}
            />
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

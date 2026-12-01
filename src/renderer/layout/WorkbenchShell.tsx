import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { AlertCircle, Files, Minimize2, Search, X } from "lucide-react";
import { formatShortcut, matchGlobalWorkbenchShortcut } from "../../shared/shortcut-label";
import { EvidenceReaderModal } from "../assistant/EvidenceReaderModal";
import { ExportBookModal } from "../settings/ExportBookModal";
import { SettingsModal } from "../settings/SettingsModal";
import { useAssistantStore } from "../stores/assistant-store";
import { useBoardStore } from "../stores/board-store";
import { useEditorPrefsStore } from "../stores/editor-prefs-store";
import { useSettingsStore } from "../stores/settings-store";
import { useUpdaterStore } from "../stores/updater-store";
import { getActiveFileNetWords, useWorkspaceStore } from "../stores/workspace-store";
import { BottomBoardDrawer } from "./BottomBoardDrawer";
import { CommandPalette } from "./CommandPalette";
import { openWorkspaceTab } from "./dockview-bridge";
import { DockviewWorkspace } from "./DockviewWorkspace";
import { RightAssistantShell } from "./RightAssistantShell";
import { SidebarFilesTree } from "./SidebarFilesTree";
import { SidebarSearchPanel } from "./SidebarSearchPanel";
import { TopHeaderBar } from "./TopHeaderBar";
import { useLayoutBudget } from "./useLayoutBudget";
import { WorkspacePromptModal } from "./WorkspacePromptModal";

export function WorkbenchShell() {
  const theme = useWorkspaceStore((s) => s.theme);
  const sidebarTab = useWorkspaceStore((s) => s.sidebarTab);
  const leftSidebarOpen = useWorkspaceStore((s) => s.leftSidebarOpen);
  const leftSidebarWidth = useWorkspaceStore((s) => s.leftSidebarWidth);
  const rightSidebarOpen = useWorkspaceStore((s) => s.rightSidebarOpen);
  const rightSidebarWidth = useWorkspaceStore((s) => s.rightSidebarWidth);
  const focusMode = useWorkspaceStore((s) => s.focusMode);
  const errorMessage = useWorkspaceStore((s) => s.errorMessage);
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const settings = useWorkspaceStore((s) => s.settings);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const openFiles = useWorkspaceStore((s) => s.openFiles);
  const activeRelPath = useWorkspaceStore((s) => s.activeRelPath);

  const loadBookContextData = useEditorPrefsStore((s) => s.loadBookContextData);
  const syncFromAppSettings = useEditorPrefsStore((s) => s.syncFromAppSettings);
  const writingStatsById = useEditorPrefsStore((s) => s.writingStatsById);
  const expansionSyntax = useEditorPrefsStore((s) => s.expansionSyntax);
  const expansionPrefix = useEditorPrefsStore((s) => s.expansionPrefix);
  const initAssistantSubscription = useAssistantStore((s) => s.initSubscription);
  const loadBoard = useBoardStore((s) => s.loadBoard);
  const loadAutoOutline = useBoardStore((s) => s.loadAutoOutline);
  const initBoardSubscription = useBoardStore((s) => s.initBoardSubscription);
  const clearBoard = useBoardStore((s) => s.clearBoard);
  const initUpdaterSubscription = useUpdaterStore((s) => s.initSubscription);

  const init = useWorkspaceStore((s) => s.init);
  const applyThemeLocal = useWorkspaceStore((s) => s.applyThemeLocal);
  const handleWorkspaceChanged = useWorkspaceStore((s) => s.handleWorkspaceChanged);
  const setSidebarTab = useWorkspaceStore((s) => s.setSidebarTab);
  const setLeftSidebarWidth = useWorkspaceStore((s) => s.setLeftSidebarWidth);
  const toggleFocusMode = useWorkspaceStore((s) => s.toggleFocusMode);
  const toggleBottomDrawer = useWorkspaceStore((s) => s.toggleBottomDrawer);
  const setCommandPaletteOpen = useWorkspaceStore((s) => s.setCommandPaletteOpen);
  const saveFile = useWorkspaceStore((s) => s.saveFile);
  const clearError = useWorkspaceStore((s) => s.clearError);

  const mainAreaRef = useRef<HTMLDivElement | null>(null);
  const dragStartRef = useRef<{ x: number; width: number } | null>(null);
  const [focusEnterToast, setFocusEnterToast] = useState(false);

  const layoutBudget = useLayoutBudget({
    containerRef: mainAreaRef,
    leftWidth: leftSidebarWidth,
    rightWidth: rightSidebarWidth,
    leftOpen: leftSidebarOpen,
    rightOpen: rightSidebarOpen
  });

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  useEffect(() => {
    if (!focusMode) {
      setFocusEnterToast(false);
      return;
    }
    setFocusEnterToast(true);
    const timer = setTimeout(() => setFocusEnterToast(false), 2800);
    return () => clearTimeout(timer);
  }, [focusMode]);

  const activeBook = snapshot?.books.find((b) => b.id === activeBookId) ?? snapshot?.books[0] ?? null;
  const activeBookIdResolved = activeBook?.id ?? null;
  const activeBookRoot = activeBook?.bookRoot ?? null;

  useEffect(() => {
    if (!activeBookIdResolved || !activeBookRoot) {
      clearBoard();
      return;
    }
    void loadBookContextData(activeBookIdResolved, activeBookRoot);
    void loadBoard(activeBookIdResolved, activeBookRoot);
    void loadAutoOutline(activeBookIdResolved, activeBookRoot);
  }, [activeBookIdResolved, activeBookRoot, loadBookContextData, loadBoard, loadAutoOutline, clearBoard]);

  useEffect(() => {
    if (settings?.expansionPrefs) {
      syncFromAppSettings(settings.expansionPrefs);
    }
  }, [settings?.expansionPrefs, syncFromAppSettings]);

  useEffect(() => {
    void init();
    const unsubAsst = initAssistantSubscription();
    const unsubBoard = initBoardSubscription();
    const unsubUpdater = initUpdaterSubscription();
    const api = window.novelApi;
    if (!api) {
      return () => {
        unsubAsst();
        unsubBoard();
        unsubUpdater();
      };
    }

    const unsubWs = api.onWorkspaceChanged((events) => {
      void handleWorkspaceChanged(events);
      const wsState = useWorkspaceStore.getState();
      const curSnap = wsState.snapshot;
      const curBook = curSnap?.books.find((b) => b.id === wsState.activeBookId) ?? curSnap?.books[0];
      if (curBook) {
        void loadAutoOutline(curBook.id, curBook.bookRoot);
      }
    });
    const unsubTheme = api.onThemeChanged((nextTheme) => {
      applyThemeLocal(nextTheme);
    });
    const unsubOpenInMain = api.onOpenFileInMain((relPath) => {
      void openWorkspaceTab(relPath);
    });

    return () => {
      unsubAsst();
      unsubBoard();
      unsubUpdater();
      unsubWs();
      unsubTheme();
      unsubOpenInMain();
    };
  }, [
    init,
    initAssistantSubscription,
    initBoardSubscription,
    initUpdaterSubscription,
    handleWorkspaceChanged,
    applyThemeLocal,
    loadAutoOutline
  ]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const action = matchGlobalWorkbenchShortcut(e);
      if (!action) return;

      if (action === "command-palette") {
        e.preventDefault();
        const cur = useWorkspaceStore.getState().commandPaletteOpen;
        setCommandPaletteOpen(!cur);
        return;
      }
      if (action === "sidebar-search") {
        e.preventDefault();
        setSidebarTab("search");
        return;
      }
      if (action === "toggle-board") {
        e.preventDefault();
        toggleBottomDrawer();
        return;
      }
      if (action === "toggle-focus") {
        e.preventDefault();
        toggleFocusMode();
        return;
      }
      if (action === "save-active") {
        const active = useWorkspaceStore.getState().activeRelPath;
        if (active) {
          e.preventDefault();
          void saveFile(active);
        }
        return;
      }
      if (action === "escape") {
        const ws = useWorkspaceStore.getState();
        const settingsOpen = useSettingsStore.getState().modalOpen;
        const hasFloatingOverlay =
          Boolean(ws.commandPaletteOpen || ws.promptDialog || ws.exportModalOpen || ws.evidenceReaderTarget || settingsOpen) ||
          Boolean(document.querySelector("dialog[open], .ns-review-bar, .ns-hover-card, .ns-tm-drawer"));
        if (ws.focusMode && !hasFloatingOverlay) {
          e.preventDefault();
          toggleFocusMode();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [setCommandPaletteOpen, setSidebarTab, toggleBottomDrawer, toggleFocusMode, saveFile]);

  const handleLeftResizePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragStartRef.current = { x: e.clientX, width: leftSidebarWidth };
    const onMove = (ev: PointerEvent) => {
      if (!dragStartRef.current) return;
      const delta = ev.clientX - dragStartRef.current.x;
      setLeftSidebarWidth(dragStartRef.current.width + delta);
    };
    const onUp = () => {
      dragStartRef.current = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const showLeftSidebar = !focusMode && leftSidebarOpen && !layoutBudget.autoCollapsedLeft;
  const activeBookStats = activeBook ? writingStatsById[activeBook.id] : undefined;
  const activeWords = getActiveFileNetWords(
    { openFiles, activeRelPath },
    { syntax: expansionSyntax, prefix: expansionPrefix }
  );
  const focusShortcutHint = `${formatShortcut("F11")} / ${formatShortcut("Mod+Shift+Enter")}`;

  return (
    <div className={`ns-workbench-root ${focusMode ? "is-focus-mode" : ""}`}>
      {!focusMode && <TopHeaderBar />}

      {errorMessage && (
        <div className="ns-error-banner" role="alert">
          <AlertCircle size={14} />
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

      <div ref={mainAreaRef} className="ns-workbench-main">
        {showLeftSidebar && (
          <aside
            className="ns-left-sidebar"
            style={{ width: `${leftSidebarWidth}px` }}
            aria-label="左侧作品目录与全书搜索"
          >
            <div className="ns-sidebar-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={sidebarTab === "files"}
                className={`ns-sidebar-tab ${sidebarTab === "files" ? "is-active" : ""}`}
                onClick={() => setSidebarTab("files")}
              >
                <Files size={13} />
                <span>目录树</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={sidebarTab === "search"}
                className={`ns-sidebar-tab ${sidebarTab === "search" ? "is-active" : ""}`}
                onClick={() => setSidebarTab("search")}
              >
                <Search size={13} />
                <span>全书搜索</span>
              </button>
            </div>

            <div className="ns-sidebar-content">
              {sidebarTab === "files" ? <SidebarFilesTree /> : <SidebarSearchPanel />}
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
            <DockviewWorkspace />
          </div>
          {!focusMode && <BottomBoardDrawer />}
        </div>

        {!focusMode && rightSidebarOpen && (
          <RightAssistantShell overlay={layoutBudget.rightOverlay} />
        )}
      </div>

      {focusMode && (
        <>
          {focusEnterToast && (
            <div className="ns-focus-enter-toast" role="status">
              专注模式 · 按 Esc 或 {formatShortcut("F11")} 退出
            </div>
          )}
          <button
            type="button"
            className="ns-exit-focus-pill"
            onClick={toggleFocusMode}
            title={`退出专注模式 (${focusShortcutHint})`}
          >
            <Minimize2 size={13} />
            <span>退出专注模式</span>
          </button>
          {(activeRelPath || activeBookStats) && (
            <div className="ns-focus-wordcount" aria-live="polite">
              {activeRelPath && <span>本章 {activeWords.toLocaleString("zh-CN")} 字</span>}
              {activeRelPath && activeBookStats && <span> · </span>}
              {activeBookStats && (
                <span>
                  今日 +{activeBookStats.todayDelta.toLocaleString("zh-CN")} /{" "}
                  {activeBookStats.dailyWordGoal.toLocaleString("zh-CN")}
                </span>
              )}
            </div>
          )}
        </>
      )}

      <CommandPalette />
      <WorkspacePromptModal />
      <SettingsModal />
      <EvidenceReaderModal />
      <ExportBookModal />
    </div>
  );
}

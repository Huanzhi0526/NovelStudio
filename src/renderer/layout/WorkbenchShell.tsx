import { useEffect, useRef, useState } from "react";
import { AlertCircle, Bookmark, Files, Library, Minimize2, Search, X } from "lucide-react";
import { formatShortcut, matchGlobalWorkbenchShortcut } from "../../shared/shortcut-label";
import { EvidenceReaderModal } from "../assistant/EvidenceReaderModal";
import { KbReaderModal } from "../assistant/KbReaderModal";
import { ExportBookModal } from "../settings/ExportBookModal";
import { SettingsModal } from "../settings/SettingsModal";
import { useAssistantStore } from "../stores/assistant-store";
import { useBoardStore } from "../stores/board-store";
import { useEditorPrefsStore } from "../stores/editor-prefs-store";
import { ForeshadowSidebarPanel } from "../features/foreshadow/ForeshadowSidebarPanel";
import { useForeshadowStore } from "../features/foreshadow/foreshadow-store";
import { useSettingsStore } from "../stores/settings-store";
import { useUpdaterStore } from "../stores/updater-store";
import { getActiveFileNetWords, useWorkspaceStore } from "../stores/workspace-store";
import { buildUnsavedFilesList } from "../stores/workspace-session-ops";
import { BottomBoardDrawer } from "./BottomBoardDrawer";
import { CommandPalette } from "./CommandPalette";
import { CreateDocumentModal } from "./CreateDocumentModal";
import { openWorkspaceTab } from "./dockview-bridge";
import { DockviewWorkspace } from "./DockviewWorkspace";
import { DraftRecoveryModal } from "./DraftRecoveryModal";
import { RightAssistantShell } from "./RightAssistantShell";
import { SidebarFilesTree } from "./SidebarFilesTree";
import { SidebarKnowledgePanel } from "./SidebarKnowledgePanel";
import { SidebarSearchPanel } from "./SidebarSearchPanel";
import { TopHeaderBar } from "./TopHeaderBar";
import { UnsavedChangesModal } from "./UnsavedChangesModal";
import { useLayoutBudget } from "./useLayoutBudget";
import { useSidebarResize } from "./useSidebarResize";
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
  const viewStates = useWorkspaceStore((s) => s.viewStates);
  const restoringSession = useWorkspaceStore((s) => s.restoringSession);
  const quittingLocked = useWorkspaceStore((s) => s.quittingLocked);
  const saveWorkspaceSessionNow = useWorkspaceStore((s) => s.saveWorkspaceSessionNow);
  const setUnsavedModal = useWorkspaceStore((s) => s.setUnsavedModal);
  const setQuittingLocked = useWorkspaceStore((s) => s.setQuittingLocked);

  const loadBookContextData = useEditorPrefsStore((s) => s.loadBookContextData);
  const syncFromAppSettings = useEditorPrefsStore((s) => s.syncFromAppSettings);
  const writingStatsById = useEditorPrefsStore((s) => s.writingStatsById);
  const expansionSyntax = useEditorPrefsStore((s) => s.expansionSyntax);
  const expansionPrefix = useEditorPrefsStore((s) => s.expansionPrefix);
  const initAssistantSubscription = useAssistantStore((s) => s.initSubscription);
  const loadBoard = useBoardStore((s) => s.loadBoard);
  const loadOutlinePresetData = useBoardStore((s) => s.loadOutlinePresetData);
  const initBoardSubscription = useBoardStore((s) => s.initBoardSubscription);
  const clearBoard = useBoardStore((s) => s.clearBoard);
  const loadForeshadows = useForeshadowStore((s) => s.loadForeshadows);
  const initForeshadowSubscription = useForeshadowStore((s) => s.initSubscription);
  const clearForeshadows = useForeshadowStore((s) => s.clearForeshadows);
  const initUpdaterSubscription = useUpdaterStore((s) => s.initSubscription);

  const init = useWorkspaceStore((s) => s.init);
  const applyThemeLocal = useWorkspaceStore((s) => s.applyThemeLocal);
  const handleWorkspaceChanged = useWorkspaceStore((s) => s.handleWorkspaceChanged);
  const setSidebarTab = useWorkspaceStore((s) => s.setSidebarTab);
  const setLeftSidebarOpen = useWorkspaceStore((s) => s.setLeftSidebarOpen);
  const setLeftSidebarWidth = useWorkspaceStore((s) => s.setLeftSidebarWidth);
  const toggleFocusMode = useWorkspaceStore((s) => s.toggleFocusMode);
  const toggleBottomDrawer = useWorkspaceStore((s) => s.toggleBottomDrawer);
  const setCommandPaletteOpen = useWorkspaceStore((s) => s.setCommandPaletteOpen);
  const saveFile = useWorkspaceStore((s) => s.saveFile);
  const clearError = useWorkspaceStore((s) => s.clearError);

  const mainAreaRef = useRef<HTMLDivElement | null>(null);
  const [focusEnterToast, setFocusEnterToast] = useState(false);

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
      clearForeshadows();
      return;
    }
    void loadBookContextData(activeBookIdResolved, activeBookRoot);
    void loadBoard(activeBookIdResolved, activeBookRoot);
    void loadForeshadows(activeBookIdResolved, activeBookRoot);
  }, [
    activeBookIdResolved,
    activeBookRoot,
    loadBookContextData,
    loadBoard,
    clearBoard,
    loadForeshadows,
    clearForeshadows
  ]);

  useEffect(() => {
    if (settings?.expansionPrefs) {
      syncFromAppSettings(settings.expansionPrefs);
    }
  }, [settings?.expansionPrefs, syncFromAppSettings]);

  useEffect(() => {
    void init();
    const unsubAsst = initAssistantSubscription();
    const unsubBoard = initBoardSubscription();
    const unsubForeshadow = initForeshadowSubscription();
    const unsubUpdater = initUpdaterSubscription();
    const api = window.novelApi;
    if (!api) {
      return () => {
        unsubAsst();
        unsubBoard();
        unsubForeshadow();
        unsubUpdater();
      };
    }

    const unsubWs = api.onWorkspaceChanged((events) => {
      void handleWorkspaceChanged(events);
      const wsState = useWorkspaceStore.getState();
      const curSnap = wsState.snapshot;
      const curBook = curSnap?.books.find((b) => b.id === wsState.activeBookId) ?? curSnap?.books[0];
      if (curBook) {
        void loadOutlinePresetData(curBook.id, curBook.bookRoot);
      }
    });
    const unsubTheme = api.onThemeChanged((nextTheme) => {
      applyThemeLocal(nextTheme);
    });
    const unsubOpenInMain = api.onOpenFileInMain((relPath) => {
      void openWorkspaceTab(relPath);
    });
    const unsubCloseCheck = api.onWindowCloseCheck((payload) => {
      void api.window.ackCloseCheck({ requestId: payload.requestId });
      const ws = useWorkspaceStore.getState();
      if (ws.unsavedModal) {
        void api.window.confirmClose({
          requestId: payload.requestId,
          allow: false
        });
        return;
      }
      const dirtyFiles = buildUnsavedFilesList(ws);
      if (dirtyFiles.length === 0) {
        if (payload.reason === "quit") {
          setQuittingLocked(true);
        }
        void ws.saveWorkspaceSessionNow().finally(() => {
          void api.window.confirmClose({
            requestId: payload.requestId,
            allow: true
          });
        });
        return;
      }
      const isQuit = payload.reason === "quit";
      setUnsavedModal({
        title: isQuit ? "退出前保存未保存修改" : "关闭窗口前保存未保存修改",
        message:
          dirtyFiles.length === 1
            ? `「${dirtyFiles[0].name}」尚有未保存的修改。`
            : `以下 ${dirtyFiles.length} 个文档尚有未保存的修改：`,
        saveLabel: isQuit ? "保存全部并退出" : "保存全部并关闭",
        discardLabel: isQuit ? "放弃修改并退出" : "放弃修改并关闭",
        files: dirtyFiles,
        action: { kind: "close-window", reason: payload.reason, requestId: payload.requestId },
        error: null
      });
    });
    const unsubQuitCancelled = api.onQuitCancelled(() => {
      setQuittingLocked(false);
    });

    return () => {
      unsubAsst();
      unsubBoard();
      unsubForeshadow();
      unsubUpdater();
      unsubWs();
      unsubTheme();
      unsubOpenInMain();
      unsubCloseCheck();
      unsubQuitCancelled();
    };
  }, [
    init,
    initAssistantSubscription,
    initBoardSubscription,
    initForeshadowSubscription,
    initUpdaterSubscription,
    handleWorkspaceChanged,
    applyThemeLocal,
    loadOutlinePresetData,
    setUnsavedModal,
    setQuittingLocked
  ]);

  const openFilesKey = Object.keys(openFiles).join("\0");
  useEffect(() => {
    if (!snapshot?.workspaceRoot || restoringSession) return;
    const timer = setTimeout(() => {
      void saveWorkspaceSessionNow();
    }, 700);
    return () => clearTimeout(timer);
  }, [
    snapshot?.workspaceRoot,
    activeBookId,
    activeRelPath,
    openFilesKey,
    viewStates,
    restoringSession,
    saveWorkspaceSessionNow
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
      if (action === "sidebar-kb") {
        e.preventDefault();
        setSidebarTab("kb");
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
          Boolean(
            ws.commandPaletteOpen ||
              ws.promptDialog ||
              ws.exportModalOpen ||
              ws.evidenceReaderTarget ||
              ws.kbReaderTarget ||
              settingsOpen
          ) ||
          Boolean(
            document.querySelector(
              "dialog[open], .ns-review-bar, .ns-hover-card, .ns-tm-drawer, .ns-floating-bar, .ns-editor-context-menu, .ns-foreshadow-popover"
            )
          );
        if (ws.focusMode && !hasFloatingOverlay) {
          e.preventDefault();
          toggleFocusMode();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [setCommandPaletteOpen, setSidebarTab, toggleBottomDrawer, toggleFocusMode, saveFile]);

  const showLeftSidebar = !focusMode && leftSidebarOpen && !layoutBudget.autoCollapsedLeft;
  const showRightSidebar = !focusMode && rightSidebarOpen;
  const activeBookStats = activeBook ? writingStatsById[activeBook.id] : undefined;
  const activeWords = getActiveFileNetWords(
    { openFiles, activeRelPath },
    { syntax: expansionSyntax, prefix: expansionPrefix }
  );
  const focusShortcutHint = `${formatShortcut("F11")} / ${formatShortcut("Mod+Shift+Enter")}`;

  const platform: NodeJS.Platform =
    window.novelApi?.platform ??
    (typeof navigator !== "undefined" && navigator.platform.toLowerCase().includes("mac")
      ? "darwin"
      : typeof navigator !== "undefined" && navigator.platform.toLowerCase().includes("win")
        ? "win32"
        : "linux");

  return (
    <div className={`ns-workbench-root is-platform-${platform} ${focusMode ? "is-focus-mode" : ""}`}>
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
        {!focusMode && (
          <aside
            className={`ns-left-sidebar ${!showLeftSidebar ? "is-collapsed" : ""} ${isLeftResizing ? "is-resizing" : ""}`}
            style={showLeftSidebar ? { width: `${leftSidebarWidth}px` } : undefined}
            aria-hidden={!showLeftSidebar || undefined}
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
                <span>目录</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={sidebarTab === "search"}
                className={`ns-sidebar-tab ${sidebarTab === "search" ? "is-active" : ""}`}
                onClick={() => setSidebarTab("search")}
              >
                <Search size={13} />
                <span>搜索</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={sidebarTab === "kb"}
                className={`ns-sidebar-tab ${sidebarTab === "kb" ? "is-active" : ""}`}
                onClick={() => setSidebarTab("kb")}
              >
                <Library size={13} />
                <span>知识库</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={sidebarTab === "foreshadow"}
                className={`ns-sidebar-tab ${sidebarTab === "foreshadow" ? "is-active" : ""}`}
                onClick={() => setSidebarTab("foreshadow")}
              >
                <Bookmark size={13} />
                <span>伏笔</span>
              </button>
            </div>

            <div className="ns-sidebar-content">
              {sidebarTab === "files" ? (
                <SidebarFilesTree />
              ) : sidebarTab === "search" ? (
                <SidebarSearchPanel />
              ) : sidebarTab === "kb" ? (
                <SidebarKnowledgePanel />
              ) : (
                <ForeshadowSidebarPanel />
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
            <DockviewWorkspace />
          </div>
          {!focusMode && <BottomBoardDrawer />}
        </div>

        {!focusMode && (
          <RightAssistantShell
            overlay={layoutBudget.rightOverlay}
            collapsed={!showRightSidebar}
          />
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
      <CreateDocumentModal />
      <UnsavedChangesModal />
      <DraftRecoveryModal />
      <SettingsModal />
      <EvidenceReaderModal />
      <KbReaderModal />
      <ExportBookModal />

      {quittingLocked && (
        <div className="ns-quit-lock-overlay" role="status" aria-live="polite">
          <span>正在等待其他窗口确认退出…</span>
        </div>
      )}
    </div>
  );
}

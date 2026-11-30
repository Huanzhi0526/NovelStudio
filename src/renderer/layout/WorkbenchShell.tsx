import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { AlertCircle, Files, Minimize2, Search, X } from "lucide-react";
import { EvidenceReaderModal } from "../assistant/EvidenceReaderModal";
import { ExportBookModal } from "../settings/ExportBookModal";
import { SettingsModal } from "../settings/SettingsModal";
import { useAssistantStore } from "../stores/assistant-store";
import { useBoardStore } from "../stores/board-store";
import { useEditorPrefsStore } from "../stores/editor-prefs-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import { BottomBoardDrawer } from "./BottomBoardDrawer";
import { CommandPalette } from "./CommandPalette";
import { openWorkspaceTab } from "./dockview-bridge";
import { DockviewWorkspace } from "./DockviewWorkspace";
import { RightAssistantShell } from "./RightAssistantShell";
import { SidebarFilesTree } from "./SidebarFilesTree";
import { SidebarSearchPanel } from "./SidebarSearchPanel";
import { TopHeaderBar } from "./TopHeaderBar";
import { WorkspacePromptModal } from "./WorkspacePromptModal";

export function WorkbenchShell() {
  const theme = useWorkspaceStore((s) => s.theme);
  const sidebarTab = useWorkspaceStore((s) => s.sidebarTab);
  const leftSidebarOpen = useWorkspaceStore((s) => s.leftSidebarOpen);
  const leftSidebarWidth = useWorkspaceStore((s) => s.leftSidebarWidth);
  const rightSidebarOpen = useWorkspaceStore((s) => s.rightSidebarOpen);
  const focusMode = useWorkspaceStore((s) => s.focusMode);
  const errorMessage = useWorkspaceStore((s) => s.errorMessage);
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const settings = useWorkspaceStore((s) => s.settings);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const loadBookContextData = useEditorPrefsStore((s) => s.loadBookContextData);
  const syncFromAppSettings = useEditorPrefsStore((s) => s.syncFromAppSettings);
  const initAssistantSubscription = useAssistantStore((s) => s.initSubscription);
  const loadBoard = useBoardStore((s) => s.loadBoard);
  const loadAutoOutline = useBoardStore((s) => s.loadAutoOutline);
  const initBoardSubscription = useBoardStore((s) => s.initBoardSubscription);
  const clearBoard = useBoardStore((s) => s.clearBoard);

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

  const dragStartRef = useRef<{ x: number; width: number } | null>(null);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  useEffect(() => {
    if (!snapshot) {
      clearBoard();
      return;
    }
    const book = snapshot.books.find((b) => b.id === activeBookId) ?? snapshot.books[0];
    if (book) {
      void loadBookContextData(book.id, book.bookRoot);
      void loadBoard(book.id, book.bookRoot);
      void loadAutoOutline(book.id, book.bookRoot);
    } else {
      clearBoard();
    }
  }, [snapshot, activeBookId, loadBookContextData, loadBoard, loadAutoOutline, clearBoard]);

  useEffect(() => {
    if (settings?.expansionPrefs) {
      syncFromAppSettings(settings.expansionPrefs);
    }
  }, [settings?.expansionPrefs, syncFromAppSettings]);

  useEffect(() => {
    void init();
    const unsubAsst = initAssistantSubscription();
    const unsubBoard = initBoardSubscription();
    const api = window.novelApi;
    if (!api) {
      return () => {
        unsubAsst();
        unsubBoard();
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
      unsubWs();
      unsubTheme();
      unsubOpenInMain();
    };
  }, [init, initAssistantSubscription, initBoardSubscription, handleWorkspaceChanged, applyThemeLocal]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const lower = e.key.toLowerCase();

      if (mod && !e.shiftKey && lower === "p") {
        e.preventDefault();
        const cur = useWorkspaceStore.getState().commandPaletteOpen;
        setCommandPaletteOpen(!cur);
        return;
      }
      if (mod && e.shiftKey && lower === "f") {
        e.preventDefault();
        setSidebarTab("search");
        return;
      }
      if (e.altKey && !mod && lower === "b") {
        e.preventDefault();
        toggleBottomDrawer();
        return;
      }
      if (e.key === "F11" || (mod && e.shiftKey && lower === "z")) {
        e.preventDefault();
        toggleFocusMode();
        return;
      }
      if (mod && !e.shiftKey && lower === "s") {
        const active = useWorkspaceStore.getState().activeRelPath;
        if (active) {
          e.preventDefault();
          void saveFile(active);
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

      <div className="ns-workbench-main">
        {!focusMode && leftSidebarOpen && (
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

        {!focusMode && rightSidebarOpen && <RightAssistantShell />}
      </div>

      {focusMode && (
        <button
          type="button"
          className="ns-exit-focus-pill"
          onClick={toggleFocusMode}
          title="退出专注模式 (F11 / Ctrl+Shift+Z)"
        >
          <Minimize2 size={13} />
          <span>退出专注模式</span>
        </button>
      )}

      <CommandPalette />
      <WorkspacePromptModal />
      <SettingsModal />
      <EvidenceReaderModal />
      <ExportBookModal />
    </div>
  );
}

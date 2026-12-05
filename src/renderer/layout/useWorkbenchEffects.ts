import { useEffect, type RefObject } from "react";
import { matchGlobalWorkbenchShortcut } from "../../shared/shortcut-label";
import { useForeshadowStore } from "../features/foreshadow/foreshadow-store";
import { useAssistantStore } from "../stores/assistant-store";
import { useBoardStore } from "../stores/board-store";
import { useCardStore } from "../stores/card-store";
import { useEditorPrefsStore } from "../stores/editor-prefs-store";
import { useSettingsStore } from "../stores/settings-store";
import { useUpdaterStore } from "../stores/updater-store";
import { buildUnsavedFilesList } from "../stores/workspace-session-ops";
import { useWorkspaceStore } from "../stores/workspace-store";
import { openWorkspaceTab } from "./dockview-bridge";

/**
 * Registers main-window IPC subscriptions (workspace watcher, theme, close handshake,
 * assistant/board/cards/foreshadow/updater streams) once on mount.
 */
export function useWorkbenchIpcSubscriptions(): void {
  const init = useWorkspaceStore((s) => s.init);
  const applyThemeLocal = useWorkspaceStore((s) => s.applyThemeLocal);
  const handleWorkspaceChanged = useWorkspaceStore((s) => s.handleWorkspaceChanged);
  const setUnsavedModal = useWorkspaceStore((s) => s.setUnsavedModal);
  const setQuittingLocked = useWorkspaceStore((s) => s.setQuittingLocked);

  const initAssistantSubscription = useAssistantStore((s) => s.initSubscription);
  const initBoardSubscription = useBoardStore((s) => s.initBoardSubscription);
  const initCardsSubscription = useCardStore((s) => s.initCardsSubscription);
  const initForeshadowSubscription = useForeshadowStore((s) => s.initSubscription);
  const initUpdaterSubscription = useUpdaterStore((s) => s.initSubscription);

  useEffect(() => {
    void init();
    const unsubAsst = initAssistantSubscription();
    const unsubBoard = initBoardSubscription();
    const unsubCards = initCardsSubscription();
    const unsubForeshadow = initForeshadowSubscription();
    const unsubUpdater = initUpdaterSubscription();
    const api = window.novelApi;
    if (!api) {
      return () => {
        unsubAsst();
        unsubBoard();
        unsubCards();
        unsubForeshadow();
        unsubUpdater();
      };
    }

    const unsubWs = api.onWorkspaceChanged((events) => {
      void handleWorkspaceChanged(events);
      const wsState = useWorkspaceStore.getState();
      const curSnap = wsState.snapshot;
      const curBook =
        curSnap?.books.find((b) => b.id === wsState.activeBookId) ?? curSnap?.books[0];
      if (!curBook) return;

      const boardState = useBoardStore.getState();
      const hasMarkdownChange = events.some((ev) => {
        const lower = ev.relPath.replace(/\\/g, "/").toLowerCase();
        return lower.endsWith(".md") && !lower.includes("/.novel-studio/");
      });
      if (hasMarkdownChange && (wsState.bottomDrawerOpen || boardState.board !== null)) {
        void boardState.loadOutlinePresetData(curBook.id, curBook.bookRoot);
      }

      const cardsTouched = events.some((ev) =>
        ev.relPath.replace(/\\/g, "/").endsWith(".novel-studio/cards.json")
      );
      if (cardsTouched) {
        void useCardStore.getState().loadCards(curBook.id, curBook.bookRoot);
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
      unsubCards();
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
    initCardsSubscription,
    initForeshadowSubscription,
    initUpdaterSubscription,
    handleWorkspaceChanged,
    applyThemeLocal,
    setUnsavedModal,
    setQuittingLocked
  ]);
}

/**
 * Persists open tabs, active book/file, and editor scroll/cursor viewStates with a 700ms debounce
 * outside React's render loop so typing/scrolling never triggers root WorkbenchShell re-renders.
 */
export function useWorkbenchSessionPersistence(): void {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const getOpenFilesKey = (openFiles: Record<string, unknown>) =>
      Object.keys(openFiles).join("\0");

    let prev = useWorkspaceStore.getState();
    let prevOpenKey = getOpenFilesKey(prev.openFiles);

    const scheduleSave = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const s = useWorkspaceStore.getState();
        if (!s.snapshot?.workspaceRoot || s.restoringSession) return;
        void s.saveWorkspaceSessionNow();
      }, 700);
    };

    const unsub = useWorkspaceStore.subscribe((next) => {
      const nextOpenKey = getOpenFilesKey(next.openFiles);
      const changed =
        next.snapshot?.workspaceRoot !== prev.snapshot?.workspaceRoot ||
        next.activeBookId !== prev.activeBookId ||
        next.activeRelPath !== prev.activeRelPath ||
        nextOpenKey !== prevOpenKey ||
        next.viewStates !== prev.viewStates ||
        next.restoringSession !== prev.restoringSession;

      prev = next;
      prevOpenKey = nextOpenKey;

      if (!changed) return;
      if (!next.snapshot?.workspaceRoot || next.restoringSession) {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        return;
      }
      scheduleSave();
    });

    return () => {
      unsub();
      if (timer) clearTimeout(timer);
    };
  }, []);
}

/**
 * Loads per-book context (editor prefs, book index, writing stats, board, cards, foreshadows)
 * whenever the active book changes.
 */
export function useActiveBookContextSync(
  activeBookId: string | null,
  activeBookRoot: string | null,
  activeBookTitle?: string | null
): void {
  const loadBookContextData = useEditorPrefsStore((s) => s.loadBookContextData);
  const clearBookCaches = useEditorPrefsStore((s) => s.clearBookCaches);
  const loadBoard = useBoardStore((s) => s.loadBoard);
  const clearBoard = useBoardStore((s) => s.clearBoard);
  const loadCards = useCardStore((s) => s.loadCards);
  const clearCards = useCardStore((s) => s.clearCards);
  const loadForeshadows = useForeshadowStore((s) => s.loadForeshadows);
  const clearForeshadows = useForeshadowStore((s) => s.clearForeshadows);
  const syncAssistantScope = useAssistantStore((s) => s.syncBookScope);

  useEffect(() => {
    if (!activeBookId || !activeBookRoot) {
      clearBookCaches();
      clearBoard();
      clearCards();
      clearForeshadows();
      void syncAssistantScope({});
      return;
    }
    void loadBookContextData(activeBookId, activeBookRoot);
    void loadBoard(activeBookId, activeBookRoot);
    void loadCards(activeBookId, activeBookRoot);
    void loadForeshadows(activeBookId, activeBookRoot);
    void syncAssistantScope({
      bookId: activeBookId,
      bookRoot: activeBookRoot,
      bookTitle: activeBookTitle ?? undefined
    });
  }, [
    activeBookId,
    activeBookRoot,
    activeBookTitle,
    clearBookCaches,
    loadBookContextData,
    loadBoard,
    clearBoard,
    loadCards,
    clearCards,
    loadForeshadows,
    clearForeshadows,
    syncAssistantScope
  ]);
}

/**
 * Handles global workbench keyboard shortcuts (Cmd/Ctrl+P, Cmd/Ctrl+Shift+F, F11, Esc, etc.).
 */
export function useWorkbenchGlobalShortcuts(
  sidebarSearchInputRef: RefObject<HTMLInputElement | null>
): void {
  const setCommandPaletteOpen = useWorkspaceStore((s) => s.setCommandPaletteOpen);
  const setLeftSidebarOpen = useWorkspaceStore((s) => s.setLeftSidebarOpen);
  const setSidebarTab = useWorkspaceStore((s) => s.setSidebarTab);
  const openRightRailTab = useWorkspaceStore((s) => s.openRightRailTab);
  const toggleBottomDrawer = useWorkspaceStore((s) => s.toggleBottomDrawer);
  const toggleFocusMode = useWorkspaceStore((s) => s.toggleFocusMode);
  const saveFile = useWorkspaceStore((s) => s.saveFile);

  useEffect(() => {
    let focusRaf = 0;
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
        setLeftSidebarOpen(true);
        setSidebarTab("search");
        if (focusRaf) cancelAnimationFrame(focusRaf);
        focusRaf = requestAnimationFrame(() => {
          focusRaf = 0;
          sidebarSearchInputRef.current?.focus();
          sidebarSearchInputRef.current?.select();
        });
        return;
      }
      if (action === "sidebar-kb") {
        e.preventDefault();
        openRightRailTab("kb");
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
              ws.entityModalRelPath ||
              settingsOpen
          ) ||
          Boolean(
            document.querySelector(
              "dialog[open], .ns-review-bar, .ns-hover-card, .ns-tm-drawer, .ns-floating-bar, .ns-editor-context-menu, .ns-foreshadow-popover, .ns-appearance-popover, .ns-expansion-quick-popover, .ns-asst-mode-popover"
            )
          );
        if (ws.focusMode && !hasFloatingOverlay) {
          e.preventDefault();
          toggleFocusMode();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      if (focusRaf) cancelAnimationFrame(focusRaf);
    };
  }, [
    sidebarSearchInputRef,
    setCommandPaletteOpen,
    setLeftSidebarOpen,
    setSidebarTab,
    openRightRailTab,
    toggleBottomDrawer,
    toggleFocusMode,
    saveFile
  ]);
}

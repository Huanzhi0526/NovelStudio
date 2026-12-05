import { useEffect, useState } from "react";
import { ArrowSquareOut, BookOpenText } from "@phosphor-icons/react";
import type { ThemeMode } from "../../shared/types";
import { BoardDrawerPanel } from "../board/BoardDrawerPanel";
import { BoardPageTabs } from "../board/BoardPageTabs";
import { useBoardStore } from "../stores/board-store";
import { useCardStore } from "../stores/card-store";
import { sameWorkspacePath } from "../stores/workspace-state-types";
import { useWorkspaceStore } from "../stores/workspace-store";

export interface PopoutBoardWindowProps {
  initialBookId?: string;
  initialBookRoot?: string;
  initialPageId?: string;
}

export function PopoutBoardWindow({
  initialBookId,
  initialBookRoot,
  initialPageId
}: PopoutBoardWindowProps) {
  const theme = useWorkspaceStore((s) => s.theme);
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const init = useWorkspaceStore((s) => s.init);
  const applyThemeLocal = useWorkspaceStore((s) => s.applyThemeLocal);
  const setActiveBook = useWorkspaceStore((s) => s.setActiveBook);
  const refreshWorkspace = useWorkspaceStore((s) => s.refreshWorkspace);

  const loadBoard = useBoardStore((s) => s.loadBoard);
  const clearBoard = useBoardStore((s) => s.clearBoard);
  const initBoardSubscription = useBoardStore((s) => s.initBoardSubscription);
  const saveStatus = useBoardStore((s) => s.saveStatus);

  const loadCards = useCardStore((s) => s.loadCards);
  const clearCards = useCardStore((s) => s.clearCards);
  const initCardsSubscription = useCardStore((s) => s.initCardsSubscription);

  const [popoutPageId, setPopoutPageId] = useState<string | undefined>(initialPageId);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  useEffect(() => {
    void init({ restoreSession: false, attachCurrentWorkspace: true }).then(() => {
      const snap = useWorkspaceStore.getState().snapshot;
      if (!snap) return;
      if (initialBookId && snap.books.some((b) => b.id === initialBookId)) {
        setActiveBook(initialBookId);
        return;
      }
      if (initialBookRoot) {
        const matched = snap.books.find((b) =>
          sameWorkspacePath(b.bookRoot, initialBookRoot, window.novelApi?.platform)
        );
        if (matched) {
          setActiveBook(matched.id);
        }
      }
    });
    const unsubBoard = initBoardSubscription();
    const unsubCards = initCardsSubscription();
    const api = window.novelApi;
    if (!api) {
      return () => {
        unsubBoard();
        unsubCards();
      };
    }

    const unsubTheme = api.onThemeChanged((nextTheme: ThemeMode) => {
      applyThemeLocal(nextTheme);
    });
    const unsubWs = api.onWorkspaceChanged((events) => {
      void refreshWorkspace();
      const wsState = useWorkspaceStore.getState();
      const curBook =
        wsState.snapshot?.books.find((b) => b.id === wsState.activeBookId) ??
        wsState.snapshot?.books[0];
      if (!curBook) return;
      const cardsChanged = events.some((ev) =>
        ev.relPath.replace(/\\/g, "/").endsWith(".novel-studio/cards.json")
      );
      if (cardsChanged) {
        void useCardStore.getState().loadCards(curBook.id, curBook.bookRoot);
      }
      const outlineOrMdChanged = events.some((ev) => {
        const lower = ev.relPath.replace(/\\/g, "/").toLowerCase();
        return lower.endsWith(".md") && !lower.includes("/.novel-studio/");
      });
      if (outlineOrMdChanged) {
        void useBoardStore.getState().loadOutlinePresetData(curBook.id, curBook.bookRoot);
      }
    });
    const unsubRenamed = api.onEntriesRenamed((ev) => {
      const curBookId = useWorkspaceStore.getState().activeBookId;
      if (!curBookId) return;
      for (const pair of ev.pairs) {
        if (pair.from === curBookId) {
          setActiveBook(pair.to);
          break;
        }
      }
    });
    const unsubClose = api.onWindowCloseCheck((payload) => {
      void api.window.ackCloseCheck({ requestId: payload.requestId });
      void api.window.confirmClose({ requestId: payload.requestId, allow: true });
    });

    return () => {
      unsubBoard();
      unsubCards();
      unsubTheme();
      unsubWs();
      unsubRenamed();
      unsubClose();
    };
  }, [
    init,
    initBoardSubscription,
    initCardsSubscription,
    initialBookId,
    initialBookRoot,
    setActiveBook,
    applyThemeLocal,
    refreshWorkspace
  ]);

  const activeBook =
    snapshot?.books.find((b) => b.id === activeBookId) ?? snapshot?.books[0] ?? null;

  useEffect(() => {
    if (!activeBook) {
      clearBoard();
      clearCards();
      return;
    }
    void loadBoard(activeBook.id, activeBook.bookRoot);
    void loadCards(activeBook.id, activeBook.bookRoot);
  }, [activeBook?.id, activeBook?.bookRoot, loadBoard, loadCards, clearBoard, clearCards]);

  return (
    <div className="ns-popout-shell">
      <header className="ns-popout-header">
        <div className="ns-popout-title-group">
          <BookOpenText size={14} weight="duotone" style={{ color: "var(--accent-primary)" }} />
          <span className="ns-brand-name">白板</span>
          {activeBook && <span className="ns-mode-pill">《{activeBook.title}》</span>}
        </div>

        <BoardPageTabs activePageId={popoutPageId} onSelectPage={setPopoutPageId} />

        <div className="ns-popout-actions">
          <span className="ns-status-muted" style={{ fontSize: 11 }}>
            {saveStatus === "saving"
              ? "保存中…"
              : saveStatus === "saved"
                ? "已保存 ✓"
                : "双击卡片在主窗口打开文档"}
          </span>
          <span className="ns-mode-pill">
            <ArrowSquareOut size={11} style={{ marginRight: 4 }} />
            独立副屏窗口
          </span>
        </div>
      </header>

      <main className="ns-popout-main ns-popout-board-main">
        <BoardDrawerPanel
          activePageId={popoutPageId}
          snapshot={snapshot}
          activeBook={activeBook}
          activeRelPath={null}
          isPopout
        />
      </main>
    </div>
  );
}

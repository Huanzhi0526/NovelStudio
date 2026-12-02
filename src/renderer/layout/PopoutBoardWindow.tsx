import { useEffect, useState } from "react";
import { BookOpen, ExternalLink } from "lucide-react";
import type { ThemeMode } from "../../shared/types";
import { BoardDrawerPanel } from "../board/BoardDrawerPanel";
import { BoardPageTabs } from "../board/BoardPageTabs";
import { useBoardStore } from "../stores/board-store";
import { useWorkspaceStore } from "../stores/workspace-store";

export interface PopoutBoardWindowProps {
  initialBookId?: string;
  initialBookRoot?: string;
  initialPageId?: string;
}

export function PopoutBoardWindow({
  initialBookId,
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
  const initBoardSubscription = useBoardStore((s) => s.initBoardSubscription);
  const saveStatus = useBoardStore((s) => s.saveStatus);

  const [popoutPageId, setPopoutPageId] = useState<string | undefined>(initialPageId);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  useEffect(() => {
    void init({ restoreSession: false }).then(() => {
      if (initialBookId) {
        setActiveBook(initialBookId);
      }
    });
    const unsubBoard = initBoardSubscription();
    const api = window.novelApi;
    if (!api) return () => unsubBoard();

    const unsubTheme = api.onThemeChanged((nextTheme: ThemeMode) => {
      applyThemeLocal(nextTheme);
    });
    const unsubWs = api.onWorkspaceChanged(() => {
      void refreshWorkspace();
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

    return () => {
      unsubBoard();
      unsubTheme();
      unsubWs();
      unsubRenamed();
    };
  }, [init, initBoardSubscription, initialBookId, setActiveBook, applyThemeLocal, refreshWorkspace]);

  const activeBook =
    snapshot?.books.find((b) => b.id === activeBookId) ?? snapshot?.books[0] ?? null;

  useEffect(() => {
    if (!activeBook) return;
    void loadBoard(activeBook.id, activeBook.bookRoot);
  }, [activeBook?.id, activeBook?.bookRoot, loadBoard]);

  return (
    <div className="ns-popout-shell">
      <header className="ns-popout-header">
        <div className="ns-popout-title-group">
          <BookOpen size={14} style={{ color: "var(--accent-primary)" }} />
          <span className="ns-brand-name">故事看板</span>
          {snapshot && snapshot.books.length > 0 && (
            <select
              className="ns-select-compact"
              value={activeBook?.id ?? ""}
              onChange={(e) => setActiveBook(e.target.value)}
              aria-label="切换作品看板"
            >
              {snapshot.books.map((b) => (
                <option key={b.id} value={b.id}>
                  《{b.title}》
                </option>
              ))}
            </select>
          )}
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
            <ExternalLink size={10} style={{ marginRight: 4 }} />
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

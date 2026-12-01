import { useEffect, useState } from "react";
import { BookOpen, ExternalLink, GitBranch, Network, TrendingUp } from "lucide-react";
import type { ThemeMode } from "../../shared/types";
import { BoardDrawerPanel } from "../board/BoardDrawerPanel";
import { useBoardStore } from "../stores/board-store";
import { useWorkspaceStore, type BottomBoardTab } from "../stores/workspace-store";

export interface PopoutBoardWindowProps {
  initialBookId?: string;
  initialBookRoot?: string;
  initialTab?: BottomBoardTab;
}

const BOARD_TABS: ReadonlyArray<{ id: BottomBoardTab; label: string; icon: typeof Network }> = [
  { id: "storyline", label: "故事线卡片墙", icon: Network },
  { id: "curve", label: "节奏折线图", icon: TrendingUp },
  { id: "outline", label: "树状卷纲", icon: GitBranch }
];

export function PopoutBoardWindow({
  initialBookId,
  initialTab = "storyline"
}: PopoutBoardWindowProps) {
  const theme = useWorkspaceStore((s) => s.theme);
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const init = useWorkspaceStore((s) => s.init);
  const applyThemeLocal = useWorkspaceStore((s) => s.applyThemeLocal);
  const setActiveBook = useWorkspaceStore((s) => s.setActiveBook);
  const refreshWorkspace = useWorkspaceStore((s) => s.refreshWorkspace);

  const loadBoard = useBoardStore((s) => s.loadBoard);
  const loadAutoOutline = useBoardStore((s) => s.loadAutoOutline);
  const initBoardSubscription = useBoardStore((s) => s.initBoardSubscription);
  const saveStatus = useBoardStore((s) => s.saveStatus);

  const [tab, setTab] = useState<BottomBoardTab>(initialTab);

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
    void loadAutoOutline(activeBook.id, activeBook.bookRoot);
  }, [activeBook?.id, activeBook?.bookRoot, loadBoard, loadAutoOutline]);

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

        <div className="ns-drawer-tabs" role="tablist">
          {BOARD_TABS.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`ns-drawer-tab ${active ? "is-active" : ""}`}
                onClick={() => setTab(item.id)}
              >
                <Icon size={13} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        <div className="ns-popout-actions">
          <span className="ns-status-muted" style={{ fontSize: 11 }}>
            {saveStatus === "saving"
              ? "保存中…"
              : saveStatus === "saved"
                ? "已保存 ✓"
                : "点击节点可在主窗口打开文档"}
          </span>
          <span className="ns-mode-pill">
            <ExternalLink size={10} style={{ marginRight: 4 }} />
            独立副屏窗口
          </span>
        </div>
      </header>

      <main className="ns-popout-main ns-popout-board-main">
        <BoardDrawerPanel
          activeTab={tab}
          snapshot={snapshot}
          activeBook={activeBook}
          activeRelPath={null}
          isPopout
        />
      </main>
    </div>
  );
}

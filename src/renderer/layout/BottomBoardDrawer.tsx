import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import {
  BarChart3,
  ChevronDown,
  ExternalLink,
  GitBranch,
  Maximize2,
  Minimize2,
  Network,
  Pin,
  TrendingUp
} from "lucide-react";
import { BoardDrawerPanel } from "../board/BoardDrawerPanel";
import { useBoardStore } from "../stores/board-store";
import { useEditorPrefsStore } from "../stores/editor-prefs-store";
import {
  getActiveFileNetWords,
  useWorkspaceStore,
  type BottomBoardTab
} from "../stores/workspace-store";

const BOARD_TABS: ReadonlyArray<{ id: BottomBoardTab; label: string; icon: typeof Network }> = [
  { id: "storyline", label: "故事线卡片墙", icon: Network },
  { id: "curve", label: "节奏折线图", icon: TrendingUp },
  { id: "outline", label: "树状卷纲", icon: GitBranch }
];

export function BottomBoardDrawer() {
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const bookLocked = useWorkspaceStore((s) => s.bookLocked);
  const openFiles = useWorkspaceStore((s) => s.openFiles);
  const activeRelPath = useWorkspaceStore((s) => s.activeRelPath);
  const bottomDrawerOpen = useWorkspaceStore((s) => s.bottomDrawerOpen);
  const bottomDrawerHeight = useWorkspaceStore((s) => s.bottomDrawerHeight);
  const bottomDrawerMaximized = useWorkspaceStore((s) => s.bottomDrawerMaximized);
  const bottomBoardTab = useWorkspaceStore((s) => s.bottomBoardTab);
  const statusMessage = useWorkspaceStore((s) => s.statusMessage);
  const flashStatus = useWorkspaceStore((s) => s.flashStatus);

  const toggleBottomDrawer = useWorkspaceStore((s) => s.toggleBottomDrawer);
  const setBottomDrawerHeight = useWorkspaceStore((s) => s.setBottomDrawerHeight);
  const toggleBottomDrawerMaximized = useWorkspaceStore((s) => s.toggleBottomDrawerMaximized);
  const setBottomBoardTab = useWorkspaceStore((s) => s.setBottomBoardTab);

  const saveStatus = useBoardStore((s) => s.saveStatus);

  const dragStartRef = useRef<{ y: number; height: number } | null>(null);
  const writingStatsById = useEditorPrefsStore((s) => s.writingStatsById);
  const expansionSyntax = useEditorPrefsStore((s) => s.expansionSyntax);
  const expansionPrefix = useEditorPrefsStore((s) => s.expansionPrefix);

  const activeBook = snapshot?.books.find((b) => b.id === activeBookId) ?? snapshot?.books[0] ?? null;
  const activeWords = getActiveFileNetWords(
    { openFiles, activeRelPath },
    { syntax: expansionSyntax, prefix: expansionPrefix }
  );
  const activeBookStats = activeBook ? writingStatsById[activeBook.id] : undefined;

  const formatBookTotal = (words: number): string => {
    if (words >= 10000) {
      return `${(words / 10000).toFixed(1)}万`;
    }
    return words.toLocaleString("zh-CN");
  };

  const handleResizePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (bottomDrawerMaximized) return;
    e.preventDefault();
    dragStartRef.current = { y: e.clientY, height: bottomDrawerHeight };

    const onMove = (ev: PointerEvent) => {
      if (!dragStartRef.current) return;
      const delta = dragStartRef.current.y - ev.clientY;
      setBottomDrawerHeight(dragStartRef.current.height + delta);
    };
    const onUp = () => {
      dragStartRef.current = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const handlePopoutBoard = async () => {
    const api = window.novelApi;
    if (!api) return;
    const res = await api.window.openBoardPopout({
      bookId: activeBook?.id,
      bookRoot: activeBook?.bookRoot,
      tab: bottomBoardTab,
      title: activeBook?.title
    });
    if (!res.ok) {
      flashStatus(`弹出独立看板失败：${res.error}`);
    }
  };

  return (
    <>
      {bottomDrawerOpen && (
        <section
          className={`ns-bottom-drawer ${bottomDrawerMaximized ? "is-maximized" : ""}`}
          style={bottomDrawerMaximized ? undefined : { height: `${bottomDrawerHeight}px` }}
          aria-label="底部图形化故事看板"
        >
          {!bottomDrawerMaximized && (
            <div
              className="ns-drawer-resizer"
              onPointerDown={handleResizePointerDown}
              title="上下拖拽调节看板高度"
            />
          )}

          <div className="ns-drawer-header">
            <div className="ns-drawer-tabs" role="tablist">
              {BOARD_TABS.map((tab) => {
                const Icon = tab.icon;
                const active = bottomBoardTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={`ns-drawer-tab ${active ? "is-active" : ""}`}
                    onClick={() => setBottomBoardTab(tab.id)}
                  >
                    <Icon size={13} />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="ns-drawer-actions">
              {saveStatus !== "idle" && (
                <span className="ns-board-save-badge">
                  {saveStatus === "saving"
                    ? "保存中…"
                    : saveStatus === "saved"
                      ? "已写入 board.json"
                      : "保存失败"}
                </span>
              )}
              {activeBook && (
                <span className="ns-drawer-book-hint">
                  当前作品：《{activeBook.title}》
                </span>
              )}
              <button
                type="button"
                className="ns-icon-btn"
                title="弹出到独立窗口"
                aria-label="弹出故事看板到独立窗口"
                onClick={() => void handlePopoutBoard()}
              >
                <ExternalLink size={13} />
              </button>
              <button
                type="button"
                className="ns-icon-btn"
                title={bottomDrawerMaximized ? "还原抽屉高度" : "最大化铺满工作区"}
                onClick={toggleBottomDrawerMaximized}
              >
                {bottomDrawerMaximized ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
              </button>
              <button
                type="button"
                className="ns-icon-btn"
                title="收起故事看板 (Alt+B)"
                onClick={toggleBottomDrawer}
              >
                <ChevronDown size={15} />
              </button>
            </div>
          </div>

          <div className="ns-drawer-body ns-drawer-body-flush">
            <BoardDrawerPanel
              activeTab={bottomBoardTab}
              snapshot={snapshot}
              activeBook={activeBook}
              activeRelPath={activeRelPath}
            />
          </div>
        </section>
      )}

      <footer className="ns-statusbar">
        <div className="ns-statusbar-left">
          <button
            type="button"
            className={`ns-board-pill ${bottomDrawerOpen ? "is-active" : ""}`}
            onClick={toggleBottomDrawer}
            title="唤起/收起图形化故事看板 (Alt+B)"
          >
            <BarChart3 size={13} />
            <span>故事看板 (Alt+B)</span>
          </button>

          {activeRelPath && (
            <span className="ns-status-item">
              本章净字数: <strong>{activeWords.toLocaleString("zh-CN")}</strong>
            </span>
          )}

          {activeBookStats && (
            <span className="ns-status-item ns-status-muted">
              · 全书: <strong>{formatBookTotal(activeBookStats.totalManuscriptWords)}</strong> · 今日:{" "}
              <strong>+{activeBookStats.todayDelta.toLocaleString("zh-CN")}</strong> /{" "}
              {activeBookStats.dailyWordGoal.toLocaleString("zh-CN")} ({activeBookStats.progressPercent}%)
            </span>
          )}

          {statusMessage && <span className="ns-status-flash">{statusMessage}</span>}
        </div>

        <div className="ns-statusbar-right">
          {activeBook && (
            <span className="ns-status-item">
              {bookLocked && <Pin size={11} style={{ color: "var(--accent-primary)" }} />}
              <span>《{activeBook.title}》</span>
            </span>
          )}
          {snapshot && (
            <span className="ns-status-item ns-status-muted">
              {snapshot.mode === "vault" ? "多书总书库" : "单书专享模式"}
            </span>
          )}
        </div>
      </footer>
    </>
  );
}

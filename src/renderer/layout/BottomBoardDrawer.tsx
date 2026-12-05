import { lazy, Suspense, useEffect, useMemo, useRef, type PointerEvent as ReactPointerEvent } from "react";
import {
  ArrowSquareOut,
  ArrowsInSimple,
  ArrowsOutSimple,
  CaretDown,
  ChartBar,
  PushPin
} from "@phosphor-icons/react";
import { countNovelNetWords } from "../../shared/markdown-clean";
import { formatShortcut } from "../../shared/shortcut-label";
import { BoardPageTabs } from "../board/BoardPageTabs";
import { useBoardStore } from "../stores/board-store";
import { normalizeBookCacheKey, useEditorPrefsStore } from "../stores/editor-prefs-store";
import { useWorkspaceStore } from "../stores/workspace-store";

const BoardDrawerPanel = lazy(() =>
  import("../board/BoardDrawerPanel").then((m) => ({ default: m.BoardDrawerPanel }))
);

function ActiveFileWordCount({ activeRelPath }: { activeRelPath: string }) {
  const content = useWorkspaceStore((s) => s.openFiles[activeRelPath]?.content);
  const expansionSyntax = useEditorPrefsStore((s) => s.expansionSyntax);
  const expansionPrefix = useEditorPrefsStore((s) => s.expansionPrefix);

  const activeWords = useMemo(() => {
    if (content === undefined) return 0;
    return countNovelNetWords(content, { syntax: expansionSyntax, prefix: expansionPrefix });
  }, [content, expansionPrefix, expansionSyntax]);

  return (
    <span className="ns-status-item">
      本章净字数: <strong>{activeWords.toLocaleString("zh-CN")}</strong>
    </span>
  );
}

export function BottomBoardDrawer() {
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const bookLocked = useWorkspaceStore((s) => s.bookLocked);
  const activeRelPath = useWorkspaceStore((s) => s.activeRelPath);
  const bottomDrawerOpen = useWorkspaceStore((s) => s.bottomDrawerOpen);
  const bottomDrawerHeight = useWorkspaceStore((s) => s.bottomDrawerHeight);
  const bottomDrawerMaximized = useWorkspaceStore((s) => s.bottomDrawerMaximized);
  const statusMessage = useWorkspaceStore((s) => s.statusMessage);
  const flashStatus = useWorkspaceStore((s) => s.flashStatus);

  const toggleBottomDrawer = useWorkspaceStore((s) => s.toggleBottomDrawer);
  const setBottomDrawerHeight = useWorkspaceStore((s) => s.setBottomDrawerHeight);
  const toggleBottomDrawerMaximized = useWorkspaceStore((s) => s.toggleBottomDrawerMaximized);

  const activePageId = useBoardStore((s) => s.board?.activePageId);
  const saveStatus = useBoardStore((s) => s.saveStatus);

  const dragStartRef = useRef<{ y: number; height: number } | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  const activeBook = snapshot?.books.find((b) => b.id === activeBookId) ?? snapshot?.books[0] ?? null;
  const activeBookKey = activeBook
    ? normalizeBookCacheKey(activeBook.id, activeBook.bookRoot)
    : null;
  const activeBookStats = useEditorPrefsStore((s) =>
    activeBookKey ? s.writingStatsById[activeBookKey] : undefined
  );

  const formatBookTotal = (words: number): string => {
    if (words >= 10000) {
      return `${(words / 10000).toFixed(1)}万`;
    }
    return words.toLocaleString("zh-CN");
  };

  const handleResizePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (bottomDrawerMaximized) return;
    e.preventDefault();
    dragCleanupRef.current?.();
    dragStartRef.current = { y: e.clientY, height: bottomDrawerHeight };
    let rafId = 0;
    let latestY = e.clientY;
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = "row-resize";
    document.body.style.userSelect = "none";

    const applyFrame = () => {
      rafId = 0;
      if (!dragStartRef.current) return;
      const delta = dragStartRef.current.y - latestY;
      setBottomDrawerHeight(dragStartRef.current.height + delta);
    };

    const onMove = (ev: PointerEvent) => {
      latestY = ev.clientY;
      if (!rafId) {
        rafId = requestAnimationFrame(applyFrame);
      }
    };
    const cleanup = () => {
      dragStartRef.current = null;
      if (dragCleanupRef.current === cleanup) {
        dragCleanupRef.current = null;
      }
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", cleanup);
      window.removeEventListener("pointercancel", cleanup);
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", cleanup);
    window.addEventListener("pointercancel", cleanup);
  };

  const handlePopoutBoard = async () => {
    const api = window.novelApi;
    if (!api) return;
    const res = await api.window.openBoardPopout({
      bookId: activeBook?.id,
      bookRoot: activeBook?.bookRoot,
      tab: activePageId,
      title: activeBook?.title
    });
    if (!res.ok) {
      flashStatus(`弹出独立白板失败：${res.error}`);
    }
  };

  return (
    <>
      {bottomDrawerOpen && (
        <section
          className={`ns-bottom-drawer ${bottomDrawerMaximized ? "is-maximized" : ""}`}
          style={bottomDrawerMaximized ? undefined : { height: `${bottomDrawerHeight}px` }}
          aria-label="底部白板"
        >
          {!bottomDrawerMaximized && (
            <div
              className="ns-drawer-resizer"
              onPointerDown={handleResizePointerDown}
              title="上下拖拽调节白板高度"
            />
          )}

          <div className="ns-drawer-header">
            <BoardPageTabs />

            <div className="ns-drawer-actions">
              {saveStatus !== "idle" && (
                <span className="ns-board-save-badge">
                  {saveStatus === "saving"
                    ? "保存中…"
                    : saveStatus === "saved"
                      ? "已保存 ✓"
                      : "保存失败"}
                </span>
              )}
              <button
                type="button"
                className="ns-icon-btn"
                title="弹出到独立窗口"
                aria-label="弹出白板到独立窗口"
                onClick={() => void handlePopoutBoard()}
              >
                <ArrowSquareOut size={14} />
              </button>
              <button
                type="button"
                className="ns-icon-btn"
                title={bottomDrawerMaximized ? "还原抽屉高度" : "最大化铺满工作区"}
                onClick={toggleBottomDrawerMaximized}
              >
                {bottomDrawerMaximized ? <ArrowsInSimple size={14} /> : <ArrowsOutSimple size={14} />}
              </button>
              <button
                type="button"
                className="ns-icon-btn"
                title={`收起白板 (${formatShortcut("Alt+B")})`}
                onClick={toggleBottomDrawer}
              >
                <CaretDown size={15} />
              </button>
            </div>
          </div>

          <div className="ns-drawer-body ns-drawer-body-flush">
            <Suspense fallback={<div className="ns-editor-empty">正在加载白板画布…</div>}>
              <BoardDrawerPanel
                snapshot={snapshot}
                activeBook={activeBook}
                activeRelPath={activeRelPath}
                isMaximized={bottomDrawerMaximized}
              />
            </Suspense>
          </div>
        </section>
      )}

      <footer className="ns-statusbar">
        <div className="ns-statusbar-left">
          <button
            type="button"
            className={`ns-board-pill ${bottomDrawerOpen ? "is-active" : ""}`}
            onClick={toggleBottomDrawer}
            title={`唤起/收起白板 (${formatShortcut("Alt+B")})`}
          >
            <ChartBar size={13} />
            <span>白板</span>
          </button>

          {activeRelPath && <ActiveFileWordCount activeRelPath={activeRelPath} />}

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
              {bookLocked && <PushPin size={11} style={{ color: "var(--accent-primary)" }} />}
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

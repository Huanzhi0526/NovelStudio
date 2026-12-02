import { AlertCircle } from "lucide-react";
import type { BookContextInfo, WorkspaceSnapshot } from "../../shared/types";
import { useBoardStore } from "../stores/board-store";
import { ScratchpadTray } from "./ScratchpadTray";
import { StorylineCanvas } from "./StorylineCanvas";

export interface BoardDrawerPanelProps {
  activePageId?: string;
  snapshot: WorkspaceSnapshot | null;
  activeBook: BookContextInfo | null;
  activeRelPath: string | null;
  isPopout?: boolean;
  isMaximized?: boolean;
}

export function BoardDrawerPanel({
  activePageId,
  snapshot,
  activeBook,
  activeRelPath,
  isPopout = false,
  isMaximized = false
}: BoardDrawerPanelProps) {
  const board = useBoardStore((s) => s.board);
  const loadedBookRoot = useBoardStore((s) => s.loadedBookRoot);
  const loading = useBoardStore((s) => s.loading);
  const error = useBoardStore((s) => s.error);

  if (!snapshot || !activeBook) {
    return (
      <div className="ns-board-empty">
        请先打开一个小说工作区，即可按作品独立加载图形化故事看板。
      </div>
    );
  }

  const normalizeRoot = (p: string | null | undefined) =>
    String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  const isLoadedForActiveBook =
    Boolean(board) && normalizeRoot(loadedBookRoot) === normalizeRoot(activeBook.bookRoot);

  if (loading || (!isLoadedForActiveBook && !error)) {
    return <div className="ns-board-empty">正在读取《{activeBook.title}》的故事看板…</div>;
  }

  if (!board || !isLoadedForActiveBook) {
    return (
      <div className="ns-board-empty is-error">
        <AlertCircle size={15} />
        <span>{error || "未能加载当前作品的故事看板数据"}</span>
      </div>
    );
  }

  const page =
    (activePageId ? board.pages.find((p) => p.id === activePageId) : undefined) ??
    board.pages.find((p) => p.id === board.activePageId) ??
    board.pages[0];

  if (!page) {
    return <div className="ns-board-empty">当前作品暂无故事线画布页</div>;
  }

  return (
    <div className="ns-board-panel-root">
      {error && (
        <div className="ns-board-error-strip">
          <AlertCircle size={13} />
          <span>{error}</span>
        </div>
      )}

      <div className="ns-board-workspace-split">
        <StorylineCanvas
          board={board}
          page={page}
          snapshot={snapshot}
          activeBook={activeBook}
          activeRelPath={activeRelPath}
          isPopout={isPopout}
          isMaximized={isMaximized}
        />

        <ScratchpadTray
          board={board}
          page={page}
          snapshot={snapshot}
          activeBook={activeBook}
          isPopout={isPopout}
        />
      </div>
    </div>
  );
}

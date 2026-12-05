import { WarningCircle } from "@phosphor-icons/react";
import type { BookContextInfo, WorkspaceSnapshot } from "../../shared/types";
import { useBoardStore } from "../stores/board-store";
import { sameWorkspacePath } from "../stores/workspace-state-types";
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
        请先打开一部小说作品，即可独立加载本书图形化白板。
      </div>
    );
  }

  const platform = typeof window !== "undefined" ? window.novelApi?.platform : undefined;
  const isLoadedForActiveBook =
    Boolean(board) && sameWorkspacePath(loadedBookRoot, activeBook.bookRoot, platform);

  if (loading || (!isLoadedForActiveBook && !error)) {
    return <div className="ns-board-empty">正在读取《{activeBook.title}》的白板…</div>;
  }

  if (!board || !isLoadedForActiveBook) {
    return (
      <div className="ns-board-empty is-error">
        <WarningCircle size={16} />
        <span>{error || "未能加载当前作品的白板数据"}</span>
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
          <WarningCircle size={14} />
          <span>{error}</span>
        </div>
      )}

      <StorylineCanvas
        board={board}
        page={page}
        snapshot={snapshot}
        activeBook={activeBook}
        activeRelPath={activeRelPath}
        isPopout={isPopout}
        isMaximized={isMaximized}
      />
    </div>
  );
}

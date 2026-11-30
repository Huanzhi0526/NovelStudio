import { AlertCircle } from "lucide-react";
import type { BookContextInfo, WorkspaceSnapshot } from "../../shared/types";
import { useBoardStore } from "../stores/board-store";
import type { BottomBoardTab } from "../stores/workspace-store";
import { CurveChartTab } from "./CurveChartTab";
import { OutlineTreeTab } from "./OutlineTreeTab";
import { StorylineFlowTab } from "./StorylineFlowTab";

export interface BoardDrawerPanelProps {
  activeTab: BottomBoardTab;
  snapshot: WorkspaceSnapshot | null;
  activeBook: BookContextInfo | null;
  activeRelPath: string | null;
  isPopout?: boolean;
  isMaximized?: boolean;
}

export function BoardDrawerPanel({
  activeTab,
  snapshot,
  activeBook,
  activeRelPath,
  isPopout = false,
  isMaximized = false
}: BoardDrawerPanelProps) {
  const board = useBoardStore((s) => s.board);
  const autoOutline = useBoardStore((s) => s.autoOutline);
  const loading = useBoardStore((s) => s.loading);
  const outlineLoading = useBoardStore((s) => s.outlineLoading);
  const error = useBoardStore((s) => s.error);

  if (!snapshot || !activeBook) {
    return (
      <div className="ns-board-empty">
        请先打开一个小说工作区，即可按作品独立加载图形化故事看板。
      </div>
    );
  }

  if (loading && !board) {
    return <div className="ns-board-empty">正在读取《{activeBook.title}》的故事看板…</div>;
  }

  if (!board) {
    return (
      <div className="ns-board-empty is-error">
        <AlertCircle size={15} />
        <span>{error || "未能加载当前作品的故事看板数据"}</span>
      </div>
    );
  }

  return (
    <div className="ns-board-panel-root">
      {error && (
        <div className="ns-board-error-strip">
          <AlertCircle size={13} />
          <span>{error}</span>
        </div>
      )}

      {activeTab === "storyline" && (
        <StorylineFlowTab
          board={board}
          snapshot={snapshot}
          activeBook={activeBook}
          activeRelPath={activeRelPath}
          isPopout={isPopout}
          isMaximized={isMaximized}
        />
      )}

      {activeTab === "curve" && (
        <CurveChartTab
          board={board}
          snapshot={snapshot}
          activeBook={activeBook}
          activeRelPath={activeRelPath}
          isPopout={isPopout}
        />
      )}

      {activeTab === "outline" && (
        <OutlineTreeTab
          board={board}
          autoOutline={autoOutline}
          outlineLoading={outlineLoading}
          snapshot={snapshot}
          activeBook={activeBook}
          activeRelPath={activeRelPath}
          isPopout={isPopout}
        />
      )}
    </div>
  );
}

import {
  BezierCurve,
  Export,
  FrameCorners,
  LineSegment,
  Plus,
  TreeStructure
} from "@phosphor-icons/react";
import type { StoryCanvasPage } from "../../shared/types";

export interface StoryCanvasToolbarProps {
  page: StoryCanvasPage;
  selectedPlacementCount: number;
  importingOutline?: boolean;
  onAddCard: () => void;
  onAddFrame: () => void;
  onToggleEdgeStyle: () => void;
  onExportSelectedToCard: () => void;
  onExportPageToCard: () => void;
  onImportFromOutline: () => void;
}

export function StoryCanvasToolbar({
  page,
  selectedPlacementCount,
  importingOutline = false,
  onAddCard,
  onAddFrame,
  onToggleEdgeStyle,
  onExportSelectedToCard,
  onExportPageToCard,
  onImportFromOutline
}: StoryCanvasToolbarProps) {
  const hasPlacements = page.placements.length > 0;

  return (
    <div className="ns-board-toolbar">
      <button
        type="button"
        className="ns-btn ns-btn-compact ns-btn-primary"
        title="新建便签卡并放置到画布"
        onClick={onAddCard}
      >
        <Plus size={13} weight="bold" />
        <span>卡片</span>
      </button>

      <button
        type="button"
        className="ns-btn ns-btn-compact"
        title="添加自由缩放背景画框"
        onClick={onAddFrame}
      >
        <FrameCorners size={14} />
        <span>画框</span>
      </button>

      <button
        type="button"
        className={`ns-btn ns-btn-compact ${page.edgeStyle === "smooth" ? "is-active" : ""}`}
        title="切换折线 / 平滑曲线"
        onClick={onToggleEdgeStyle}
      >
        {page.edgeStyle === "smooth" ? <BezierCurve size={14} /> : <LineSegment size={14} />}
        <span>{page.edgeStyle === "smooth" ? "平滑线" : "折线"}</span>
      </button>

      <span className="ns-toolbar-divider" aria-hidden="true" />

      {selectedPlacementCount >= 2 && (
        <button
          type="button"
          className="ns-btn ns-btn-compact ns-btn-primary"
          title="将框选的局部折线段汇总导出为卡片盒中的新便签卡"
          onClick={onExportSelectedToCard}
        >
          <Export size={13} />
          <span>导出选中为卡片 ({selectedPlacementCount})</span>
        </button>
      )}

      <button
        type="button"
        className="ns-btn ns-btn-compact"
        disabled={!hasPlacements}
        title="将整张故事线画布导出为一张汇总卡片存入卡片盒"
        onClick={onExportPageToCard}
      >
        <Export size={13} />
        <span>整图导出为卡片</span>
      </button>

      <button
        type="button"
        className="ns-btn ns-btn-compact"
        disabled={importingOutline}
        title="一次性读取 大纲/ 目录文档生成便签卡并串联放置到画布"
        onClick={onImportFromOutline}
      >
        <TreeStructure size={14} />
        <span>{importingOutline ? "导入中…" : "从大纲导入"}</span>
      </button>

      <div className="ns-flex-spacer" />

      <span className="ns-board-hint">
        滚轮缩放 · 左键点选/框选 · 中键平移 · 右键菜单
      </span>
    </div>
  );
}

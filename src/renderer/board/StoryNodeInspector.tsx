import {
  Export,
  FileText,
  FrameCorners,
  Trash,
  X
} from "@phosphor-icons/react";
import type {
  BookCardColor,
  StoryBoardEdge,
  StoryCanvasFrame
} from "../../shared/types";
import { SwitchToggle } from "../components/ui";
import { CARD_PALETTE_OPTIONS } from "./board-utils";
import { CommitInput } from "./CommitInput";

export interface StoryNodeInspectorProps {
  frame: StoryCanvasFrame | null;
  edge: StoryBoardEdge | null;
  selectedPlacementIds: readonly string[];
  onUpdateFrame: (frameId: string, patch: { title?: string; color?: BookCardColor }) => void;
  onDeleteFrame: (frameId: string) => void;
  onUpdateEdge: (edge: StoryBoardEdge) => void;
  onDeleteEdge: (edgeId: string) => void;
  onExportSelectedToCard: () => void;
  onExportSelectedToMd: () => void;
  onWrapSelectedInFrame: () => void;
  onRemoveSelectedPlacements: () => void;
  onClose: () => void;
}

/**
 * Lightweight floating action pill for multi-selection, frame color/delete, and edge editing.
 * Card text editing lives directly inline on canvas and in `CardDetailEditorModal`.
 */
export function StoryNodeInspector({
  frame,
  edge,
  selectedPlacementIds,
  onUpdateFrame,
  onDeleteFrame,
  onUpdateEdge,
  onDeleteEdge,
  onExportSelectedToCard,
  onExportSelectedToMd,
  onWrapSelectedInFrame,
  onRemoveSelectedPlacements,
  onClose
}: StoryNodeInspectorProps) {
  const isMultiSelect = selectedPlacementIds.length >= 2 && !edge && !frame;

  if (!isMultiSelect && !edge && !frame) {
    return null;
  }

  if (isMultiSelect) {
    return (
      <div className="ns-board-selection-bar">
        <span className="ns-board-selection-count">
          已选 {selectedPlacementIds.length} 张卡片
        </span>

        <button
          type="button"
          className="ns-btn ns-btn-compact ns-btn-primary"
          onClick={onExportSelectedToCard}
        >
          <Export size={13} />
          <span>汇总为新卡片</span>
        </button>

        <button
          type="button"
          className="ns-btn ns-btn-compact"
          onClick={onExportSelectedToMd}
        >
          <FileText size={13} />
          <span>导出为文档 (.md)</span>
        </button>

        <button
          type="button"
          className="ns-btn ns-btn-compact"
          onClick={onWrapSelectedInFrame}
        >
          <FrameCorners size={13} />
          <span>打包成画框</span>
        </button>

        <button
          type="button"
          className="ns-btn ns-btn-compact ns-btn-danger"
          title="从画布移除选中的节点（保留卡片盒原件）"
          onClick={onRemoveSelectedPlacements}
        >
          <Trash size={12} />
          <span>删除</span>
        </button>

        <button type="button" className="ns-icon-btn" onClick={onClose} title="取消选择">
          <X size={13} />
        </button>
      </div>
    );
  }

  if (edge) {
    return (
      <div className="ns-board-selection-bar ns-inspector-floating">
        <div className="ns-inspector-field">
          <label>连线注释</label>
          <CommitInput
            key={`${edge.id}-label`}
            value={edge.label ?? ""}
            placeholder="因果 / 转折 / 伏笔…"
            ariaLabel="连线注释"
            onCommit={(val) =>
              onUpdateEdge({ ...edge, label: val.trim() ? val.trim() : undefined })
            }
          />
        </div>

        <SwitchToggle
          size="sm"
          checked={Boolean(edge.dashed)}
          label="虚线暗线"
          onChange={(checked) => onUpdateEdge({ ...edge, dashed: checked || undefined })}
        />

        <button
          type="button"
          className="ns-btn ns-btn-compact ns-btn-danger"
          onClick={() => onDeleteEdge(edge.id)}
        >
          <Trash size={12} />
          <span>删除连线</span>
        </button>

        <button type="button" className="ns-icon-btn" onClick={onClose} title="收起">
          <X size={13} />
        </button>
      </div>
    );
  }

  if (frame) {
    const activeColor: BookCardColor = frame.color ?? "gray";
    return (
      <div className="ns-board-selection-bar ns-inspector-floating">
        <span className="ns-board-selection-count ns-ellipsis" style={{ maxWidth: 160 }}>
          {frame.title}
        </span>

        <div className="ns-color-dots" role="group" aria-label="画框色标">
          {CARD_PALETTE_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className={`ns-color-dot ${activeColor === opt.id ? "is-selected" : ""}`}
              style={{
                backgroundColor: opt.bgVar,
                borderColor: opt.borderVar
              }}
              title={opt.name}
              aria-label={`色标：${opt.name}`}
              onClick={() => onUpdateFrame(frame.id, { color: opt.id })}
            />
          ))}
        </div>

        <button
          type="button"
          className="ns-btn ns-btn-compact ns-btn-danger"
          title="仅删除背景画框，保留框内所有卡片"
          onClick={() => onDeleteFrame(frame.id)}
        >
          <Trash size={12} />
          <span>删除画框</span>
        </button>

        <button type="button" className="ns-icon-btn" onClick={onClose} title="收起">
          <X size={13} />
        </button>
      </div>
    );
  }

  return null;
}

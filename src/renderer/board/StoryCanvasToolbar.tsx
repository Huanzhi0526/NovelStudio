import { Activity, FolderPlus, PanelRight, Plus, Spline, Wand2 } from "lucide-react";
import type { StoryCanvasPage } from "../../shared/types";
import { ModalShell } from "../layout/ModalShell";

export interface StoryCanvasToolbarProps {
  page: StoryCanvasPage;
  selectedCount: number;
  scratchpadCount: number;
  scratchpadOpen: boolean;
  onAddCard: () => void;
  onAddGroup: () => void;
  onPackSelected: () => void;
  onToggleEdgeStyle: () => void;
  onTogglePacingGuides: () => void;
  onTogglePreset: () => void;
  onToggleScratchpad: () => void;
}

export function StoryCanvasToolbar({
  page,
  selectedCount,
  scratchpadCount,
  scratchpadOpen,
  onAddCard,
  onAddGroup,
  onPackSelected,
  onToggleEdgeStyle,
  onTogglePacingGuides,
  onTogglePreset,
  onToggleScratchpad
}: StoryCanvasToolbarProps) {
  return (
    <div className="ns-board-toolbar">
      <button type="button" className="ns-btn ns-btn-compact ns-btn-primary" onClick={onAddCard}>
        <Plus size={13} />
        <span>卡片</span>
      </button>

      <button type="button" className="ns-btn ns-btn-compact" onClick={onAddGroup}>
        <FolderPlus size={13} />
        <span>分组</span>
      </button>

      {selectedCount >= 2 && (
        <button type="button" className="ns-btn ns-btn-compact" onClick={onPackSelected}>
          <FolderPlus size={13} />
          <span>打包选中 ({selectedCount})</span>
        </button>
      )}

      <button
        type="button"
        className={`ns-btn ns-btn-compact ${page.edgeStyle === "smooth" ? "is-active" : ""}`}
        title="切换折线 / 平滑曲线"
        onClick={onToggleEdgeStyle}
      >
        <Spline size={13} />
        <span>{page.edgeStyle === "smooth" ? "平滑线" : "折线"}</span>
      </button>

      <button
        type="button"
        className={`ns-btn ns-btn-compact ${page.showPacingGuides ? "is-active" : ""}`}
        title="开启或关闭高潮/推进/铺垫/低谷参考带"
        onClick={onTogglePacingGuides}
      >
        <Activity size={13} />
        <span>起伏参考线</span>
      </button>

      <button
        type="button"
        className={`ns-btn ns-btn-compact ${page.presetEnabled ? "is-active" : ""}`}
        title="按 大纲/ 子目录结构自动生成嵌套分组与串联线"
        onClick={onTogglePreset}
      >
        <Wand2 size={13} />
        <span>目录自动串联</span>
      </button>

      <div className="ns-flex-spacer" />

      <span className="ns-board-hint">双击空白建卡 · 按住 Shift 框选可打包分组</span>

      <button
        type="button"
        className={`ns-btn ns-btn-compact ${scratchpadOpen ? "is-active" : ""}`}
        title={scratchpadOpen ? "收起暂存便签槽" : "展开暂存便签槽"}
        onClick={onToggleScratchpad}
      >
        <PanelRight size={13} />
        <span>便签 ({scratchpadCount})</span>
      </button>
    </div>
  );
}

export interface PresetDisableConfirmModalProps {
  open: boolean;
  onCancel: () => void;
  onRemovePreset: () => void;
  onKeepAsFreeform: () => void;
}

export function PresetDisableConfirmModal({
  open,
  onCancel,
  onRemovePreset,
  onKeepAsFreeform
}: PresetDisableConfirmModalProps) {
  return (
    <ModalShell
      open={open}
      onClose={onCancel}
      title="关闭目录自动串联预设"
      subtitle="检测到部分预设节点已被手工调整过位置或内容"
      size="sm"
      footer={
        <>
          <button type="button" className="ns-btn" onClick={onCancel}>
            取消
          </button>
          <button type="button" className="ns-btn ns-btn-danger" onClick={onRemovePreset}>
            清空预设节点
          </button>
          <button type="button" className="ns-btn ns-btn-primary" onClick={onKeepAsFreeform}>
            保留现有卡片转为自由编排
          </button>
        </>
      }
    >
      <p className="ns-dialog-message">
        您可以将当前卡片与分组保留为自由编排节点，或仅清空未独立创建的预设节点与连线。
      </p>
    </ModalShell>
  );
}

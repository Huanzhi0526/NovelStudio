import {
  Check,
  ChevronLeft,
  ChevronRight,
  Pencil,
  RotateCcw,
  Settings2,
  Sparkles,
  Square
} from "lucide-react";

export type ReviewBarStatus = "generating" | "ready" | "editing" | "error";

export interface InlineReviewBarProps {
  status: ReviewBarStatus;
  promptPreview: string;
  draftCharCount: number;
  versionIndex: number;
  versionCount: number;
  escArmed: boolean;
  errorMessage?: string | null;
  errorCode?: string;
  onStopGenerating: () => void;
  onScrollToPreview: () => void;
  onSwitchVersion: (delta: -1 | 1) => void;
  onToggleEditing: () => void;
  onReopenSettings: () => void;
  onRegenerate: () => void;
  onDiscard: () => void;
  onCommit: () => void;
}

export function InlineReviewBar({
  status,
  promptPreview,
  draftCharCount,
  versionIndex,
  versionCount,
  escArmed,
  errorMessage,
  errorCode,
  onStopGenerating,
  onScrollToPreview,
  onSwitchVersion,
  onToggleEditing,
  onReopenSettings,
  onRegenerate,
  onDiscard,
  onCommit
}: InlineReviewBarProps) {
  if (status === "generating") {
    return (
      <div className="ns-review-bar" role="region" aria-label="AI 扩写内联预览控制栏">
        <div className="ns-review-bar-row">
          <span className="ns-review-status">
            <span className="ns-spinner-xs" />
            <span>正在扩写：「{promptPreview}」</span>
          </span>
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            onClick={onStopGenerating}
            title="停止生成 (Esc)"
          >
            <Square size={11} />
            <span>停止</span>
          </button>
        </div>
      </div>
    );
  }

  if (status === "error") {
    return (
      <div className="ns-review-bar is-error" role="region" aria-label="AI 扩写内联预览控制栏">
        <div className="ns-review-bar-row">
          <span className="ns-review-error-text">
            {errorCode === "EXPAND_NOT_CONFIGURED"
              ? "尚未配置 AI 扩写模型（Milestone 3 配模向导接入后即可直连流式扩写）"
              : errorMessage || "扩写失败，请重试。"}
          </span>
          <div className="ns-review-actions">
            <button type="button" className="ns-btn ns-btn-compact ns-btn-primary" onClick={onRegenerate}>
              <RotateCcw size={11} />
              <span>重试</span>
            </button>
            <button
              type="button"
              className="ns-icon-btn"
              onClick={onReopenSettings}
              title="扩写设定"
              aria-label="扩写设定"
            >
              <Settings2 size={13} />
            </button>
            <button type="button" className="ns-btn ns-btn-compact" onClick={onDiscard}>
              关闭
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="ns-review-bar" role="region" aria-label="AI 扩写内联预览控制栏">
      <div className="ns-review-bar-row">
        <button
          type="button"
          className="ns-review-badge"
          onClick={onScrollToPreview}
          title="点击定位到正文中的扩写预览位置"
        >
          <Sparkles size={12} />
          <span>扩写预览 · {draftCharCount}字</span>
        </button>

        {versionCount > 1 && (
          <div className="ns-review-versions">
            <button
              type="button"
              className="ns-icon-btn"
              disabled={versionIndex <= 0}
              onClick={() => onSwitchVersion(-1)}
              title="上一版本"
              aria-label="上一版本"
            >
              <ChevronLeft size={13} />
            </button>
            <span className="ns-review-version-label">
              {versionIndex + 1}/{versionCount}
            </span>
            <button
              type="button"
              className="ns-icon-btn"
              disabled={versionIndex >= versionCount - 1}
              onClick={() => onSwitchVersion(1)}
              title="下一版本"
              aria-label="下一版本"
            >
              <ChevronRight size={13} />
            </button>
          </div>
        )}

        <button
          type="button"
          className={`ns-icon-btn ${status === "editing" ? "is-active" : ""}`}
          onClick={onToggleEditing}
          title={status === "editing" ? "完成微调" : "原位微调"}
          aria-label={status === "editing" ? "完成微调" : "原位微调"}
        >
          {status === "editing" ? <Check size={13} /> : <Pencil size={13} />}
        </button>

        <button
          type="button"
          className="ns-icon-btn"
          onClick={onReopenSettings}
          title="调整扩写设定"
          aria-label="调整扩写设定"
        >
          <Settings2 size={13} />
        </button>

        <button type="button" className="ns-btn ns-btn-compact" onClick={onRegenerate}>
          <RotateCcw size={11} />
          <span>重新生成</span>
        </button>

        <button type="button" className="ns-btn ns-btn-compact" onClick={onDiscard}>
          <span>放弃</span>
          <kbd className="ns-kbd-hint">Esc</kbd>
        </button>

        <button type="button" className="ns-btn ns-btn-compact ns-btn-primary" onClick={onCommit}>
          <span>保留</span>
          <kbd className="ns-kbd-hint">Ctrl+Enter</kbd>
        </button>

        {escArmed && <span className="ns-review-hint">再按一次 Esc 放弃</span>}
      </div>

      {errorMessage && (
        <div className="ns-review-error-subrow">
          <span className="ns-review-error-text">{errorMessage}</span>
          <button type="button" className="ns-btn ns-btn-compact" onClick={onRegenerate}>
            重试
          </button>
        </div>
      )}
    </div>
  );
}

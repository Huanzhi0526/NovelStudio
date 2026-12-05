import { BOOK_CARD_COLORS, type BookCardColor } from "../../shared/types";
import { COLOR_LABELS } from "./card-box-helpers";

export interface CardBoxComposerProps {
  newTitle: string;
  newContent: string;
  newColor: BookCardColor;
  newTags: string;
  savingNew: boolean;
  onChangeTitle: (value: string) => void;
  onChangeContent: (value: string) => void;
  onChangeColor: (color: BookCardColor) => void;
  onChangeTags: (value: string) => void;
  onCancel: () => void;
  onSubmit: () => void;
}

export function CardBoxComposer({
  newTitle,
  newContent,
  newColor,
  newTags,
  savingNew,
  onChangeTitle,
  onChangeContent,
  onChangeColor,
  onChangeTags,
  onCancel,
  onSubmit
}: CardBoxComposerProps) {
  return (
    <div className={`ns-card-composer is-color-${newColor}`}>
      <input
        type="text"
        className="ns-input ns-card-edit-title"
        value={newTitle}
        onChange={(e) => onChangeTitle(e.target.value)}
        placeholder="卡片标题（例如：三章反转伏笔）"
        disabled={savingNew}
      />
      <textarea
        className="ns-card-textarea"
        rows={3}
        value={newContent}
        onChange={(e) => onChangeContent(e.target.value)}
        placeholder="写下灵感碎片、角色要点或设定备忘…"
        disabled={savingNew}
      />
      <div className="ns-card-color-row" role="radiogroup" aria-label="选择新建卡片颜色">
        {BOOK_CARD_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={newColor === c}
            aria-label={COLOR_LABELS[c]}
            title={COLOR_LABELS[c]}
            className={`ns-card-color-dot is-color-${c} ${newColor === c ? "is-selected" : ""}`}
            onClick={() => onChangeColor(c)}
          />
        ))}
      </div>
      <input
        type="text"
        className="ns-input ns-card-tags-input"
        value={newTags}
        onChange={(e) => onChangeTags(e.target.value)}
        placeholder="标签（空格或逗号分隔，可选）"
        disabled={savingNew}
      />
      <div className="ns-card-edit-actions">
        <button
          type="button"
          className="ns-btn ns-btn-compact"
          onClick={onCancel}
          disabled={savingNew}
        >
          取消
        </button>
        <button
          type="button"
          className="ns-btn ns-btn-compact ns-btn-primary"
          onClick={onSubmit}
          disabled={savingNew || (!newTitle.trim() && !newContent.trim())}
        >
          {savingNew ? "保存中…" : "保存卡片"}
        </button>
      </div>
    </div>
  );
}

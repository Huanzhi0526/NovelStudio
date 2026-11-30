import { BookOpen, Columns2 } from "lucide-react";
import type { BookNoteKind } from "../../shared/types";

export interface HoveredCardData {
  relPath: string;
  bookRelPath: string;
  title: string;
  kind: BookNoteKind;
  aliases: string[];
  summary: string;
  matchedTerm?: string;
  anchorRect: { left: number; top: number; bottom: number; right: number };
}

export interface EntityHoverCardProps {
  card: HoveredCardData | null;
  onMouseEnterCard: () => void;
  onMouseLeaveCard: () => void;
  onOpenNote: (relPath: string, splitRight: boolean) => void;
}

const KIND_LABELS: Record<BookNoteKind, string> = {
  character: "人物卡",
  setting: "设定卡",
  outline: "大纲卡",
  chapter: "正文",
  memory: "记忆",
  log: "日志",
  other: "笔记"
};

export function EntityHoverCard({
  card,
  onMouseEnterCard,
  onMouseLeaveCard,
  onOpenNote
}: EntityHoverCardProps) {
  if (!card) return null;

  const cardWidth = 320;
  const estHeight = 220;
  const margin = 12;
  const winW = typeof window !== "undefined" ? window.innerWidth : 1280;
  const winH = typeof window !== "undefined" ? window.innerHeight : 800;

  let left = card.anchorRect.left;
  if (left + cardWidth > winW - margin) {
    left = Math.max(margin, winW - cardWidth - margin);
  }
  if (left < margin) left = margin;

  let top = card.anchorRect.bottom + 8;
  if (top + estHeight > winH - margin) {
    top = Math.max(margin, card.anchorRect.top - estHeight - 8);
  }

  return (
    <div
      className="ns-hover-card"
      style={{ left: `${left}px`, top: `${top}px`, width: `${cardWidth}px` }}
      role="dialog"
      aria-label={`设定预览：${card.title}`}
      onMouseEnter={onMouseEnterCard}
      onMouseLeave={onMouseLeaveCard}
    >
      <div className="ns-hover-card-header">
        <div className="ns-hover-card-title-row">
          <span className={`ns-kind-pill is-${card.kind}`}>{KIND_LABELS[card.kind]}</span>
          <strong className="ns-hover-card-title">{card.title}</strong>
        </div>
        <span className="ns-hover-card-path" title={card.bookRelPath}>
          {card.bookRelPath}
        </span>
      </div>

      {card.aliases.length > 0 && (
        <div className="ns-hover-card-aliases">
          {card.aliases.slice(0, 5).map((alias) => (
            <span key={alias} className="ns-alias-chip">
              {alias}
            </span>
          ))}
        </div>
      )}

      <div className="ns-hover-card-summary">
        {card.summary || "暂无正文摘要，可点击下方按钮打开查看详情。"}
      </div>

      <div className="ns-hover-card-actions">
        <button
          type="button"
          className="ns-btn ns-btn-compact"
          onClick={() => onOpenNote(card.relPath, false)}
        >
          <BookOpen size={12} />
          <span>打开设定卡</span>
        </button>
        <button
          type="button"
          className="ns-btn ns-btn-compact"
          onClick={() => onOpenNote(card.relPath, true)}
        >
          <Columns2 size={12} />
          <span>分屏打开</span>
        </button>
      </div>
    </div>
  );
}

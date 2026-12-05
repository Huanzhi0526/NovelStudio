import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { BookOpen, Columns } from "@phosphor-icons/react";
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
  onClose?: () => void;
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
  onOpenNote,
  onClose
}: EntityHoverCardProps) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const cardWidth = 320;
  const margin = 12;

  const [pos, setPos] = useState<{ left: number; top: number }>({ left: margin, top: margin });

  useLayoutEffect(() => {
    if (!card) return;
    const winW = typeof window !== "undefined" ? window.innerWidth : 1280;
    const winH = typeof window !== "undefined" ? window.innerHeight : 800;
    const measuredH = cardRef.current?.getBoundingClientRect().height || 210;

    let left = card.anchorRect.left;
    if (left + cardWidth > winW - margin) {
      left = Math.max(margin, winW - cardWidth - margin);
    }
    if (left < margin) left = margin;

    const fitsBelow = card.anchorRect.bottom + 8 + measuredH <= winH - margin;
    const top = fitsBelow
      ? card.anchorRect.bottom + 8
      : Math.max(margin, card.anchorRect.top - measuredH - 8);

    setPos({ left, top });
  }, [card]);

  useEffect(() => {
    if (!card || !onClose) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (document.querySelector("dialog[open]")) return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [card, onClose]);

  if (!card) return null;

  return (
    <div
      ref={cardRef}
      className="ns-hover-card"
      style={{ left: `${pos.left}px`, top: `${pos.top}px`, width: `${cardWidth}px` }}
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
          <Columns size={12} />
          <span>分屏打开</span>
        </button>
      </div>
    </div>
  );
}

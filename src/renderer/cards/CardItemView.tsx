import { useEffect, useLayoutEffect, useRef, useState, type DragEvent } from "react";
import { createPortal } from "react-dom";
import {
  ArrowsOutSimple,
  CaretDown,
  CaretUp,
  DotsThree,
  FileText,
  PencilSimple,
  PushPin,
  PushPinSlash,
  Trash
} from "@phosphor-icons/react";
import { stripDocExtension } from "../../shared/doc-templates";
import {
  type BookCard,
  type BookCardOrigin
} from "../../shared/types";
import { PathToken } from "../components/ui";
import { CARD_DND_MIME } from "../stores/card-store";

export interface CardItemViewProps {
  card: BookCard;
  isFloating: boolean;
  canPinMore: boolean;
  onToggleFloating: (id: string) => void;
  onOpenDetailModal: (card: BookCard) => void;
  onDelete: (id: string) => Promise<unknown>;
  onRequestExportToMd: (card: BookCard) => void;
  onJumpOrigin: (origin: BookCardOrigin) => void;
}

function buildSparklinePath(points: ReadonlyArray<{ x: number; y: number }>): string {
  if (points.length < 2) return "";
  const w = 52;
  const h = 14;
  return points
    .map((pt, idx) => {
      const x = Math.max(0, Math.min(1, pt.x)) * w;
      const y = (1 - Math.max(0, Math.min(1, pt.y))) * h + 1;
      return `${idx === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

function formatOriginLabel(origin: BookCardOrigin): string {
  if (origin.kind === "doc-excerpt") {
    const base = stripDocExtension(origin.relPath.split("/").pop() ?? origin.relPath);
    return origin.createdAtLine ? `${base}:${origin.createdAtLine}` : base;
  }
  if (origin.kind === "doc-whole") {
    return stripDocExtension(origin.relPath.split("/").pop() ?? origin.relPath);
  }
  if (origin.kind === "storyline-export") {
    return `故事线 · ${origin.pageName}`;
  }
  return "";
}

export function CardItemView({
  card,
  isFloating,
  canPinMore,
  onToggleFloating,
  onOpenDetailModal,
  onDelete,
  onRequestExportToMd,
  onJumpOrigin
}: CardItemViewProps) {
  const [expanded, setExpanded] = useState(false);

  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null);
  const menuBtnRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const updateMenuPosition = () => {
    const btn = menuBtnRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const menuWidth = 152;
    const left = Math.max(8, Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 8));
    const spaceBelow = window.innerHeight - rect.bottom - 8;
    const top = spaceBelow < 130 && rect.top > 130 ? rect.top - 122 : rect.bottom + 4;
    setMenuPos({ top, left });
  };

  useLayoutEffect(() => {
    if (menuOpen) updateMenuPosition();
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && !menuBtnRef.current?.contains(target) && !menuRef.current?.contains(target)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setMenuOpen(false);
        requestAnimationFrame(() => menuBtnRef.current?.focus());
      }
    };
    document.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [menuOpen]);

  const handleDragStart = (e: DragEvent<HTMLElement>) => {
    e.dataTransfer.setData(CARD_DND_MIME, JSON.stringify({ cardId: card.id }));
    e.dataTransfer.setData("text/plain", card.title);
    e.dataTransfer.effectAllowed = "copy";
  };

  const isLongContent = card.content.length > 120 || card.content.split("\n").length > 4;
  const originLabel = formatOriginLabel(card.origin);
  const sparklinePath =
    card.origin.kind === "storyline-export" &&
    card.origin.sparklinePoints &&
    card.origin.sparklinePoints.length >= 2
      ? buildSparklinePath(card.origin.sparklinePoints)
      : "";

  return (
    <article
      className={`ns-card-item is-color-${card.color}`}
      draggable={true}
      onDragStart={handleDragStart}
      onDoubleClick={() => onOpenDetailModal(card)}
      title="双击编辑详情 · 可拖拽至故事线白板"
    >
      <div className="ns-card-item-header">
        <div className="ns-card-item-title">{card.title}</div>
        <div className="ns-card-item-actions">
          <button
            type="button"
            className="ns-icon-btn ns-card-pin-btn"
            onClick={() => onOpenDetailModal(card)}
            title="展开详情编辑"
            aria-label="展开编辑卡片"
          >
            <ArrowsOutSimple size={13} />
          </button>
          <button
            type="button"
            className={`ns-icon-btn ns-card-pin-btn ${isFloating ? "is-active" : ""}`}
            onClick={() => onToggleFloating(card.id)}
            title={
              isFloating
                ? "取消悬浮置顶"
                : canPinMore
                  ? "悬浮置顶到编辑区"
                  : "最多同时悬浮 3 张卡片"
            }
            aria-label={isFloating ? "取消悬浮置顶" : "悬浮置顶到编辑区"}
            aria-pressed={isFloating}
          >
            {isFloating ? <PushPinSlash size={13} /> : <PushPin size={13} />}
          </button>
          <button
            ref={menuBtnRef}
            type="button"
            className={`ns-icon-btn ${menuOpen ? "is-active" : ""}`}
            onClick={() => setMenuOpen((v) => !v)}
            aria-label="卡片更多操作"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
          >
            <DotsThree size={15} weight="bold" />
          </button>
        </div>
      </div>

      {card.content && (
        <div className={`ns-card-item-body ${!expanded && isLongContent ? "is-clamped" : ""}`}>
          {card.content}
        </div>
      )}

      {isLongContent && (
        <button
          type="button"
          className="ns-card-expand-btn"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? (
            <>
              <CaretUp size={11} />
              <span>收起</span>
            </>
          ) : (
            <>
              <CaretDown size={11} />
              <span>展开全文</span>
            </>
          )}
        </button>
      )}

      {card.tags.length > 0 && (
        <div className="ns-card-tags-row">
          {card.tags.map((tag) => (
            <span key={tag} className="ns-card-tag-pill">
              #{tag}
            </span>
          ))}
        </div>
      )}

      {card.origin.kind !== "manual" && originLabel && (
        <div className="ns-card-origin-row">
          <button
            type="button"
            className="ns-card-origin-btn"
            onClick={() => onJumpOrigin(card.origin)}
            title="点击跳转到来源位置"
          >
            {sparklinePath && (
              <svg
                className="ns-card-sparkline"
                viewBox="0 0 54 16"
                width="54"
                height="16"
                aria-hidden="true"
              >
                <path d={sparklinePath} fill="none" stroke="currentColor" strokeWidth="1.5" />
              </svg>
            )}
            <PathToken>{originLabel}</PathToken>
          </button>
        </div>
      )}

      {menuOpen &&
        menuPos &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            className="ns-book-context-popover"
            style={{ top: menuPos.top, left: menuPos.left }}
          >
            <button
              type="button"
              role="menuitem"
              className="ns-book-menu-item"
              onClick={() => {
                setMenuOpen(false);
                onOpenDetailModal(card);
              }}
            >
              <PencilSimple size={14} />
              <span>展开编辑</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="ns-book-menu-item"
              onClick={() => {
                setMenuOpen(false);
                onRequestExportToMd(card);
              }}
            >
              <FileText size={14} />
              <span>导出为文档 (.md)</span>
            </button>
            <hr className="ns-book-menu-sep" />
            <button
              type="button"
              role="menuitem"
              className="ns-book-menu-item is-danger"
              onClick={() => {
                setMenuOpen(false);
                void onDelete(card.id);
              }}
            >
              <Trash size={14} />
              <span>删除卡片</span>
            </button>
          </div>,
          document.body
        )}
    </article>
  );
}

import { useEffect, useLayoutEffect, useRef, useState, type DragEvent } from "react";
import { createPortal } from "react-dom";
import {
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
  BOOK_CARD_COLORS,
  type BookCard,
  type BookCardColor,
  type BookCardOrigin,
  type BookCardUpsertInput
} from "../../shared/types";
import { PathToken } from "../components/ui";
import { CARD_DND_MIME } from "../stores/card-store";

export interface CardItemViewProps {
  card: BookCard;
  isFloating: boolean;
  canPinMore: boolean;
  onToggleFloating: (id: string) => void;
  onSaveEdit: (input: BookCardUpsertInput) => Promise<unknown>;
  onDelete: (id: string) => Promise<unknown>;
  onExportToMd: (id: string) => Promise<unknown>;
  onJumpOrigin: (origin: BookCardOrigin) => void;
}

const COLOR_LABELS: Record<BookCardColor, string> = {
  yellow: "暖黄",
  blue: "浅蓝",
  green: "浅绿",
  pink: "柔粉",
  purple: "淡紫",
  gray: "素灰"
};

function parseTagsInput(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[,，\s]+/)
        .map((t) => t.trim())
        .filter(Boolean)
    )
  ).slice(0, 12);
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
  onSaveEdit,
  onDelete,
  onExportToMd,
  onJumpOrigin
}: CardItemViewProps) {
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState(card.title);
  const [draftContent, setDraftContent] = useState(card.content);
  const [draftColor, setDraftColor] = useState<BookCardColor>(card.color);
  const [draftTags, setDraftTags] = useState(card.tags.join(" "));
  const [saving, setSaving] = useState(false);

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

  const startEdit = () => {
    setDraftTitle(card.title);
    setDraftContent(card.content);
    setDraftColor(card.color);
    setDraftTags(card.tags.join(" "));
    setEditing(true);
    setMenuOpen(false);
  };

  const handleSave = async () => {
    const cleanTitle = draftTitle.trim() || "未命名卡片";
    setSaving(true);
    await onSaveEdit({
      id: card.id,
      title: cleanTitle,
      content: draftContent,
      color: draftColor,
      tags: parseTagsInput(draftTags)
    });
    setSaving(false);
    setEditing(false);
  };

  const handleDragStart = (e: DragEvent<HTMLElement>) => {
    if (editing) {
      e.preventDefault();
      return;
    }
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

  if (editing) {
    return (
      <div className={`ns-card-item is-editing is-color-${draftColor}`}>
        <input
          type="text"
          className="ns-input ns-card-edit-title"
          value={draftTitle}
          onChange={(e) => setDraftTitle(e.target.value)}
          placeholder="卡片标题…"
          disabled={saving}
        />
        <textarea
          className="ns-card-textarea"
          rows={4}
          value={draftContent}
          onChange={(e) => setDraftContent(e.target.value)}
          placeholder="记录灵感、要点或桥段…"
          disabled={saving}
        />
        <div className="ns-card-color-row" role="radiogroup" aria-label="选择卡片颜色">
          {BOOK_CARD_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={draftColor === c}
              aria-label={COLOR_LABELS[c]}
              title={COLOR_LABELS[c]}
              className={`ns-card-color-dot is-color-${c} ${draftColor === c ? "is-selected" : ""}`}
              onClick={() => setDraftColor(c)}
            />
          ))}
        </div>
        <input
          type="text"
          className="ns-input ns-card-tags-input"
          value={draftTags}
          onChange={(e) => setDraftTags(e.target.value)}
          placeholder="标签（空格或逗号分隔）"
          disabled={saving}
        />
        <div className="ns-card-edit-actions">
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            onClick={() => setEditing(false)}
            disabled={saving}
          >
            取消
          </button>
          <button
            type="button"
            className="ns-btn ns-btn-compact ns-btn-primary"
            onClick={() => void handleSave()}
            disabled={saving}
          >
            {saving ? "保存中…" : "保存"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <article
      className={`ns-card-item is-color-${card.color}`}
      draggable={!editing}
      onDragStart={handleDragStart}
      title="可拖拽至故事线白板"
    >
      <div className="ns-card-item-header">
        <div className="ns-card-item-title">{card.title}</div>
        <div className="ns-card-item-actions">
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
            <button type="button" role="menuitem" className="ns-book-menu-item" onClick={startEdit}>
              <PencilSimple size={14} />
              <span>编辑卡片</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="ns-book-menu-item"
              onClick={() => {
                setMenuOpen(false);
                void onExportToMd(card.id);
              }}
            >
              <FileText size={14} />
              <span>转为独立文档 (.md)</span>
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

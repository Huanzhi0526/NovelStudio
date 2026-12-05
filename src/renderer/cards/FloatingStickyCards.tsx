import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { CaretDown, CaretUp, DotsSixVertical, X } from "@phosphor-icons/react";
import { BOOK_CARD_COLORS, type BookCard, type BookCardColor } from "../../shared/types";
import { clampFloatingPosition, useCardStore } from "../stores/card-store";
import { useWorkspaceStore } from "../stores/workspace-store";

interface FloatingStickyCardItemProps {
  card: BookCard;
  position: { x: number; y: number };
  onMove: (id: string, pos: { x: number; y: number }) => void;
  onUnpin: (id: string) => void;
  onUpsert: (id: string, patch: { title: string; content: string; color: BookCardColor }) => void;
}

function FloatingStickyCardItem({
  card,
  position,
  onMove,
  onUnpin,
  onUpsert
}: FloatingStickyCardItemProps) {
  const [title, setTitle] = useState(card.title);
  const [content, setContent] = useState(card.content);
  const [collapsed, setCollapsed] = useState(false);

  const dirtyRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const latestRef = useRef({ title: card.title, content: card.content, color: card.color });
  latestRef.current = { title, content, color: card.color };

  useEffect(() => {
    if (!dirtyRef.current) {
      setTitle(card.title);
      setContent(card.content);
    }
  }, [card.id, card.title, card.content, card.updatedAt]);

  const flushSave = (overrideColor?: BookCardColor) => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const cur = latestRef.current;
    const cleanTitle = cur.title.trim() || card.title || "未命名卡片";
    if (!dirtyRef.current && !overrideColor) return;
    dirtyRef.current = false;
    onUpsert(card.id, {
      title: cleanTitle,
      content: cur.content,
      color: overrideColor ?? cur.color
    });
  };
  const flushSaveRef = useRef(flushSave);
  flushSaveRef.current = flushSave;

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
      flushSaveRef.current();
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const scheduleSave = () => {
    dirtyRef.current = true;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      flushSave();
    }, 450);
  };

  const clampedPos = clampFloatingPosition(position);

  const handleHeaderPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, input")) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = clampedPos.x;
    const origY = clampedPos.y;

    const onPointerMove = (ev: PointerEvent) => {
      const next = clampFloatingPosition({
        x: origX + (ev.clientX - startX),
        y: origY + (ev.clientY - startY)
      });
      onMove(card.id, next);
    };

    const onPointerUp = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      if (dragCleanupRef.current === cleanup) {
        dragCleanupRef.current = null;
      }
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
    };

    dragCleanupRef.current?.();
    dragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
  };

  return (
    <section
      className={`ns-floating-sticky-card is-color-${card.color} ${collapsed ? "is-collapsed" : ""}`}
      style={{ left: `${clampedPos.x}px`, top: `${clampedPos.y}px` }}
      aria-label={`悬浮便签：${card.title}`}
    >
      <div
        className="ns-floating-sticky-header"
        onPointerDown={handleHeaderPointerDown}
        title="按住拖动便签位置"
      >
        <DotsSixVertical size={13} className="ns-floating-drag-grip" />
        <input
          type="text"
          className="ns-floating-title-input"
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            scheduleSave();
          }}
          onBlur={() => flushSave()}
          placeholder="便签标题…"
          aria-label="悬浮便签标题"
        />
        <div className="ns-floating-header-actions">
          <button
            type="button"
            className="ns-icon-btn ns-floating-icon-btn"
            onClick={() => setCollapsed((v) => !v)}
            title={collapsed ? "展开便签" : "折叠便签"}
            aria-label={collapsed ? "展开便签" : "折叠便签"}
          >
            {collapsed ? <CaretDown size={12} /> : <CaretUp size={12} />}
          </button>
          <button
            type="button"
            className="ns-icon-btn ns-floating-icon-btn"
            onClick={() => {
              flushSave();
              onUnpin(card.id);
            }}
            title="取消置顶悬浮"
            aria-label="取消置顶悬浮"
          >
            <X size={12} />
          </button>
        </div>
      </div>

      {!collapsed && (
        <>
          <textarea
            className="ns-floating-body-textarea"
            value={content}
            onChange={(e) => {
              setContent(e.target.value);
              scheduleSave();
            }}
            onBlur={() => flushSave()}
            placeholder="记录随手要点，自动保存…"
            rows={5}
            aria-label="悬浮便签内容"
          />

          <div className="ns-floating-sticky-footer">
            <div className="ns-card-color-row" role="radiogroup" aria-label="切换便签颜色">
              {BOOK_CARD_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  role="radio"
                  aria-checked={card.color === c}
                  aria-label={`颜色 ${c}`}
                  className={`ns-card-color-dot is-color-${c} ${card.color === c ? "is-selected" : ""}`}
                  onClick={() => flushSave(c)}
                />
              ))}
            </div>
            <span className="ns-floating-autosave-hint">自动同步</span>
          </div>
        </>
      )}
    </section>
  );
}

export function FloatingStickyCards() {
  const viewMode = useWorkspaceStore((s) => s.viewMode);
  const cards = useCardStore((s) => s.cards);
  const floatingCardIds = useCardStore((s) => s.floatingCardIds);
  const floatingPositions = useCardStore((s) => s.floatingPositions);
  const setFloatingPosition = useCardStore((s) => s.setFloatingPosition);
  const unpinFloatingCard = useCardStore((s) => s.unpinFloatingCard);
  const upsertCard = useCardStore((s) => s.upsertCard);
  const [, setViewportTick] = useState(0);

  useEffect(() => {
    const onResize = () => {
      const curState = useCardStore.getState();
      for (const fid of curState.floatingCardIds) {
        const p = curState.floatingPositions[fid];
        if (!p) continue;
        const clamped = clampFloatingPosition(p);
        if (clamped.x !== p.x || clamped.y !== p.y) {
          curState.setFloatingPosition(fid, clamped);
        }
      }
      setViewportTick((v) => v + 1);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  if (viewMode !== "workbench" || floatingCardIds.length === 0) {
    return null;
  }

  const cardMap = new Map(cards.map((c) => [c.id, c]));
  const visibleIds = floatingCardIds.slice(0, 3);

  return (
    <div className="ns-floating-cards-layer" aria-label="置顶悬浮便签层">
      {visibleIds.map((id, idx) => {
        const card = cardMap.get(id);
        if (!card) return null;
        const pos = clampFloatingPosition(
          floatingPositions[id] ?? { x: 420 + idx * 24, y: 84 + idx * 36 }
        );
        return (
          <FloatingStickyCardItem
            key={card.id}
            card={card}
            position={pos}
            onMove={setFloatingPosition}
            onUnpin={unpinFloatingCard}
            onUpsert={(cardId, patch) => {
              void upsertCard({
                id: cardId,
                title: patch.title,
                content: patch.content,
                color: patch.color
              });
            }}
          />
        );
      })}
    </div>
  );
}

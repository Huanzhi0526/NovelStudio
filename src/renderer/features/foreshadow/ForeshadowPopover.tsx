import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Bookmark, BookmarksSimple, Trash, X } from "@phosphor-icons/react";
import type { ForeshadowItem } from "../../../shared/types";
import type { EditorSelectionRect } from "../../editor/plugin-types";

export interface ForeshadowPopoverState {
  open: boolean;
  existingItem?: ForeshadowItem;
  anchorText: string;
  contextBefore: string;
  contextAfter: string;
  anchorRect: EditorSelectionRect;
}

export interface ForeshadowPopoverProps {
  state: ForeshadowPopoverState | null;
  onClose: () => void;
  onSave: (note: string) => Promise<void>;
  onToggleStatus?: (item: ForeshadowItem) => Promise<void>;
  onDelete?: (item: ForeshadowItem) => Promise<void>;
}

export function ForeshadowPopover({
  state,
  onClose,
  onSave,
  onToggleStatus,
  onDelete
}: ForeshadowPopoverProps) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [pos, setPos] = useState({ left: 16, top: 16 });

  useEffect(() => {
    if (!state?.open) return;
    setNote(state.existingItem?.note ?? "");
    setSaving(false);
    const raf = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [state]);

  useLayoutEffect(() => {
    if (!state?.open) return;
    const width = 300;
    const margin = 12;
    const winW = typeof window !== "undefined" ? window.innerWidth : 1280;
    const winH = typeof window !== "undefined" ? window.innerHeight : 800;
    const measuredH = cardRef.current?.getBoundingClientRect().height || 170;

    let left = state.anchorRect.left;
    if (left + width > winW - margin) {
      left = Math.max(margin, winW - width - margin);
    }
    if (left < margin) left = margin;

    const fitsBelow = state.anchorRect.bottom + 8 + measuredH <= winH - margin;
    const top = fitsBelow
      ? state.anchorRect.bottom + 8
      : Math.max(margin, state.anchorRect.top - measuredH - 8);
    setPos({ left, top });
  }, [state]);

  useEffect(() => {
    if (!state?.open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (document.querySelector("dialog[open]")) return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      if (cardRef.current && !cardRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("mousedown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("mousedown", onPointerDown, true);
    };
  }, [state, onClose]);

  if (!state?.open) return null;

  const existing = state.existingItem;
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      await onSave(note);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      ref={cardRef}
      className="ns-foreshadow-popover"
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      role="dialog"
      aria-label={existing ? "编辑伏笔" : "标记伏笔"}
    >
      <div className="ns-foreshadow-popover-head">
        <span className="ns-foreshadow-popover-title">
          {existing ? <Bookmark size={14} /> : <BookmarksSimple size={14} />}
          <span>{existing ? "伏笔详情" : "标记伏笔"}</span>
        </span>
        <button
          type="button"
          className="ns-icon-btn"
          onClick={onClose}
          aria-label="关闭伏笔弹窗"
        >
          <X size={13} />
        </button>
      </div>

      <div className="ns-foreshadow-quote" title={state.anchorText}>
        “{state.anchorText}”
      </div>

      <form onSubmit={(e) => void handleSubmit(e)} className="ns-foreshadow-form">
        <input
          ref={inputRef}
          type="text"
          className="ns-input"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="顺手记一句备注（可直接回车保存）"
        />
        <div className="ns-foreshadow-popover-actions">
          {existing && onToggleStatus && (
            <button
              type="button"
              className="ns-btn ns-btn-compact"
              onClick={() => void onToggleStatus(existing)}
            >
              {existing.status === "open" ? "标为已回收" : "重新开启"}
            </button>
          )}
          {existing && onDelete && (
            <button
              type="button"
              className="ns-icon-btn"
              onClick={() => void onDelete(existing)}
              title="删除此伏笔"
              aria-label="删除伏笔"
            >
              <Trash size={13} />
            </button>
          )}
          <div className="ns-foreshadow-popover-spacer" />
          <button type="button" className="ns-btn ns-btn-compact" onClick={onClose}>
            取消
          </button>
          <button
            type="submit"
            className="ns-btn ns-btn-compact ns-btn-primary"
            disabled={saving}
          >
            {saving ? "保存中…" : "保存"}
          </button>
        </div>
      </form>
    </div>
  );
}

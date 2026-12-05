import { CaretDown, Check, GearSix } from "@phosphor-icons/react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { AssistantModeSpec } from "../../shared/types";
import { useAssistantStore } from "../stores/assistant-store";
import { useSettingsStore } from "../stores/settings-store";
import { AssistantModeIconGlyph } from "./AssistantModeIcon";

export interface AssistantModeSelectorProps {
  modes: readonly AssistantModeSpec[];
  activeModeId?: string;
  busy: boolean;
  bookKey?: string;
}

interface ModeMenuGeometry {
  top?: number;
  bottom?: number;
  left: number;
  width: number;
  maxHeight: number;
}

function computeModeMenuGeometry(rect: DOMRect, count: number): ModeMenuGeometry {
  const margin = 8;
  const width = Math.min(308, Math.max(252, window.innerWidth - margin * 2));
  const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin));
  const estHeight = Math.min(340, Math.max(140, count * 50 + 72));
  const spaceAbove = rect.top - margin;
  const spaceBelow = window.innerHeight - rect.bottom - margin;
  const openAbove = spaceAbove >= estHeight || spaceAbove >= spaceBelow;
  return openAbove
    ? { bottom: window.innerHeight - rect.top + 6, left, width, maxHeight: Math.max(140, Math.min(360, spaceAbove - 4)) }
    : { top: rect.bottom + 6, left, width, maxHeight: Math.max(140, Math.min(360, spaceBelow - 4)) };
}

export function AssistantModeSelector({ modes, activeModeId, busy, bookKey }: AssistantModeSelectorProps) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuId = useId();
  const [open, setOpen] = useState(false);
  const [geometry, setGeometry] = useState<ModeMenuGeometry | null>(null);

  const activeMode = modes.find((m) => m.id === activeModeId) ?? modes[0] ?? null;

  const updatePosition = useCallback(() => {
    if (triggerRef.current) {
      setGeometry(computeModeMenuGeometry(triggerRef.current.getBoundingClientRect(), modes.length));
    }
  }, [modes.length]);

  useLayoutEffect(() => {
    if (open) updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (ev: MouseEvent) => {
      const t = ev.target as Node | null;
      if (t && !triggerRef.current?.contains(t) && !menuRef.current?.contains(t)) setOpen(false);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        setOpen(false);
        requestAnimationFrame(() => triggerRef.current?.focus());
        return;
      }
      if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
        const items = Array.from(
          menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []
        );
        if (items.length === 0) return;
        ev.preventDefault();
        const curIdx = items.indexOf(document.activeElement as HTMLButtonElement);
        const delta = ev.key === "ArrowDown" ? 1 : -1;
        const nextIdx = curIdx < 0 ? 0 : (curIdx + delta + items.length) % items.length;
        items[nextIdx]?.focus();
      }
    };
    const onViewportChange = (ev: Event) => {
      if (ev.type === "scroll" && ev.target instanceof Node && menuRef.current?.contains(ev.target)) return;
      updatePosition();
    };
    document.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("scroll", onViewportChange, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("scroll", onViewportChange, true);
    };
  }, [open, updatePosition]);

  const handleSelectMode = async (modeId: string) => {
    setOpen(false);
    if (!busy && modeId !== activeMode?.id) await useAssistantStore.getState().setMode(modeId);
  };

  const portalTarget = triggerRef.current?.closest("dialog") ?? document.body;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`ns-asst-mode-pill ${open ? "is-open" : ""}`}
        disabled={busy || modes.length === 0}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title={
          busy
            ? "回复生成中暂不可切换创作模式"
            : activeMode
              ? `创作模式 · ${activeMode.name}：${activeMode.description}`
              : "切换创作模式"
        }
        onClick={() => setOpen((v) => !v)}
      >
        <AssistantModeIconGlyph icon={activeMode?.icon} size={12} weight="duotone" />
        <span className="ns-ellipsis">{activeMode?.name ?? "自由协作"}</span>
        <CaretDown size={10} weight="bold" aria-hidden="true" />
      </button>

      {open &&
        geometry &&
        createPortal(
          <div
            ref={menuRef}
            id={menuId}
            role="dialog"
            aria-label="选择创作模式"
            className="ns-asst-mode-popover"
            style={geometry}
          >
            <div className="ns-asst-mode-popover-head">切换创作模式</div>
            <div className="ns-asst-mode-list" role="listbox" aria-label="创作模式列表">
              {modes.map((mode) => {
                const selected = mode.id === activeMode?.id;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className={`ns-asst-mode-item ${selected ? "is-selected" : ""}`}
                    onClick={() => void handleSelectMode(mode.id)}
                  >
                    <span className="ns-asst-mode-item-icon">
                      <AssistantModeIconGlyph icon={mode.icon} size={14} weight={selected ? "duotone" : "regular"} />
                    </span>
                    <span className="ns-asst-mode-item-body">
                      <span className="ns-asst-mode-item-title">
                        <span>{mode.name}</span>
                        {!mode.builtIn && <span className="ns-badge is-accent">自定义</span>}
                        {mode.boundSkillIds.length > 0 && (
                          <span className="ns-badge">{mode.boundSkillIds.length} 技能</span>
                        )}
                      </span>
                      {mode.description && <span className="ns-asst-mode-item-desc">{mode.description}</span>}
                    </span>
                    {selected && <Check size={13} weight="bold" className="ns-asst-mode-check" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
            <div className="ns-asst-mode-popover-foot">
              <button
                type="button"
                className="ns-asst-mode-manage-btn"
                onClick={() => {
                  setOpen(false);
                  void useSettingsStore.getState().openModal("skills", bookKey);
                }}
              >
                <GearSix size={13} aria-hidden="true" />
                <span>管理模式与技能…</span>
              </button>
            </div>
          </div>,
          portalTarget
        )}
    </>
  );
}

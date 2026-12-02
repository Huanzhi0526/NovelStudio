import { Check } from "@phosphor-icons/react";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";

export interface FlatSelectOption { value: string; label: string; description?: string; disabled?: boolean; }
export interface FlatSelectGroup { label: string; options: readonly FlatSelectOption[]; }
export interface FlatSelectProps {
  value: string; onChange: (value: string) => void; options?: readonly FlatSelectOption[];
  groups?: readonly FlatSelectGroup[]; placeholder?: string; disabled?: boolean;
  compact?: boolean; ariaLabel?: string; id?: string; className?: string;
}
interface MenuGeometry { top?: number; bottom?: number; left: number; minWidth: number; maxWidth: number; maxHeight: number; }

function computeMenuGeometry(rect: DOMRect, optionCount: number): MenuGeometry {
  const desiredHeight = Math.min(280, Math.max(84, Math.min(optionCount, 8) * 32 + 12));
  const spaceBelow = window.innerHeight - rect.bottom - 8;
  const spaceAbove = rect.top - 8;
  const flipAbove = spaceBelow < desiredHeight && spaceAbove > spaceBelow;
  const minWidth = Math.max(rect.width, 132);
  const maxWidth = Math.min(360, window.innerWidth - 16);
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - minWidth - 8));
  return flipAbove
    ? { bottom: window.innerHeight - rect.top + 4, left, minWidth, maxWidth, maxHeight: Math.max(110, Math.min(280, spaceAbove)) }
    : { top: rect.bottom + 4, left, minWidth, maxWidth, maxHeight: Math.max(110, Math.min(280, spaceBelow)) };
}

export function FlatSelect({
  value,
  onChange,
  options,
  groups,
  placeholder = "请选择…",
  disabled = false,
  compact = false,
  ariaLabel,
  id,
  className = ""
}: FlatSelectProps) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const listboxId = useId();
  const [open, setOpen] = useState(false);
  const [highlightedIdx, setHighlightedIdx] = useState(-1);
  const [geometry, setGeometry] = useState<MenuGeometry | null>(null);

  const normalizedGroups = useMemo<readonly FlatSelectGroup[]>(
    () => (groups && groups.length > 0 ? groups : [{ label: "", options: options ?? [] }]),
    [groups, options]
  );
  const flatOptions = useMemo(() => normalizedGroups.flatMap((g) => g.options), [normalizedGroups]);
  const selectedOption = useMemo(() => flatOptions.find((o) => o.value === value) ?? null, [flatOptions, value]);

  const updatePosition = useCallback(() => {
    if (triggerRef.current) {
      setGeometry(computeMenuGeometry(triggerRef.current.getBoundingClientRect(), flatOptions.length));
    }
  }, [flatOptions.length]);

  const openMenu = useCallback(() => {
    if (disabled) return;
    const cur = flatOptions.findIndex((o) => o.value === value && !o.disabled);
    const first = flatOptions.findIndex((o) => !o.disabled);
    setHighlightedIdx(cur >= 0 ? cur : first);
    updatePosition();
    setOpen(true);
  }, [disabled, flatOptions, updatePosition, value]);

  const closeMenu = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) requestAnimationFrame(() => triggerRef.current?.focus());
  }, []);

  useLayoutEffect(() => {
    if (open) updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (ev: MouseEvent) => {
      const t = ev.target as Node | null;
      if (t && !triggerRef.current?.contains(t) && !menuRef.current?.contains(t)) closeMenu(false);
    };
    const onEscape = (ev: globalThis.KeyboardEvent) => {
      if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); closeMenu(true); }
    };
    const onViewportChange = (ev: Event) => {
      if (ev.type === "scroll" && ev.target instanceof Node && menuRef.current?.contains(ev.target)) return;
      updatePosition();
    };
    document.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("keydown", onEscape, true);
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("scroll", onViewportChange, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("keydown", onEscape, true);
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("scroll", onViewportChange, true);
    };
  }, [closeMenu, open, updatePosition]);

  const moveHighlight = (delta: number) => {
    if (flatOptions.length === 0) return;
    let next = highlightedIdx;
    for (let step = 0; step < flatOptions.length; step++) {
      next = (next + delta + flatOptions.length) % flatOptions.length;
      if (!flatOptions[next].disabled) { setHighlightedIdx(next); return; }
    }
  };

  const commitIdx = (idx: number) => {
    const opt = flatOptions[idx];
    if (!opt || opt.disabled) return;
    onChange(opt.value);
    closeMenu(true);
  };

  const handleKeyDown = (ev: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(ev.key)) { ev.preventDefault(); openMenu(); }
      return;
    }
    if (ev.key === "ArrowDown") { ev.preventDefault(); moveHighlight(1); }
    else if (ev.key === "ArrowUp") { ev.preventDefault(); moveHighlight(-1); }
    else if (ev.key === "Home") {
      ev.preventDefault();
      const first = flatOptions.findIndex((o) => !o.disabled);
      if (first >= 0) setHighlightedIdx(first);
    } else if (ev.key === "End") {
      ev.preventDefault();
      for (let i = flatOptions.length - 1; i >= 0; i--) {
        if (!flatOptions[i].disabled) { setHighlightedIdx(i); break; }
      }
    } else if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      if (highlightedIdx >= 0) commitIdx(highlightedIdx);
    }
  };

  const portalTarget = triggerRef.current?.closest("dialog") ?? document.body;
  let runningIdx = -1;

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={listboxId}
        disabled={disabled}
        className={["ns-ui-select-trigger", compact ? "is-compact" : "", open ? "is-open" : "", className].filter(Boolean).join(" ")}
        onClick={() => (open ? closeMenu(false) : openMenu())}
        onKeyDown={handleKeyDown}
      >
        <span className={`ns-ui-select-value ${selectedOption ? "" : "is-placeholder"}`}>
          {selectedOption ? selectedOption.label : placeholder}
        </span>
      </button>

      {open && geometry && createPortal(
        <div ref={menuRef} id={listboxId} role="listbox" aria-label={ariaLabel} className="ns-ui-select-popover" style={geometry}>
          {normalizedGroups.map((group) => (
            <div key={group.label || "__default"}>
              {group.label && <div className="ns-ui-select-group-label">{group.label}</div>}
              {group.options.map((opt) => {
                const idx = ++runningIdx;
                const isSelected = opt.value === value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    disabled={opt.disabled}
                    className={["ns-ui-select-option", isSelected ? "is-selected" : "", idx === highlightedIdx ? "is-highlighted" : ""].filter(Boolean).join(" ")}
                    onMouseEnter={() => setHighlightedIdx(idx)}
                    onClick={() => commitIdx(idx)}
                  >
                    <span className="ns-ui-select-option-main">
                      <span className="ns-ui-select-option-label">{opt.label}</span>
                      {opt.description && <span className="ns-ui-select-option-desc">{opt.description}</span>}
                    </span>
                    {isSelected && <Check size={13} weight="bold" className="ns-ui-select-check" />}
                  </button>
                );
              })}
            </div>
          ))}
        </div>,
        portalTarget
      )}
    </>
  );
}

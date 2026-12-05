import { CaretDown, SlidersHorizontal } from "@phosphor-icons/react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ExpansionTargetLength, ExpansionTriggerSyntax } from "../../shared/types";
import { ChannelTargetControls } from "../components/ChannelTargetControls";
import { SwitchToggle } from "../components/ui";
import { useEditorPrefsStore } from "../stores/editor-prefs-store";
import { useSettingsStore } from "../stores/settings-store";
import { computePopoverGeometry } from "./EditorAppearancePopovers";

const LENGTH_PILLS: ReadonlyArray<{ value: ExpansionTargetLength; label: string }> = [
  { value: "default", label: "精炼" },
  { value: "short", label: "短篇" },
  { value: "medium", label: "中等" },
  { value: "long", label: "长段" }
];

const SYNTAX_PILLS: ReadonlyArray<{ value: ExpansionTriggerSyntax; label: string }> = [
  { value: "double", label: "（（…））双括号" },
  { value: "prefixed", label: "（AI: …）前缀" },
  { value: "paren", label: "（…）单括号" }
];

export function EditorExpansionQuickPopover() {
  const expansionDefaultLength = useEditorPrefsStore((s) => s.expansionDefaultLength);
  const expansionSyntax = useEditorPrefsStore((s) => s.expansionSyntax);
  const expansionQuickMode = useEditorPrefsStore((s) => s.expansionQuickMode);
  const autoIncludeMaterials = useEditorPrefsStore((s) => s.autoIncludeMaterials);
  const expansionStylePrompt = useEditorPrefsStore((s) => s.expansionStylePrompt);

  const setExpansionDefaultLength = useEditorPrefsStore((s) => s.setExpansionDefaultLength);
  const setExpansionSyntax = useEditorPrefsStore((s) => s.setExpansionSyntax);
  const setExpansionQuickMode = useEditorPrefsStore((s) => s.setExpansionQuickMode);
  const setAutoIncludeMaterials = useEditorPrefsStore((s) => s.setAutoIncludeMaterials);
  const setExpansionStylePrompt = useEditorPrefsStore((s) => s.setExpansionStylePrompt);
  const openSettingsModal = useSettingsStore((s) => s.openModal);

  const [open, setOpen] = useState(false);
  const [geometry, setGeometry] = useState<{ top?: number; bottom?: number; left: number } | null>(
    null
  );

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const popoverId = useId();
  const styleFieldId = useId();

  const updatePosition = useCallback(() => {
    const anchor = triggerRef.current;
    if (!anchor) return;
    setGeometry(computePopoverGeometry(anchor.getBoundingClientRect(), 336, 430));
  }, []);

  useLayoutEffect(() => {
    if (open) {
      updatePosition();
    } else {
      setGeometry(null);
    }
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (ev: MouseEvent) => {
      const target = ev.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target) || triggerRef.current?.contains(target)) {
        return;
      }
      if (target instanceof Element && target.closest(".ns-ui-select-popover")) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        if (document.querySelector(".ns-ui-select-popover")) return;
        ev.preventDefault();
        ev.stopPropagation();
        setOpen(false);
        requestAnimationFrame(() => triggerRef.current?.focus());
      }
    };
    window.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", updatePosition);
    return () => {
      window.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", updatePosition);
    };
  }, [open, updatePosition]);

  const portalTarget = triggerRef.current?.closest("dialog") ?? document.body;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`ns-btn ns-btn-compact ns-expansion-caret-btn ${open ? "is-active" : ""}`}
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-label="扩写快捷设置"
        title="就近调整扩写模型、篇幅、语法与常驻文风"
        onClick={() => setOpen((prev) => !prev)}
      >
        <CaretDown size={11} weight="bold" aria-hidden="true" />
      </button>

      {open &&
        geometry &&
        createPortal(
          <div
            ref={popoverRef}
            id={popoverId}
            className="ns-expansion-quick-popover"
            style={geometry}
            aria-label="扩写快捷设置"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="ns-exp-quick-section">
              <span className="ns-appearance-section-label">扩写通道与模型</span>
              <ChannelTargetControls slot="expansion" compact placement="down" />
            </div>

            <div className="ns-exp-quick-section">
              <span className="ns-appearance-section-label">默认目标字数</span>
              <div className="ns-exp-quick-pills" role="group" aria-label="默认目标字数">
                {LENGTH_PILLS.map((opt) => {
                  const active = expansionDefaultLength === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={active}
                      className={`ns-exp-quick-pill ${active ? "is-active" : ""}`}
                      onClick={() => setExpansionDefaultLength(opt.value)}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="ns-exp-quick-section">
              <span className="ns-appearance-section-label">括号触发语法</span>
              <div className="ns-exp-quick-pills" role="group" aria-label="括号触发语法">
                {SYNTAX_PILLS.map((opt) => {
                  const active = expansionSyntax === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={active}
                      className={`ns-exp-quick-pill ${active ? "is-active" : ""}`}
                      onClick={() => setExpansionSyntax(opt.value)}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="ns-exp-quick-toggles">
              <SwitchToggle
                size="sm"
                checked={expansionQuickMode}
                onChange={setExpansionQuickMode}
                label="快捷原位流式扩写"
              />
              <SwitchToggle
                size="sm"
                checked={autoIncludeMaterials}
                onChange={setAutoIncludeMaterials}
                label="自动关联人设与大纲资料"
              />
            </div>

            <div className="ns-exp-quick-section">
              <div className="ns-exp-quick-label-row">
                <label className="ns-appearance-section-label" htmlFor={styleFieldId}>
                  常驻扩写文风要求
                </label>
                <span className="ns-exp-quick-counter">
                  {expansionStylePrompt.trim().length}/300
                </span>
              </div>
              <textarea
                id={styleFieldId}
                className="ns-exp-quick-textarea"
                rows={2}
                maxLength={300}
                value={expansionStylePrompt}
                onChange={(e) => setExpansionStylePrompt(e.target.value)}
                placeholder="例：冷峻克制、多用白描微动作、少心理旁白"
              />
            </div>

            <button
              type="button"
              className="ns-exp-quick-footer-btn"
              onClick={() => {
                setOpen(false);
                void openSettingsModal("editor");
              }}
            >
              <SlidersHorizontal size={13} aria-hidden="true" />
              <span>更多扩写与选区设置…</span>
            </button>
          </div>,
          portalTarget
        )}
    </>
  );
}

import { Check, Swatches, TextB, TextT } from "@phosphor-icons/react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FlatSelect, MinimalCheck, type FlatSelectGroup } from "../components/ui";
import { THEME_CATALOG } from "../layout/theme-catalog";
import {
  EDITOR_FONT_PRESETS,
  useEditorPrefsStore,
  type EditorFontPreset,
  type EditorGridLinesMode
} from "../stores/editor-prefs-store";
import { useWorkspaceStore } from "../stores/workspace-store";

export interface EditorAppearancePopoversProps {
  bookId?: string | null;
  bookRoot?: string;
}

type OpenPopoverKind = "font" | "background" | null;

interface PopoverGeometry {
  top?: number;
  bottom?: number;
  left: number;
}

const BUILTIN_FONT_OPTIONS: Array<{ value: string; label: string; description: string }> = [
  { value: "preset:sans", label: EDITOR_FONT_PRESETS.sans.label, description: EDITOR_FONT_PRESETS.sans.desc },
  {
    value: "preset:lxgw-wenkai",
    label: EDITOR_FONT_PRESETS["lxgw-wenkai"].label,
    description: EDITOR_FONT_PRESETS["lxgw-wenkai"].desc
  },
  {
    value: "preset:noto-serif",
    label: EDITOR_FONT_PRESETS["noto-serif"].label,
    description: EDITOR_FONT_PRESETS["noto-serif"].desc
  }
];

const GRID_LINE_OPTIONS: ReadonlyArray<{
  mode: EditorGridLinesMode;
  label: string;
}> = [
  { mode: "none", label: "无" },
  { mode: "solid", label: "实线" },
  { mode: "dashed", label: "虚线" }
];

const HAS_CJK_RE = /[\u4e00-\u9fff]/;

export function computePopoverGeometry(
  anchorRect: DOMRect,
  width: number,
  estHeight: number
): PopoverGeometry {
  const margin = 8;
  const maxLeft = Math.max(margin, window.innerWidth - width - margin);
  const left = Math.max(margin, Math.min(maxLeft, anchorRect.left));
  const spaceBelow = window.innerHeight - anchorRect.bottom - margin;
  const spaceAbove = anchorRect.top - margin;
  if (spaceBelow < estHeight && spaceAbove > spaceBelow) {
    return { bottom: window.innerHeight - anchorRect.top + 6, left };
  }
  return { top: anchorRect.bottom + 6, left };
}

function GridPreviewSvg({ mode }: { mode: EditorGridLinesMode }) {
  if (mode === "none") {
    return (
      <svg className="ns-grid-preview-svg" viewBox="0 0 56 32" aria-hidden="true">
        <rect x="6" y="7" width="26" height="3" rx="1.5" fill="currentColor" opacity="0.28" />
        <rect x="6" y="15" width="40" height="3" rx="1.5" fill="currentColor" opacity="0.22" />
        <rect x="6" y="23" width="32" height="3" rx="1.5" fill="currentColor" opacity="0.22" />
      </svg>
    );
  }
  return (
    <svg className="ns-grid-preview-svg" viewBox="0 0 56 32" aria-hidden="true">
      <line
        x1="4"
        y1="10"
        x2="52"
        y2="10"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeDasharray={mode === "dashed" ? "4 3" : undefined}
        opacity="0.65"
      />
      <line
        x1="4"
        y1="18"
        x2="52"
        y2="18"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeDasharray={mode === "dashed" ? "4 3" : undefined}
        opacity="0.65"
      />
      <line
        x1="4"
        y1="26"
        x2="52"
        y2="26"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeDasharray={mode === "dashed" ? "4 3" : undefined}
        opacity="0.65"
      />
    </svg>
  );
}

export function EditorAppearancePopovers({ bookId, bookRoot }: EditorAppearancePopoversProps) {
  const theme = useWorkspaceStore((s) => s.theme);
  const setTheme = useWorkspaceStore((s) => s.setTheme);

  const editorFontPreset = useEditorPrefsStore((s) => s.editorFontPreset);
  const customEditorFont = useEditorPrefsStore((s) => s.customEditorFont);
  const editorFontSize = useEditorPrefsStore((s) => s.editorFontSize);
  const editorLineHeight = useEditorPrefsStore((s) => s.editorLineHeight);
  const editorLineWidthPx = useEditorPrefsStore((s) => s.editorLineWidthPx);
  const editorBoldText = useEditorPrefsStore((s) => s.editorBoldText);
  const editorParagraphGap = useEditorPrefsStore((s) => s.editorParagraphGap);
  const editorGridLines = useEditorPrefsStore((s) => s.editorGridLines);
  const firstLineIndent = useEditorPrefsStore((s) => s.firstLineIndent);

  const setEditorFontPreset = useEditorPrefsStore((s) => s.setEditorFontPreset);
  const setCustomEditorFont = useEditorPrefsStore((s) => s.setCustomEditorFont);
  const setEditorFontSize = useEditorPrefsStore((s) => s.setEditorFontSize);
  const setEditorLineHeight = useEditorPrefsStore((s) => s.setEditorLineHeight);
  const setEditorLineWidthPx = useEditorPrefsStore((s) => s.setEditorLineWidthPx);
  const setEditorBoldText = useEditorPrefsStore((s) => s.setEditorBoldText);
  const setEditorParagraphGap = useEditorPrefsStore((s) => s.setEditorParagraphGap);
  const setEditorGridLines = useEditorPrefsStore((s) => s.setEditorGridLines);
  const toggleFirstLineIndent = useEditorPrefsStore((s) => s.toggleFirstLineIndent);

  const [openKind, setOpenKind] = useState<OpenPopoverKind>(null);
  const [geometry, setGeometry] = useState<PopoverGeometry | null>(null);
  const [localFonts, setLocalFonts] = useState<string[]>([]);
  const localFontsLoadedRef = useRef(false);

  const fontBtnRef = useRef<HTMLButtonElement | null>(null);
  const bgBtnRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const updatePosition = useCallback(() => {
    const anchor = openKind === "font" ? fontBtnRef.current : openKind === "background" ? bgBtnRef.current : null;
    if (!anchor) return;
    const width = openKind === "font" ? 296 : 284;
    const estHeight = openKind === "font" ? 310 : 276;
    setGeometry(computePopoverGeometry(anchor.getBoundingClientRect(), width, estHeight));
  }, [openKind]);

  useLayoutEffect(() => {
    if (openKind) {
      updatePosition();
    } else {
      setGeometry(null);
    }
  }, [openKind, updatePosition]);

  useEffect(() => {
    if (openKind !== "font" || localFontsLoadedRef.current) return;
    localFontsLoadedRef.current = true;
    const queryFn = (window as unknown as {
      queryLocalFonts?: () => Promise<Array<{ family: string }>>;
    }).queryLocalFonts;
    if (typeof queryFn !== "function") return;
    let cancelled = false;
    void queryFn()
      .then((fonts) => {
        if (cancelled || !Array.isArray(fonts)) return;
        const unique = new Set<string>();
        for (const f of fonts) {
          const name = f?.family?.trim();
          if (name) unique.add(name);
        }
        const sorted = Array.from(unique).sort((a, b) => {
          const aCjk = HAS_CJK_RE.test(a) ? 0 : 1;
          const bCjk = HAS_CJK_RE.test(b) ? 0 : 1;
          if (aCjk !== bCjk) return aCjk - bCjk;
          return a.localeCompare(b, "zh-CN");
        });
        setLocalFonts(sorted.slice(0, 100));
      })
      .catch(() => {
        // graceful fallback when local font permission is unavailable
      });
    return () => {
      cancelled = true;
    };
  }, [openKind]);

  useEffect(() => {
    if (!openKind) return;
    const onPointerDown = (ev: MouseEvent) => {
      const target = ev.target as Node | null;
      if (!target) return;
      if (
        popoverRef.current?.contains(target) ||
        fontBtnRef.current?.contains(target) ||
        bgBtnRef.current?.contains(target)
      ) {
        return;
      }
      // Allow interacting with FlatSelect portals opened from inside this popover
      if (target instanceof Element && target.closest(".ns-ui-select-popover")) {
        return;
      }
      setOpenKind(null);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        if (document.querySelector(".ns-ui-select-popover")) return;
        ev.preventDefault();
        ev.stopPropagation();
        setOpenKind(null);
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
  }, [openKind, updatePosition]);

  const fontGroups = useMemo<FlatSelectGroup[]>(() => {
    const groups: FlatSelectGroup[] = [{ label: "内置字体", options: BUILTIN_FONT_OPTIONS }];
    const localSet = new Set(localFonts);
    const localOptions = localFonts.map((family) => ({ value: `local:${family}`, label: family }));
    if (editorFontPreset === "custom" && customEditorFont.trim() && !localSet.has(customEditorFont.trim())) {
      localOptions.unshift({
        value: `local:${customEditorFont.trim()}`,
        label: customEditorFont.trim()
      });
    }
    if (localOptions.length > 0) {
      groups.push({ label: "本机字体", options: localOptions });
    }
    return groups;
  }, [customEditorFont, editorFontPreset, localFonts]);

  const fontSelectValue =
    editorFontPreset === "custom" && customEditorFont.trim()
      ? `local:${customEditorFont.trim()}`
      : `preset:${editorFontPreset === "custom" ? "sans" : editorFontPreset}`;

  const handleFontSelectChange = (val: string) => {
    if (val.startsWith("preset:")) {
      const preset = val.slice(7) as EditorFontPreset;
      setEditorFontPreset(preset);
      return;
    }
    if (val.startsWith("local:")) {
      const family = val.slice(6);
      setCustomEditorFont(family);
      setEditorFontPreset("custom");
    }
  };

  const widthSliderValue = editorLineWidthPx === 0 ? 1300 : editorLineWidthPx;
  const portalTarget =
    (openKind === "font" ? fontBtnRef.current : bgBtnRef.current)?.closest("dialog") ?? document.body;

  return (
    <div className="ns-appearance-triggers">
      <button
        ref={fontBtnRef}
        type="button"
        className={`ns-btn ns-btn-compact ns-appearance-btn ${openKind === "font" ? "is-active" : ""}`}
        aria-expanded={openKind === "font"}
        aria-haspopup="dialog"
        title="调整正文字体、字号、行高、行宽与段落排版"
        onClick={() => setOpenKind((cur) => (cur === "font" ? null : "font"))}
      >
        <TextT size={13} />
        <span className="ns-subbar-label">字体</span>
      </button>

      <button
        ref={bgBtnRef}
        type="button"
        className={`ns-btn ns-btn-compact ns-appearance-btn ${openKind === "background" ? "is-active" : ""}`}
        aria-expanded={openKind === "background"}
        aria-haspopup="dialog"
        title="切换稿纸配色主题与背景网格横线"
        onClick={() => setOpenKind((cur) => (cur === "background" ? null : "background"))}
      >
        <Swatches size={13} />
        <span className="ns-subbar-label">背景</span>
      </button>

      {openKind && geometry && createPortal(
        <div
          ref={popoverRef}
          className={`ns-appearance-popover ${openKind === "font" ? "is-font" : "is-bg"}`}
          style={geometry}
          role="dialog"
          aria-label={openKind === "font" ? "排版字体设置" : "背景与网格线设置"}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {openKind === "font" ? (
            <>
              <div className="ns-appearance-section-label">写作字体</div>
              <div className="ns-appearance-font-row">
                <FlatSelect
                  compact
                  value={fontSelectValue}
                  groups={fontGroups}
                  ariaLabel="选择正文字体"
                  className="ns-appearance-font-select"
                  onChange={handleFontSelectChange}
                />
                <button
                  type="button"
                  className={`ns-appearance-bold-btn ${editorBoldText ? "is-active" : ""}`}
                  aria-pressed={editorBoldText}
                  title="正文加粗"
                  aria-label="正文加粗"
                  onClick={() => setEditorBoldText(!editorBoldText)}
                >
                  <TextB size={14} weight="bold" />
                </button>
              </div>

              <div className="ns-appearance-slider-list">
                <label className="ns-appearance-slider-row">
                  <span className="ns-appearance-slider-name">字号</span>
                  <input
                    type="range"
                    min={14}
                    max={26}
                    step={0.5}
                    value={editorFontSize}
                    className="ns-appearance-slider"
                    onChange={(e) => setEditorFontSize(Number(e.target.value))}
                  />
                  <span className="ns-appearance-slider-val">{editorFontSize}px</span>
                </label>

                <label className="ns-appearance-slider-row">
                  <span className="ns-appearance-slider-name">行高</span>
                  <input
                    type="range"
                    min={1.5}
                    max={2.4}
                    step={0.05}
                    value={editorLineHeight}
                    className="ns-appearance-slider"
                    onChange={(e) => setEditorLineHeight(Number(e.target.value))}
                  />
                  <span className="ns-appearance-slider-val">{editorLineHeight.toFixed(2)}</span>
                </label>

                <div className="ns-appearance-slider-row">
                  <span className="ns-appearance-slider-name">行宽</span>
                  <input
                    type="range"
                    min={620}
                    max={1300}
                    step={20}
                    value={widthSliderValue}
                    aria-label="调整正文行宽"
                    className="ns-appearance-slider"
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setEditorLineWidthPx(val >= 1300 ? 0 : val);
                    }}
                  />
                  <button
                    type="button"
                    className={`ns-appearance-width-chip ${editorLineWidthPx === 0 ? "is-active" : ""}`}
                    title="点击切换铺满全宽"
                    onClick={() => setEditorLineWidthPx(editorLineWidthPx === 0 ? 900 : 0)}
                  >
                    {editorLineWidthPx === 0 ? "铺满" : `${editorLineWidthPx}px`}
                  </button>
                </div>
              </div>

              <div className="ns-appearance-checks">
                <MinimalCheck
                  checked={editorParagraphGap}
                  onChange={setEditorParagraphGap}
                  label="段间空行"
                />
                <MinimalCheck
                  checked={firstLineIndent}
                  onChange={() => void toggleFirstLineIndent(bookId, bookRoot)}
                  label="首行缩进（两字符）"
                />
              </div>
            </>
          ) : (
            <>
              <div className="ns-appearance-section-label">稿纸主题配色</div>
              <div className="ns-appearance-theme-grid">
                {THEME_CATALOG.map((item) => {
                  const isActive = theme === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-theme-preview={item.id}
                      className={`ns-appearance-theme-card ${isActive ? "is-active" : ""}`}
                      onClick={() => void setTheme(item.id)}
                    >
                      <span className="ns-theme-swatch" aria-hidden="true">
                        <span className="ns-theme-swatch-bg" />
                        <span className="ns-theme-swatch-accent" />
                      </span>
                      <span className="ns-appearance-theme-name">{item.label}</span>
                      {isActive && <Check size={12} weight="bold" className="ns-appearance-theme-check" />}
                    </button>
                  );
                })}
              </div>

              <div className="ns-appearance-section-label">背景网格线</div>
              <div className="ns-appearance-grid-options" role="radiogroup" aria-label="背景网格线">
                {GRID_LINE_OPTIONS.map((opt) => {
                  const isActive = editorGridLines === opt.mode;
                  return (
                    <button
                      key={opt.mode}
                      type="button"
                      role="radio"
                      aria-checked={isActive}
                      className={`ns-appearance-grid-card ${isActive ? "is-active" : ""}`}
                      onClick={() => setEditorGridLines(opt.mode)}
                    >
                      <GridPreviewSvg mode={opt.mode} />
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>,
        portalTarget
      )}
    </div>
  );
}

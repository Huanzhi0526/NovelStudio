import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { selectAll } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import { Ban, CheckSquare, Copy, Scissors } from "lucide-react";
import {
  EDITOR_MARK_COLORS,
  stripInlineColorTags,
  type EditorHeadingLevel,
  type EditorMarkColor
} from "../../shared/editor-formatting";
import { countNovelNetWords } from "../../shared/markdown-clean";
import { copyTextToClipboard } from "./cm6-setup";
import { getSelectionHeadingLevel } from "./extensions/writer-keymap";
import {
  computeFloatingBarPosition,
  type FloatingBarPosition
} from "./floating-bar-position";
import type {
  EditorFeaturePlugin,
  EditorSelectionActionContext,
  EditorSelectionRect
} from "./plugin-types";

export { computeFloatingBarPosition, type FloatingBarPosition };

const COLOR_LABELS: Record<EditorMarkColor, string> = {
  red: "红色标记",
  orange: "橙色标记",
  yellow: "黄色标记",
  green: "绿色标记",
  blue: "蓝色标记",
  purple: "紫色标记"
};

const HEADING_OPTIONS: ReadonlyArray<{ level: EditorHeadingLevel; label: string }> = [
  { level: 0, label: "正文" },
  { level: 3, label: "小标题" },
  { level: 2, label: "中标题" },
  { level: 1, label: "大标题" }
];

export interface SelectionFloatingBarProps {
  view: EditorView | null;
  plugins: readonly EditorFeaturePlugin[];
  relPath: string;
  bookRelPath: string;
  selectionTick: number;
  anchorPoint: { x: number; y: number } | null;
  disabled?: boolean;
  onApplyHeadingLevel: (level: EditorHeadingLevel) => void;
  onApplyColor: (color: EditorMarkColor | null) => void;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export function SelectionFloatingBar({
  view,
  plugins,
  relPath,
  bookRelPath,
  selectionTick,
  anchorPoint,
  disabled = false,
  onApplyHeadingLevel,
  onApplyColor,
  onClose,
  onNotify
}: SelectionFloatingBarProps) {
  const barRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<FloatingBarPosition>({ left: -9999, top: -9999, placedBelow: false });

  const selectionSnapshot = useMemo(() => {
    void selectionTick;
    if (!view || !anchorPoint || disabled) return null;

    const sel = view.state.selection.main;
    if (sel.empty) return null;

    const rawSelected = view.state.sliceDoc(sel.from, sel.to);
    const cleanSelected = stripInlineColorTags(rawSelected);
    if (!cleanSelected.trim()) return null;

    const cFrom = view.coordsAtPos(sel.from);
    const cTo = view.coordsAtPos(sel.to);
    const rectBase = cFrom ?? cTo;
    const anchorRect: EditorSelectionRect = rectBase
      ? {
          left: Math.min(cFrom?.left ?? rectBase.left, cTo?.left ?? rectBase.left),
          right: Math.max(cFrom?.right ?? rectBase.right, cTo?.right ?? rectBase.right),
          top: Math.min(cFrom?.top ?? rectBase.top, cTo?.top ?? rectBase.top),
          bottom: Math.max(cFrom?.bottom ?? rectBase.bottom, cTo?.bottom ?? rectBase.bottom)
        }
      : {
          left: anchorPoint.x,
          right: anchorPoint.x,
          top: anchorPoint.y,
          bottom: anchorPoint.y
        };

    return {
      from: sel.from,
      to: sel.to,
      rawSelected,
      cleanSelected,
      netWords: countNovelNetWords(cleanSelected),
      headingLevel: getSelectionHeadingLevel(view.state),
      anchorRect
    };
  }, [view, anchorPoint, disabled, selectionTick]);

  const isVisible = Boolean(selectionSnapshot);

  useLayoutEffect(() => {
    if (!selectionSnapshot || !anchorPoint || !barRef.current) return;
    const rect = barRef.current.getBoundingClientRect();
    const nextPos = computeFloatingBarPosition({
      selectionRect: selectionSnapshot.anchorRect,
      barWidth: rect.width || 300,
      barHeight: rect.height || 108,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      pointerPoint: anchorPoint
    });
    setPos(nextPos);
  }, [selectionSnapshot, anchorPoint]);

  useEffect(() => {
    if (!isVisible || !view) return;
    const scroller = view.scrollDOM;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (document.querySelector("dialog[open]")) return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (barRef.current?.contains(target)) return;
      onClose();
    };
    const onEditorKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") {
        onClose();
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("mousedown", onPointerDown, true);
    view.dom.addEventListener("keydown", onEditorKeyDown);
    scroller.addEventListener("scroll", onClose, { passive: true });
    window.addEventListener("resize", onClose);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("mousedown", onPointerDown, true);
      view.dom.removeEventListener("keydown", onEditorKeyDown);
      scroller.removeEventListener("scroll", onClose);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("blur", onClose);
    };
  }, [isVisible, view, onClose]);

  if (!view || !selectionSnapshot) return null;

  const actionContext: EditorSelectionActionContext = {
    view,
    relPath,
    bookRelPath,
    from: selectionSnapshot.from,
    to: selectionSnapshot.to,
    selectedText: selectionSnapshot.rawSelected,
    cleanSelectedText: selectionSnapshot.cleanSelected,
    anchorRect: selectionSnapshot.anchorRect,
    closeFloatingBar: onClose,
    notify: onNotify
  };

  const allPluginItems = plugins.flatMap((p) => p.selectionToolbarItems ?? []);
  const primaryTopItems = allPluginItems.filter(
    (item) => item.placement === "primary-top" && (!item.isVisible || item.isVisible(actionContext))
  );
  const bottomActionItems = allPluginItems.filter(
    (item) => item.placement !== "primary-top" && (!item.isVisible || item.isVisible(actionContext))
  );

  const handleCopy = async () => {
    const text = selectionSnapshot.cleanSelected || selectionSnapshot.rawSelected;
    const ok = await copyTextToClipboard(text);
    onNotify(ok ? "已复制选中内容" : "写入剪贴板失败");
    onClose();
  };

  const handleCut = async () => {
    const text = selectionSnapshot.cleanSelected || selectionSnapshot.rawSelected;
    const ok = await copyTextToClipboard(text);
    if (!ok) {
      onNotify("写入剪贴板失败");
      return;
    }
    view.dispatch({
      changes: { from: selectionSnapshot.from, to: selectionSnapshot.to, insert: "" },
      selection: { anchor: selectionSnapshot.from },
      userEvent: "delete.cut"
    });
    view.focus();
    onClose();
  };

  const handleSelectAll = () => {
    selectAll(view);
    view.focus();
    onClose();
  };

  const preventFocusLoss = (e: React.MouseEvent) => {
    e.preventDefault();
  };

  return (
    <div
      ref={barRef}
      className={`ns-floating-bar ${pos.placedBelow ? "is-below" : "is-above"}`}
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      role="toolbar"
      aria-label="选中文本操作栏"
      onMouseDown={preventFocusLoss}
    >
      {primaryTopItems.length > 0 && (
        <div className="ns-floating-primary-row">
          {primaryTopItems.map((item) => {
            const label = typeof item.label === "function" ? item.label(actionContext) : item.label;
            const title = typeof item.title === "function" ? item.title(actionContext) : item.title;
            return (
              <button
                key={item.id}
                type="button"
                className="ns-btn ns-btn-compact ns-btn-primary ns-floating-ai-btn"
                title={title}
                onClick={() => void item.onSelect(actionContext)}
              >
                {item.icon}
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      )}

      <div className="ns-floating-row ns-floating-stats-row">
        <span className="ns-floating-count">
          已选 {selectionSnapshot.netWords.toLocaleString("zh-CN")} 字
        </span>
        <div className="ns-floating-colors">
          <button
            type="button"
            className="ns-color-clear-btn"
            title="清除颜色标记"
            aria-label="清除颜色标记"
            onClick={() => onApplyColor(null)}
          >
            <Ban size={12} />
          </button>
          {EDITOR_MARK_COLORS.map((color) => (
            <button
              key={color}
              type="button"
              className={`ns-color-dot is-${color}`}
              title={COLOR_LABELS[color]}
              aria-label={COLOR_LABELS[color]}
              onClick={() => onApplyColor(color)}
            />
          ))}
        </div>
      </div>

      <div className="ns-floating-row">
        <div className="ns-segmented ns-floating-headings" role="group" aria-label="段落字号">
          {HEADING_OPTIONS.map((opt) => (
            <button
              key={opt.level}
              type="button"
              className={`ns-seg-btn ${selectionSnapshot.headingLevel === opt.level ? "is-active" : ""}`}
              onClick={() => onApplyHeadingLevel(opt.level)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <div className="ns-floating-row ns-floating-actions-row">
        <button type="button" className="ns-btn ns-btn-compact" onClick={() => void handleCut()}>
          <Scissors size={12} />
          <span>剪切</span>
        </button>
        <button type="button" className="ns-btn ns-btn-compact" onClick={() => void handleCopy()}>
          <Copy size={12} />
          <span>复制</span>
        </button>
        <button type="button" className="ns-btn ns-btn-compact" onClick={handleSelectAll}>
          <CheckSquare size={12} />
          <span>全选</span>
        </button>
        {bottomActionItems.map((item) => {
          const label = typeof item.label === "function" ? item.label(actionContext) : item.label;
          const title = typeof item.title === "function" ? item.title(actionContext) : item.title;
          return (
            <button
              key={item.id}
              type="button"
              className={`ns-btn ns-btn-compact ${item.variant === "primary" ? "ns-btn-primary" : ""}`}
              title={title}
              onClick={() => void item.onSelect(actionContext)}
            >
              {item.icon}
              <span>{label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

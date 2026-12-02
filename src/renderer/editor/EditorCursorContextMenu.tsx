import { selectAll } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import { CheckSquare, ClipboardText } from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { EditorHeadingLevel } from "../../shared/editor-formatting";
import { formatShortcut } from "../../shared/shortcut-label";
import { getSelectionHeadingLevel } from "./extensions/writer-keymap";
import { computeCursorContextMenuPosition } from "./floating-bar-position";

const HEADING_OPTIONS: ReadonlyArray<{ level: EditorHeadingLevel; label: string; title: string }> = [
  { level: 0, label: "正文", title: "正文段落" },
  { level: 3, label: "小", title: "小标题" },
  { level: 2, label: "中", title: "中标题" },
  { level: 1, label: "大", title: "大标题" }
];

export interface EditorCursorContextMenuProps {
  view: EditorView | null;
  anchorPoint: { x: number; y: number } | null;
  disabled?: boolean;
  onApplyHeadingLevel: (level: EditorHeadingLevel) => void;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export function EditorCursorContextMenu({
  view,
  anchorPoint,
  disabled = false,
  onApplyHeadingLevel,
  onClose,
  onNotify
}: EditorCursorContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: -9999, top: -9999 });

  const isVisible = Boolean(view && anchorPoint && !disabled);

  useLayoutEffect(() => {
    if (!isVisible || !anchorPoint || !menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    setPos(
      computeCursorContextMenuPosition({
        x: anchorPoint.x,
        y: anchorPoint.y,
        menuWidth: rect.width || 228,
        menuHeight: rect.height || 132,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight
      })
    );
  }, [isVisible, anchorPoint]);

  useEffect(() => {
    if (!isVisible || !view) return;
    const scroller = view.scrollDOM;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        const openDialog = document.querySelector("dialog[open]");
        if (openDialog && !openDialog.contains(view.dom)) return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (menuRef.current?.contains(target)) return;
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

  if (!isVisible || !view || !anchorPoint) return null;

  const headingLevel = getSelectionHeadingLevel(view.state);

  const handlePaste = async () => {
    const insertText = (text: string) => {
      if (!text) {
        onNotify("剪贴板为空");
        onClose();
        return;
      }
      const sel = view.state.selection.main;
      view.dispatch({
        changes: { from: sel.from, to: sel.to, insert: text },
        selection: { anchor: sel.from + text.length },
        userEvent: "input.paste"
      });
      view.focus();
      onClose();
    };

    try {
      const ipcClip = window.novelApi?.clipboard?.readText;
      if (ipcClip) {
        const res = await ipcClip();
        if (res.ok) {
          insertText(res.data);
          return;
        }
      }
    } catch {
      // fall through to navigator.clipboard
    }

    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.readText) {
        const text = await navigator.clipboard.readText();
        insertText(text);
        return;
      }
    } catch {
      // fall through to execCommand fallback
    }

    try {
      view.focus();
      const ok = document.execCommand("paste");
      if (!ok) {
        onNotify("请使用快捷键粘贴");
      }
    } catch {
      onNotify("请使用快捷键粘贴");
    }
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
      ref={menuRef}
      className="ns-editor-context-menu"
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      role="menu"
      aria-label="编辑器光标菜单"
      onMouseDown={preventFocusLoss}
    >
      <button
        type="button"
        role="menuitem"
        className="ns-ctx-item"
        onClick={() => void handlePaste()}
      >
        <ClipboardText size={14} />
        <span className="ns-ctx-item-label">粘贴</span>
        <span className="ns-ctx-shortcut">{formatShortcut("Mod+V")}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        className="ns-ctx-item"
        onClick={handleSelectAll}
      >
        <CheckSquare size={14} />
        <span className="ns-ctx-item-label">全选</span>
        <span className="ns-ctx-shortcut">{formatShortcut("Mod+A")}</span>
      </button>

      <div className="ns-ctx-sep" />

      <div className="ns-editor-ctx-heading-label">当前行字号</div>
      <div className="ns-segmented ns-floating-headings" role="group" aria-label="当前行字号">
        {HEADING_OPTIONS.map((opt) => (
          <button
            key={opt.level}
            type="button"
            title={opt.title}
            className={`ns-seg-btn ${headingLevel === opt.level ? "is-active" : ""}`}
            onClick={() => {
              onApplyHeadingLevel(opt.level);
              onClose();
            }}
          >
            {opt.label}
          </button>
        ))}
      </div>
    </div>
  );
}

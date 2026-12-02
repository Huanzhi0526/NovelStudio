import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { selectAll } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import { CheckSquare, ClipboardPaste } from "lucide-react";
import type { EditorHeadingLevel } from "../../shared/editor-formatting";
import { getSelectionHeadingLevel } from "./extensions/writer-keymap";
import { computeCursorContextMenuPosition } from "./floating-bar-position";

const HEADING_OPTIONS: ReadonlyArray<{ level: EditorHeadingLevel; label: string }> = [
  { level: 0, label: "正文" },
  { level: 3, label: "小标题" },
  { level: 2, label: "中标题" },
  { level: 1, label: "大标题" }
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
        if (document.querySelector("dialog[open]")) return;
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
        <ClipboardPaste size={13} />
        <span>粘贴</span>
      </button>
      <button
        type="button"
        role="menuitem"
        className="ns-ctx-item"
        onClick={handleSelectAll}
      >
        <CheckSquare size={13} />
        <span>全选</span>
      </button>

      <div className="ns-ctx-sep" />

      <div className="ns-editor-ctx-heading-label">当前行字号</div>
      <div className="ns-segmented ns-floating-headings" role="group" aria-label="当前行字号">
        {HEADING_OPTIONS.map((opt) => (
          <button
            key={opt.level}
            type="button"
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

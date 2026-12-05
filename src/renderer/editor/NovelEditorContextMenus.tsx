import { useCallback, useMemo, type MutableRefObject } from "react";
import type { EditorView } from "@codemirror/view";
import type { EditorHeadingLevel, EditorMarkColor } from "../../shared/editor-formatting";
import { EditorCursorContextMenu } from "./EditorCursorContextMenu";
import { applyColorMarkInView } from "./extensions/color-mark";
import { applyHeadingLevelInView } from "./extensions/writer-keymap";
import type { EditorFeaturePlugin } from "./plugin-types";
import { SelectionFloatingBar } from "./SelectionFloatingBar";
import type { EditorContextMenuState } from "./useNovelEditorLifecycle";

export interface NovelEditorContextMenusProps {
  mountedView: EditorView | null;
  viewRef: MutableRefObject<EditorView | null>;
  plugins: EditorFeaturePlugin[];
  relPath: string;
  bookRelPath: string;
  selectionTick: number;
  editorContextMenu: EditorContextMenuState;
  disabled: boolean;
  onSearchSelection: (text: string) => void;
  onCreateCardFromSelection: (clean: string, fromOff: number) => void;
  onQuickCreateEntity: (kind: "character" | "setting", clean: string) => void;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export function NovelEditorContextMenus({
  mountedView,
  viewRef,
  plugins,
  relPath,
  bookRelPath,
  selectionTick,
  editorContextMenu,
  disabled,
  onSearchSelection,
  onCreateCardFromSelection,
  onQuickCreateEntity,
  onClose,
  onNotify
}: NovelEditorContextMenusProps) {
  const applyHeading = useCallback(
    (level: EditorHeadingLevel) => {
      if (viewRef.current) {
        applyHeadingLevelInView(viewRef.current, level);
        viewRef.current.focus();
      }
    },
    [viewRef]
  );

  const applyColor = useCallback(
    (color: EditorMarkColor | null) => {
      if (viewRef.current) {
        applyColorMarkInView(viewRef.current, color);
        viewRef.current.focus();
      }
    },
    [viewRef]
  );

  const selectionAnchorPoint = useMemo(
    () =>
      editorContextMenu?.kind === "selection"
        ? { x: editorContextMenu.x, y: editorContextMenu.y }
        : null,
    [editorContextMenu?.kind, editorContextMenu?.x, editorContextMenu?.y]
  );

  const cursorAnchorPoint = useMemo(
    () =>
      editorContextMenu?.kind === "cursor"
        ? { x: editorContextMenu.x, y: editorContextMenu.y }
        : null,
    [editorContextMenu?.kind, editorContextMenu?.x, editorContextMenu?.y]
  );

  return (
    <>
      <SelectionFloatingBar
        view={mountedView}
        plugins={plugins}
        relPath={relPath}
        bookRelPath={bookRelPath}
        selectionTick={selectionTick}
        anchorPoint={selectionAnchorPoint}
        disabled={disabled}
        onApplyHeadingLevel={applyHeading}
        onApplyColor={applyColor}
        onSearchSelection={onSearchSelection}
        onCreateCardFromSelection={onCreateCardFromSelection}
        onQuickCreateEntity={onQuickCreateEntity}
        onClose={onClose}
        onNotify={onNotify}
      />
      <EditorCursorContextMenu
        view={mountedView}
        anchorPoint={cursorAnchorPoint}
        disabled={disabled}
        onApplyHeadingLevel={applyHeading}
        onClose={onClose}
        onNotify={onNotify}
      />
    </>
  );
}

import type { Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { ReactNode } from "react";

export interface EditorSelectionRect {
  left: number;
  top: number;
  bottom: number;
  right: number;
}

export interface EditorSelectionActionContext {
  view: EditorView;
  relPath: string;
  bookRelPath: string;
  from: number;
  to: number;
  selectedText: string;
  cleanSelectedText: string;
  anchorRect: EditorSelectionRect;
  closeFloatingBar: () => void;
  notify: (msg: string) => void;
}

export interface EditorSelectionToolbarContribution {
  id: string;
  label: string | ((ctx: EditorSelectionActionContext) => string);
  icon?: ReactNode;
  variant?: "default" | "primary";
  placement?: "primary-top" | "actions";
  title?: string | ((ctx: EditorSelectionActionContext) => string);
  isVisible?: (ctx: EditorSelectionActionContext) => boolean;
  onSelect: (ctx: EditorSelectionActionContext) => void | Promise<void>;
}

export interface EditorFeaturePlugin {
  id: string;
  cmExtensions?: () => Extension | Extension[];
  selectionToolbarItems?: EditorSelectionToolbarContribution[];
  overlaySlot?: ReactNode;
}

import type { EditorSelectionRect } from "./plugin-types";

export interface FloatingBarPosition {
  left: number;
  top: number;
  placedBelow: boolean;
}

export function computeFloatingBarPosition(params: {
  selectionRect: EditorSelectionRect;
  barWidth: number;
  barHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  margin?: number;
}): FloatingBarPosition {
  const margin = params.margin ?? 12;
  const centerX = (params.selectionRect.left + params.selectionRect.right) / 2;
  const maxLeft = Math.max(margin, params.viewportWidth - params.barWidth - margin);
  const left = Math.max(margin, Math.min(maxLeft, centerX - params.barWidth / 2));

  const aboveTop = params.selectionRect.top - params.barHeight - 10;
  if (aboveTop >= margin) {
    return { left, top: aboveTop, placedBelow: false };
  }
  const maxTop = Math.max(margin, params.viewportHeight - params.barHeight - margin);
  const belowTop = Math.min(maxTop, Math.max(margin, params.selectionRect.bottom + 10));
  return { left, top: belowTop, placedBelow: true };
}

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
  pointerPoint?: { x: number; y: number };
  margin?: number;
}): FloatingBarPosition {
  const margin = params.margin ?? 12;
  const maxLeft = Math.max(margin, params.viewportWidth - params.barWidth - margin);
  const maxTop = Math.max(margin, params.viewportHeight - params.barHeight - margin);

  if (params.pointerPoint) {
    const left = Math.max(margin, Math.min(maxLeft, params.pointerPoint.x - params.barWidth / 2));
    const selHeight = params.selectionRect.bottom - params.selectionRect.top;
    if (selHeight <= 48) {
      const belowTop = Math.max(params.pointerPoint.y + 8, params.selectionRect.bottom + 8);
      if (belowTop <= maxTop) {
        return { left, top: belowTop, placedBelow: true };
      }
      const aboveTop = Math.min(
        params.pointerPoint.y - params.barHeight - 8,
        params.selectionRect.top - params.barHeight - 8
      );
      if (aboveTop >= margin) {
        return { left, top: aboveTop, placedBelow: false };
      }
    }

    const pointerBelowTop = params.pointerPoint.y + 8;
    if (pointerBelowTop <= maxTop) {
      return { left, top: pointerBelowTop, placedBelow: true };
    }
    const pointerAboveTop = Math.max(margin, params.pointerPoint.y - params.barHeight - 8);
    return { left, top: pointerAboveTop, placedBelow: false };
  }

  const centerX = (params.selectionRect.left + params.selectionRect.right) / 2;
  const left = Math.max(margin, Math.min(maxLeft, centerX - params.barWidth / 2));

  const aboveTop = params.selectionRect.top - params.barHeight - 10;
  if (aboveTop >= margin) {
    return { left, top: aboveTop, placedBelow: false };
  }
  const belowTop = Math.min(maxTop, Math.max(margin, params.selectionRect.bottom + 10));
  return { left, top: belowTop, placedBelow: true };
}

export function computeCursorContextMenuPosition(params: {
  x: number;
  y: number;
  menuWidth: number;
  menuHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  margin?: number;
}): { left: number; top: number } {
  const margin = params.margin ?? 12;
  const maxLeft = Math.max(margin, params.viewportWidth - params.menuWidth - margin);
  const maxTop = Math.max(margin, params.viewportHeight - params.menuHeight - margin);
  return {
    left: Math.max(margin, Math.min(maxLeft, params.x)),
    top: Math.max(margin, Math.min(maxTop, params.y))
  };
}

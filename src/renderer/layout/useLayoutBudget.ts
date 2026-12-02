import { useEffect, useState, type RefObject } from "react";

export const MIN_EDITOR_BUDGET_PX = 420;
export const SIDEBAR_MAX_RATIO = 0.42;
export const SIDEBAR_COLLAPSE_THRESHOLD_PX = 130;

export function clampSidebarWidth(
  rawWidth: number,
  minWidth: number,
  viewportWidth: number
): number {
  const safeViewport = viewportWidth > 0 ? viewportWidth : 1280;
  const maxWidth = Math.max(minWidth, Math.floor(safeViewport * SIDEBAR_MAX_RATIO));
  return Math.min(maxWidth, Math.max(minWidth, Math.round(rawWidth)));
}

export function shouldCollapseSidebarOnDrag(rawWidth: number): boolean {
  return rawWidth < SIDEBAR_COLLAPSE_THRESHOLD_PX;
}

export interface LayoutBudgetResult {
  rightOverlay: boolean;
  autoCollapsedLeft: boolean;
}

export function computeLayoutBudget(params: {
  containerWidth: number;
  leftWidth: number;
  rightWidth: number;
  leftOpen: boolean;
  rightOpen: boolean;
}): LayoutBudgetResult {
  const { containerWidth, leftWidth, rightWidth, leftOpen, rightOpen } = params;
  if (containerWidth <= 0) {
    return { rightOverlay: false, autoCollapsedLeft: false };
  }

  const effectiveLeftW = leftOpen ? leftWidth : 0;
  const rightOverlay =
    rightOpen && containerWidth < effectiveLeftW + rightWidth + MIN_EDITOR_BUDGET_PX;

  const rightFlowW = rightOpen && !rightOverlay ? rightWidth : 0;
  const autoCollapsedLeft =
    leftOpen && containerWidth < leftWidth + rightFlowW + MIN_EDITOR_BUDGET_PX;

  return { rightOverlay, autoCollapsedLeft };
}

export function useLayoutBudget(params: {
  containerRef: RefObject<HTMLElement | null>;
  leftWidth: number;
  rightWidth: number;
  leftOpen: boolean;
  rightOpen: boolean;
}): LayoutBudgetResult {
  const { containerRef, leftWidth, rightWidth, leftOpen, rightOpen } = params;
  const [containerWidth, setContainerWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1280
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const update = () => {
      const w = Math.floor(el.getBoundingClientRect().width);
      if (w > 0) setContainerWidth(w);
    };

    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [containerRef]);

  return computeLayoutBudget({
    containerWidth,
    leftWidth,
    rightWidth,
    leftOpen,
    rightOpen
  });
}

export function useIsNarrowElement(
  ref: RefObject<HTMLElement | null>,
  thresholdPx: number,
  resetKey?: string
): boolean {
  const [isNarrow, setIsNarrow] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const w = Math.floor(el.getBoundingClientRect().width);
      if (w > 0) setIsNarrow(w < thresholdPx);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, thresholdPx, resetKey]);

  return isNarrow;
}

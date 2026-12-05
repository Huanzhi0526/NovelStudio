import { useEffect, useState, type RefObject } from "react";

export const MIN_EDITOR_BUDGET_PX = 420;
export const RIGHT_UTILITY_RAIL_PX = 44;
export const RIGHT_SIDEBAR_MIN_WIDTH_PX = 240;
export const SIDEBAR_MAX_RATIO = 0.42;
export const SIDEBAR_COLLAPSE_THRESHOLD_PX = 130;

export function clampSidebarWidth(
  rawWidth: number,
  minWidth: number,
  viewportWidth: number,
  opts?: {
    otherSidebarWidth?: number;
    otherSidebarOpen?: boolean;
    reservedRailPx?: number;
  }
): number {
  const safeViewport = viewportWidth > 0 ? viewportWidth : 1280;
  const ratioCap = Math.floor(safeViewport * SIDEBAR_MAX_RATIO);
  const otherW = opts?.otherSidebarOpen ? (opts.otherSidebarWidth ?? 0) : 0;
  const railW = opts?.reservedRailPx ?? RIGHT_UTILITY_RAIL_PX;
  const editorSafeCap = safeViewport - otherW - railW - MIN_EDITOR_BUDGET_PX;
  const maxWidth = Math.max(minWidth, Math.min(ratioCap, editorSafeCap));
  return Math.min(maxWidth, Math.max(minWidth, Math.round(rawWidth)));
}

export function shouldCollapseSidebarOnDrag(rawWidth: number): boolean {
  return rawWidth < SIDEBAR_COLLAPSE_THRESHOLD_PX;
}

export interface LayoutBudgetResult {
  rightOverlay: boolean;
  autoCollapsedLeft: boolean;
}

export interface DockedLayoutBudgetResult extends LayoutBudgetResult {
  effectiveRightWidth: number;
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

/**
 * Keeps the right sidebar docked in normal flex flow whenever the window can fit
 * the minimum right sidebar (240px) + rail (44px) + editor budget (420px),
 * so dragging or resizing pushes and reflows editor prose instead of occluding it.
 */
export function computeDockedLayoutBudget(params: {
  containerWidth: number;
  leftWidth: number;
  rightWidth: number;
  leftOpen: boolean;
  rightOpen: boolean;
}): DockedLayoutBudgetResult {
  const { containerWidth, leftWidth, rightWidth, leftOpen, rightOpen } = params;
  if (containerWidth <= 0 || !rightOpen) {
    const autoCollapsedLeft =
      containerWidth > 0 &&
      leftOpen &&
      containerWidth < leftWidth + RIGHT_UTILITY_RAIL_PX + MIN_EDITOR_BUDGET_PX;
    return {
      rightOverlay: false,
      autoCollapsedLeft,
      effectiveRightWidth: rightWidth
    };
  }

  const maxRightWithLeft =
    containerWidth -
    (leftOpen ? leftWidth : 0) -
    RIGHT_UTILITY_RAIL_PX -
    MIN_EDITOR_BUDGET_PX;
  if (maxRightWithLeft >= RIGHT_SIDEBAR_MIN_WIDTH_PX) {
    return {
      rightOverlay: false,
      autoCollapsedLeft: false,
      effectiveRightWidth: Math.max(
        RIGHT_SIDEBAR_MIN_WIDTH_PX,
        Math.min(rightWidth, maxRightWithLeft)
      )
    };
  }

  const maxRightAlone = containerWidth - RIGHT_UTILITY_RAIL_PX - MIN_EDITOR_BUDGET_PX;
  if (maxRightAlone >= RIGHT_SIDEBAR_MIN_WIDTH_PX) {
    return {
      rightOverlay: false,
      autoCollapsedLeft: leftOpen,
      effectiveRightWidth: Math.max(
        RIGHT_SIDEBAR_MIN_WIDTH_PX,
        Math.min(rightWidth, maxRightAlone)
      )
    };
  }

  return {
    rightOverlay: true,
    autoCollapsedLeft: leftOpen,
    effectiveRightWidth: Math.min(rightWidth, Math.max(RIGHT_SIDEBAR_MIN_WIDTH_PX, containerWidth - RIGHT_UTILITY_RAIL_PX))
  };
}

export function useLayoutBudget(params: {
  containerRef: RefObject<HTMLElement | null>;
  leftWidth: number;
  rightWidth: number;
  leftOpen: boolean;
  rightOpen: boolean;
  mountKey?: unknown;
}): DockedLayoutBudgetResult {
  const { containerRef, leftWidth, rightWidth, leftOpen, rightOpen, mountKey } = params;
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
  }, [containerRef, mountKey]);

  return computeDockedLayoutBudget({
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

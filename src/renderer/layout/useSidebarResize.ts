import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { shouldCollapseSidebarOnDrag } from "./useLayoutBudget";

export interface UseSidebarResizeOptions {
  side: "left" | "right";
  width: number;
  setWidth: (width: number) => void;
  onAutoCollapse: () => void;
}

export function useSidebarResize({
  side,
  width,
  setWidth,
  onAutoCollapse
}: UseSidebarResizeOptions) {
  const [isResizing, setIsResizing] = useState(false);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
    };
  }, []);

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    cleanupRef.current?.();

    const startX = e.clientX;
    const startWidth = width;
    let rafId = 0;
    let latestX = startX;
    let active = true;

    setIsResizing(true);
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const cleanup = () => {
      if (!active) return;
      active = false;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      setIsResizing(false);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", cleanup);
      window.removeEventListener("pointercancel", cleanup);
      if (cleanupRef.current === cleanup) {
        cleanupRef.current = null;
      }
    };

    const applyFrame = () => {
      rafId = 0;
      if (!active) return;
      const delta = side === "left" ? latestX - startX : startX - latestX;
      const rawWidth = startWidth + delta;
      if (shouldCollapseSidebarOnDrag(rawWidth)) {
        cleanup();
        onAutoCollapse();
        return;
      }
      setWidth(rawWidth);
    };

    const onMove = (ev: PointerEvent) => {
      latestX = ev.clientX;
      if (!rafId) {
        rafId = requestAnimationFrame(applyFrame);
      }
    };

    cleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", cleanup);
    window.addEventListener("pointercancel", cleanup);
  };

  return { isResizing, handlePointerDown };
}

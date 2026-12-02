import { describe, expect, it } from "vitest";
import { formatShortcut, matchGlobalWorkbenchShortcut } from "../src/shared/shortcut-label";
import {
  clampSidebarWidth,
  computeLayoutBudget,
  MIN_EDITOR_BUDGET_PX,
  shouldCollapseSidebarOnDrag
} from "../src/renderer/layout/useLayoutBudget";

describe("shortcut-label & matchGlobalWorkbenchShortcut", () => {
  it("formats platform-specific shortcuts with macOS symbols and Ctrl fallback", () => {
    expect(formatShortcut("Mod+P", "MacIntel")).toBe("⌘P");
    expect(formatShortcut("Mod+Shift+Enter", "MacIntel")).toBe("⌘⇧↵");
    expect(formatShortcut("Mod+Enter", "MacIntel")).toBe("⌘↵");
    expect(formatShortcut("Alt+B", "MacIntel")).toBe("⌥B");

    expect(formatShortcut("Mod+P", "Linux x86_64")).toBe("Ctrl+P");
    expect(formatShortcut("Mod+Shift+Enter", "Win32")).toBe("Ctrl+Shift+↵");
    expect(formatShortcut("Alt+B", "Linux x86_64")).toBe("Alt+B");
    expect(formatShortcut("F11", "Linux x86_64")).toBe("F11");
  });

  it("never intercepts Ctrl+Shift+Z or Cmd+Shift+Z for focus mode (reserved for editor redo)", () => {
    expect(
      matchGlobalWorkbenchShortcut({
        key: "Z",
        ctrlKey: true,
        metaKey: false,
        shiftKey: true,
        altKey: false
      })
    ).toBeNull();

    expect(
      matchGlobalWorkbenchShortcut({
        key: "z",
        ctrlKey: false,
        metaKey: true,
        shiftKey: true,
        altKey: false
      })
    ).toBeNull();
  });

  it("matches F11 and Mod+Shift+Enter for focus mode and ignores defaultPrevented events", () => {
    expect(
      matchGlobalWorkbenchShortcut({
        key: "F11",
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        altKey: false
      })
    ).toBe("toggle-focus");

    expect(
      matchGlobalWorkbenchShortcut({
        key: "Enter",
        ctrlKey: true,
        metaKey: false,
        shiftKey: true,
        altKey: false
      })
    ).toBe("toggle-focus");

    expect(
      matchGlobalWorkbenchShortcut({
        key: "Enter",
        ctrlKey: false,
        metaKey: true,
        shiftKey: true,
        altKey: false
      })
    ).toBe("toggle-focus");

    expect(
      matchGlobalWorkbenchShortcut({
        key: "p",
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        defaultPrevented: true
      })
    ).toBeNull();
  });
});

describe("computeLayoutBudget & sidebar damping resize", () => {
  it("keeps both sidebars docked when editor retains >= 420px", () => {
    expect(MIN_EDITOR_BUDGET_PX).toBe(420);
    // 268 + 336 + 420 = 1024
    expect(
      computeLayoutBudget({
        containerWidth: 1024,
        leftWidth: 268,
        rightWidth: 336,
        leftOpen: true,
        rightOpen: true
      })
    ).toEqual({ rightOverlay: false, autoCollapsedLeft: false });
  });

  it("switches right assistant to overlay first between 688px and 1023px", () => {
    expect(
      computeLayoutBudget({
        containerWidth: 960,
        leftWidth: 268,
        rightWidth: 336,
        leftOpen: true,
        rightOpen: true
      })
    ).toEqual({ rightOverlay: true, autoCollapsedLeft: false });
  });

  it("auto-collapses left sidebar when container drops below leftWidth + 420px", () => {
    // 268 + 420 = 688
    expect(
      computeLayoutBudget({
        containerWidth: 680,
        leftWidth: 268,
        rightWidth: 336,
        leftOpen: true,
        rightOpen: true
      })
    ).toEqual({ rightOverlay: true, autoCollapsedLeft: true });
  });

  it("allows sidebar dragging up to 42% of viewport width and auto-collapses below 130px", () => {
    expect(clampSidebarWidth(900, 180, 1600)).toBe(672); // 1600 * 0.42 = 672
    expect(clampSidebarWidth(150, 180, 1600)).toBe(180);
    expect(shouldCollapseSidebarOnDrag(129)).toBe(true);
    expect(shouldCollapseSidebarOnDrag(130)).toBe(false);
  });
});

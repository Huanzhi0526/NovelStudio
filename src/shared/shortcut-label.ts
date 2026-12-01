export interface ShortcutKeyEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented?: boolean;
}

export type WorkbenchShortcutAction =
  | "command-palette"
  | "sidebar-search"
  | "sidebar-kb"
  | "toggle-board"
  | "toggle-focus"
  | "save-active"
  | "escape";

export function detectIsMacPlatform(platform?: string): boolean {
  const target =
    platform ?? (typeof navigator !== "undefined" ? navigator.platform || navigator.userAgent : "");
  return /mac|iphone|ipad|ipod/i.test(target);
}

const TOKEN_DISPLAY_MAC: Record<string, string> = {
  mod: "⌘",
  ctrl: "⌃",
  control: "⌃",
  alt: "⌥",
  option: "⌥",
  shift: "⇧",
  enter: "↵",
  return: "↵",
  esc: "Esc",
  escape: "Esc"
};

const TOKEN_DISPLAY_DEFAULT: Record<string, string> = {
  mod: "Ctrl",
  ctrl: "Ctrl",
  control: "Ctrl",
  alt: "Alt",
  option: "Alt",
  shift: "Shift",
  enter: "↵",
  return: "↵",
  esc: "Esc",
  escape: "Esc"
};

export function formatShortcut(spec: string, platform?: string): string {
  const isMac = detectIsMacPlatform(platform);
  const map = isMac ? TOKEN_DISPLAY_MAC : TOKEN_DISPLAY_DEFAULT;
  const parts = spec
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);

  const formatted = parts.map((part) => {
    const key = part.toLowerCase();
    if (map[key]) return map[key];
    return part.length === 1 ? part.toUpperCase() : part;
  });

  return isMac ? formatted.join("") : formatted.join("+");
}

export function matchGlobalWorkbenchShortcut(
  e: ShortcutKeyEvent
): WorkbenchShortcutAction | null {
  if (e.defaultPrevented) return null;
  const mod = e.ctrlKey || e.metaKey;
  const lower = e.key.toLowerCase();

  if (mod && !e.shiftKey && !e.altKey && lower === "p") {
    return "command-palette";
  }
  if (mod && e.shiftKey && !e.altKey && lower === "f") {
    return "sidebar-search";
  }
  if (mod && e.shiftKey && !e.altKey && lower === "k") {
    return "sidebar-kb";
  }
  if (e.altKey && !mod && !e.shiftKey && lower === "b") {
    return "toggle-board";
  }
  if (e.key === "F11" || (mod && e.shiftKey && !e.altKey && lower === "enter")) {
    return "toggle-focus";
  }
  if (mod && !e.shiftKey && !e.altKey && lower === "s") {
    return "save-active";
  }
  if (e.key === "Escape" && !mod && !e.shiftKey && !e.altKey) {
    return "escape";
  }
  return null;
}

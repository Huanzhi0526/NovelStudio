import type { ThemeMode } from "./types";

export const TOPBAR_HEIGHT_PX = 40;

export interface TitleBarOverlayColors {
  color: string;
  symbolColor: string;
}

/**
 * Exact `--bg-surface` and `--text-secondary` hex values from `tokens.css`
 * so the native Windows `titleBarOverlay` matches the 40px topbar seamlessly.
 */
const TITLE_BAR_OVERLAY_BY_THEME: Record<ThemeMode, TitleBarOverlayColors> = {
  cornflower: { color: "#ffffff", symbolColor: "#4a5574" },
  bamboo: { color: "#f8fcf9", symbolColor: "#435c50" },
  iris: { color: "#fdfcff", symbolColor: "#534970" },
  light: { color: "#fffdf9", symbolColor: "#545d68" },
  sepia: { color: "#f8f2e4", symbolColor: "#685743" },
  dark: { color: "#1b1f2e", symbolColor: "#b3bdd6" }
};

export function getTitleBarOverlayColors(theme: ThemeMode): TitleBarOverlayColors {
  return TITLE_BAR_OVERLAY_BY_THEME[theme] ?? TITLE_BAR_OVERLAY_BY_THEME.cornflower;
}

export function getMainWindowChromeOptions(
  theme: ThemeMode,
  platform: NodeJS.Platform = process.platform
): {
  autoHideMenuBar: true;
  titleBarStyle?: "hidden" | "hiddenInset";
  titleBarOverlay?: TitleBarOverlayColors & { height: number };
  trafficLightPosition?: { x: number; y: number };
  frame?: boolean;
  resizable?: boolean;
} {
  if (platform === "win32") {
    return {
      autoHideMenuBar: true,
      titleBarStyle: "hidden",
      titleBarOverlay: {
        ...getTitleBarOverlayColors(theme),
        height: TOPBAR_HEIGHT_PX
      }
    };
  }
  if (platform === "darwin") {
    return {
      autoHideMenuBar: true,
      titleBarStyle: "hiddenInset",
      trafficLightPosition: { x: 14, y: 13 }
    };
  }
  return {
    autoHideMenuBar: true,
    frame: false,
    resizable: true
  };
}

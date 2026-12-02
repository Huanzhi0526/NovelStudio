import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from "electron";
import { APP_NAME } from "../../shared/brand";
import type { ThemeMode } from "../../shared/types";
import { getTitleBarOverlayColors, TOPBAR_HEIGHT_PX } from "../../shared/window-chrome-config";

export function configureApplicationMenu(platform: NodeJS.Platform = process.platform): void {
  if (platform !== "darwin") {
    Menu.setApplicationMenu(null);
    return;
  }

  const template: MenuItemConstructorOptions[] = [
    {
      label: APP_NAME,
      submenu: [
        { role: "about", label: `关于 ${APP_NAME}` },
        { type: "separator" },
        { role: "services", label: "服务" },
        { type: "separator" },
        { role: "hide", label: `隐藏 ${APP_NAME}` },
        { role: "hideOthers", label: "隐藏其他" },
        { role: "unhide", label: "全部显示" },
        { type: "separator" },
        { role: "quit", label: `退出 ${APP_NAME}` }
      ]
    },
    {
      label: "编辑",
      submenu: [
        { role: "undo", label: "撤销" },
        { role: "redo", label: "重做" },
        { type: "separator" },
        { role: "cut", label: "剪切" },
        { role: "copy", label: "复制" },
        { role: "paste", label: "粘贴" },
        { role: "selectAll", label: "全选" }
      ]
    }
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

export function applyWindowMenuPolicy(
  win: BrowserWindow,
  platform: NodeJS.Platform = process.platform
): void {
  win.setAutoHideMenuBar(true);
  if (platform !== "darwin") {
    win.removeMenu();
  }
}

export function updateMainWindowTitleBarOverlay(
  win: BrowserWindow | null,
  theme: ThemeMode,
  platform: NodeJS.Platform = process.platform
): void {
  if (platform !== "win32" || !win || win.isDestroyed()) return;
  try {
    win.setTitleBarOverlay({
      ...getTitleBarOverlayColors(theme),
      height: TOPBAR_HEIGHT_PX
    });
  } catch {
    // ignore if window does not support titleBarOverlay
  }
}

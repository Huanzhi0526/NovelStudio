import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import {
  Check,
  Command,
  Copy,
  Download,
  FolderOpen,
  Library,
  Maximize2,
  Minimize2,
  Minus,
  Palette,
  PanelBottom,
  PanelLeft,
  PanelRight,
  Pin,
  PinOff,
  RotateCw,
  Settings,
  Share2,
  Sparkles,
  Square,
  X
} from "lucide-react";
import { APP_NAME } from "../../shared/brand";
import { formatShortcut } from "../../shared/shortcut-label";
import { CentaureaLogo } from "../components/CentaureaLogo";
import { useSettingsStore } from "../stores/settings-store";
import { useUpdaterStore } from "../stores/updater-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import { openEntityGraphTab } from "./dockview-bridge";
import { getThemeCardSpec, THEME_CATALOG } from "./theme-catalog";

export function TopHeaderBar() {
  const theme = useWorkspaceStore((s) => s.theme);
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const bookLocked = useWorkspaceStore((s) => s.bookLocked);
  const leftSidebarOpen = useWorkspaceStore((s) => s.leftSidebarOpen);
  const rightSidebarOpen = useWorkspaceStore((s) => s.rightSidebarOpen);
  const bottomDrawerOpen = useWorkspaceStore((s) => s.bottomDrawerOpen);
  const focusMode = useWorkspaceStore((s) => s.focusMode);

  const setTheme = useWorkspaceStore((s) => s.setTheme);
  const pickAndOpenFolder = useWorkspaceStore((s) => s.pickAndOpenFolder);
  const setActiveBook = useWorkspaceStore((s) => s.setActiveBook);
  const toggleBookLock = useWorkspaceStore((s) => s.toggleBookLock);
  const setCommandPaletteOpen = useWorkspaceStore((s) => s.setCommandPaletteOpen);
  const toggleLeftSidebar = useWorkspaceStore((s) => s.toggleLeftSidebar);
  const toggleRightSidebar = useWorkspaceStore((s) => s.toggleRightSidebar);
  const toggleBottomDrawer = useWorkspaceStore((s) => s.toggleBottomDrawer);
  const toggleFocusMode = useWorkspaceStore((s) => s.toggleFocusMode);
  const setExportModalOpen = useWorkspaceStore((s) => s.setExportModalOpen);
  const openSettingsModal = useSettingsStore((s) => s.openModal);
  const updateState = useUpdaterStore((s) => s.state);

  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const [windowMaximized, setWindowMaximized] = useState(false);
  const themeMenuRef = useRef<HTMLDivElement | null>(null);

  const platform: NodeJS.Platform =
    window.novelApi?.platform ??
    (typeof navigator !== "undefined" && navigator.platform.toLowerCase().includes("mac")
      ? "darwin"
      : typeof navigator !== "undefined" && navigator.platform.toLowerCase().includes("win")
        ? "win32"
        : "linux");

  useEffect(() => {
    if (platform !== "linux") return;
    const winApi = window.novelApi?.window;
    if (winApi?.isMaximized) {
      void winApi.isMaximized().then((res) => {
        if (res.ok) setWindowMaximized(res.data.maximized);
      });
    }
    const unsub = window.novelApi?.onWindowMaximizedChanged?.((maximized) => {
      setWindowMaximized(maximized);
    });
    return () => {
      unsub?.();
    };
  }, [platform]);

  useEffect(() => {
    if (!themeMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (themeMenuRef.current && !themeMenuRef.current.contains(e.target as Node)) {
        setThemeMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setThemeMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [themeMenuOpen]);

  const books = snapshot?.books ?? [];
  const activeThemeItem = getThemeCardSpec(theme);
  const cmdShortcut = formatShortcut("Mod+P");
  const focusShortcutLabel = `${formatShortcut("F11")} / ${formatShortcut("Mod+Shift+Enter")}`;

  const handleHeaderDoubleClick = (e: ReactMouseEvent<HTMLElement>) => {
    if (platform !== "linux") return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, select, input, a, .ns-theme-popover, .ns-no-drag")) {
      return;
    }
    void window.novelApi?.window?.toggleMaximize();
  };

  return (
    <header
      className={`ns-topbar is-platform-${platform}`}
      onDoubleClick={handleHeaderDoubleClick}
    >
      <div className="ns-topbar-group ns-topbar-left">
        <div className="ns-brand-badge">
          <CentaureaLogo size={16} />
          <span className="ns-brand-name">{snapshot ? snapshot.workspaceName : APP_NAME}</span>
          {snapshot && (
            <span className="ns-mode-pill">
              {snapshot.mode === "vault" ? "书库" : "单书"}
            </span>
          )}
        </div>

        <button
          type="button"
          className="ns-btn ns-btn-compact"
          onClick={() => void pickAndOpenFolder()}
          title="打开小说工作区或单书文件夹"
        >
          <FolderOpen size={13} />
          <span className="ns-btn-label">打开文件夹</span>
        </button>

        {snapshot && books.length > 0 && (
          <div className="ns-book-switcher">
            <select
              aria-label="切换当前作品"
              className="ns-select-compact"
              value={activeBookId ?? books[0].id}
              onChange={(e) => setActiveBook(e.target.value)}
            >
              {books.map((book) => (
                <option key={book.id} value={book.id}>
                  《{book.title}》
                </option>
              ))}
            </select>
            <button
              type="button"
              className={`ns-icon-btn ${bookLocked ? "is-active" : ""}`}
              onClick={toggleBookLock}
              aria-pressed={bookLocked}
              title={
                bookLocked
                  ? "已锁定当前作品（点击取消锁定，恢复自动跟随当前编辑文件）"
                  : "自动跟随当前编辑文件切换作品（点击锁定当前作品）"
              }
            >
              {bookLocked ? <Pin size={13} /> : <PinOff size={13} />}
            </button>
          </div>
        )}
      </div>

      <div className="ns-topbar-center">
        {snapshot && (
          <button
            type="button"
            className="ns-cmd-trigger"
            onClick={() => setCommandPaletteOpen(true)}
            title={`打开命令与跳转面板 (${cmdShortcut})`}
          >
            <span className="ns-cmd-trigger-main">
              <Command size={12} />
              <span>搜索章节、设定或指令…</span>
            </span>
            <kbd>{cmdShortcut}</kbd>
          </button>
        )}
      </div>

      <div className="ns-topbar-group">
        {snapshot && (
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            onClick={() => openEntityGraphTab()}
            title="打开人物与设定关系图谱"
          >
            <Share2 size={13} />
            <span className="ns-btn-label">关系图谱</span>
          </button>
        )}

        {snapshot && books.length > 0 && (
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            onClick={() => setExportModalOpen(true)}
            title="导出整书或分卷（TXT / EPUB / DOCX）"
          >
            <Download size={13} />
            <span className="ns-btn-label">导出</span>
          </button>
        )}

        <button
          type="button"
          className="ns-btn ns-btn-compact"
          onClick={() => void openSettingsModal("reference")}
          title="管理本地知识库与参考书架"
        >
          <Library size={13} />
          <span className="ns-btn-label">参考书架</span>
        </button>

        <div className="ns-theme-menu-wrap" ref={themeMenuRef}>
          <button
            type="button"
            className={`ns-icon-btn ${themeMenuOpen ? "is-active" : ""}`}
            aria-haspopup="menu"
            aria-expanded={themeMenuOpen}
            aria-label={`切换主题（当前：${activeThemeItem.label}）`}
            title={`主题：${activeThemeItem.label}（点击切换）`}
            onClick={() => setThemeMenuOpen((v) => !v)}
          >
            <Palette size={15} />
          </button>

          {themeMenuOpen && (
            <div className="ns-theme-popover" role="menu" aria-label="选择界面主题">
              {THEME_CATALOG.map((item) => {
                const active = theme === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    className={`ns-theme-option ${active ? "is-active" : ""}`}
                    onClick={() => {
                      void setTheme(item.id);
                      setThemeMenuOpen(false);
                    }}
                  >
                    <span className="ns-theme-swatch" data-theme-preview={item.id} aria-hidden="true">
                      <span className="ns-theme-swatch-bg" />
                      <span className="ns-theme-swatch-accent" />
                    </span>
                    <span className="ns-theme-option-label">{item.label}</span>
                    {active && <Check size={12} style={{ marginLeft: "auto" }} />}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="ns-divider-v" />

        <div className="ns-panel-toggles">
          <button
            type="button"
            className={`ns-icon-btn ${leftSidebarOpen && !focusMode ? "is-active" : ""}`}
            onClick={toggleLeftSidebar}
            title="切换左侧目录栏"
          >
            <PanelLeft size={15} />
          </button>
          <button
            type="button"
            className={`ns-icon-btn ${bottomDrawerOpen && !focusMode ? "is-active" : ""}`}
            onClick={toggleBottomDrawer}
            title={`切换底部故事看板 (${formatShortcut("Alt+B")})`}
          >
            <PanelBottom size={15} />
          </button>
          <button
            type="button"
            className={`ns-icon-btn ${rightSidebarOpen && !focusMode ? "is-active" : ""}`}
            onClick={toggleRightSidebar}
            title="切换右侧创作助手栏"
          >
            <PanelRight size={15} />
          </button>
          <button
            type="button"
            className={`ns-icon-btn ${focusMode ? "is-active" : ""}`}
            onClick={toggleFocusMode}
            title={`专注模式 (${focusShortcutLabel})`}
          >
            {focusMode ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </button>
          {(updateState?.status === "available" ||
            updateState?.status === "downloading" ||
            updateState?.status === "downloaded") && (
            <button
              type="button"
              className={`ns-update-pill ${updateState.status === "downloaded" ? "is-ready" : ""}`}
              onClick={() => void openSettingsModal("about")}
              title={
                updateState.status === "downloaded"
                  ? `新版本 v${updateState.availableVersion ?? ""} 已就绪，点击保存并重启安装`
                  : updateState.status === "downloading"
                    ? `正在下载新版本（${Math.round(updateState.downloadProgress?.percent ?? 0)}%）`
                    : `发现新版本 v${updateState.availableVersion ?? ""}，点击查看并更新`
              }
            >
              {updateState.status === "downloaded" ? (
                <RotateCw size={12} />
              ) : (
                <Sparkles size={12} />
              )}
              <span>
                {updateState.status === "downloaded"
                  ? `重启更新 v${updateState.availableVersion ?? ""}`
                  : updateState.status === "downloading"
                    ? `更新 ${Math.round(updateState.downloadProgress?.percent ?? 0)}%`
                    : `新版 v${updateState.availableVersion ?? ""}`}
              </span>
            </button>
          )}
          <button
            type="button"
            className="ns-icon-btn"
            onClick={() => void openSettingsModal("providers")}
            title="打开创作设置中心"
            aria-label="打开设置中心"
          >
            <Settings size={15} />
          </button>
        </div>

        {platform === "linux" && (
          <div className="ns-window-controls" aria-label="窗口控制">
            <button
              type="button"
              className="ns-win-ctrl-btn"
              title="最小化"
              aria-label="最小化窗口"
              onClick={() => void window.novelApi?.window?.minimize()}
            >
              <Minus size={13} />
            </button>
            <button
              type="button"
              className="ns-win-ctrl-btn"
              title={windowMaximized ? "还原窗口" : "最大化窗口"}
              aria-label={windowMaximized ? "还原窗口" : "最大化窗口"}
              onClick={() => void window.novelApi?.window?.toggleMaximize()}
            >
              {windowMaximized ? <Copy size={11} /> : <Square size={11} />}
            </button>
            <button
              type="button"
              className="ns-win-ctrl-btn is-close"
              title="关闭窗口"
              aria-label="关闭窗口"
              onClick={() => void window.novelApi?.window?.close()}
            >
              <X size={13} />
            </button>
          </div>
        )}
      </div>
    </header>
  );
}

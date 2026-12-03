import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import {
  ArrowsClockwise,
  ArrowsInSimple,
  ArrowsOutSimple,
  BookOpenText,
  Books,
  Check,
  Command,
  Copy,
  DownloadSimple,
  GearSix,
  Minus,
  Palette,
  Rows,
  ShareNetwork,
  Sidebar,
  SidebarSimple,
  Sparkle,
  Square,
  X
} from "@phosphor-icons/react";
import { APP_NAME } from "../../shared/brand";
import { formatShortcut } from "../../shared/shortcut-label";
import { CentaureaLogo } from "../components/CentaureaLogo";
import { useSettingsStore } from "../stores/settings-store";
import { useUpdaterStore } from "../stores/updater-store";
import { sameWorkspacePath } from "../stores/workspace-state-types";
import { useWorkspaceStore } from "../stores/workspace-store";
import { openEntityGraphTab } from "./dockview-bridge";
import { getThemeCardSpec, THEME_CATALOG } from "./theme-catalog";

export function TopHeaderBar() {
  const viewMode = useWorkspaceStore((s) => s.viewMode);
  const theme = useWorkspaceStore((s) => s.theme);
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const openBookTabs = useWorkspaceStore((s) => s.openBookTabs);
  const leftSidebarOpen = useWorkspaceStore((s) => s.leftSidebarOpen);
  const rightSidebarOpen = useWorkspaceStore((s) => s.rightSidebarOpen);
  const bottomDrawerOpen = useWorkspaceStore((s) => s.bottomDrawerOpen);
  const focusMode = useWorkspaceStore((s) => s.focusMode);

  const setTheme = useWorkspaceStore((s) => s.setTheme);
  const enterHomeView = useWorkspaceStore((s) => s.enterHomeView);
  const returnToActiveBook = useWorkspaceStore((s) => s.returnToActiveBook);
  const switchBookTab = useWorkspaceStore((s) => s.switchBookTab);
  const closeBookTab = useWorkspaceStore((s) => s.closeBookTab);
  const closeActiveBookToHome = useWorkspaceStore((s) => s.closeActiveBookToHome);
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
  const activeBookTabRef = useRef<HTMLDivElement | null>(null);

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
  const activeBook =
    books.find((b) => b.id === activeBookId) ?? books[0] ?? null;
  const inWorkbench = viewMode === "workbench" && Boolean(snapshot);
  const activeThemeItem = getThemeCardSpec(theme);
  const cmdShortcut = formatShortcut("Mod+P");
  const focusShortcutLabel = `${formatShortcut("F11")} / ${formatShortcut("Mod+Shift+Enter")}`;

  const renderedBookTabs =
    openBookTabs.length > 0
      ? openBookTabs
      : snapshot && activeBook
        ? [{ bookRoot: snapshot.workspaceRoot, title: activeBook.title }]
        : [];

  useEffect(() => {
    activeBookTabRef.current?.scrollIntoView({
      block: "nearest",
      inline: "nearest"
    });
  }, [snapshot?.workspaceRoot, viewMode, openBookTabs.length]);

  const handleHeaderDoubleClick = (e: ReactMouseEvent<HTMLElement>) => {
    if (platform !== "linux") return;
    const target = e.target as HTMLElement | null;
    if (
      target?.closest(
        "button, select, input, a, .ns-header-book-tab, .ns-theme-popover, .ns-no-drag"
      )
    ) {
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
        <nav className="ns-header-nav-tabs" aria-label="主导航">
          <button
            type="button"
            className={`ns-header-nav-tab ${viewMode === "home" ? "is-active" : ""}`}
            onClick={enterHomeView}
            title={`${APP_NAME} · 书架主页`}
          >
            <CentaureaLogo size={15} />
            <span>书架</span>
          </button>

          {renderedBookTabs.length > 0 && (
            <div className="ns-header-book-tabs-strip" role="tablist" aria-label="已打开作品标签">
              {renderedBookTabs.map((tab) => {
                const isCurrentRoot = Boolean(
                  snapshot && sameWorkspacePath(snapshot.workspaceRoot, tab.bookRoot, platform)
                );
                const isActiveTab = viewMode === "workbench" && isCurrentRoot;
                return (
                  <div
                    key={tab.bookRoot}
                    ref={isActiveTab ? activeBookTabRef : undefined}
                    className={`ns-header-book-tab ${isActiveTab ? "is-active" : ""}`}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={isActiveTab}
                      className="ns-header-book-tab-main"
                      onClick={() => {
                        if (isCurrentRoot) {
                          returnToActiveBook();
                        } else {
                          void switchBookTab(tab.bookRoot);
                        }
                      }}
                      title={`切换到《${tab.title}》写作工作台`}
                    >
                      <BookOpenText size={14} weight={isActiveTab ? "duotone" : "regular"} />
                      <span className="ns-header-book-tab-title">{tab.title}</span>
                    </button>
                    <button
                      type="button"
                      className="ns-header-book-tab-close"
                      aria-label={`关闭《${tab.title}》`}
                      title={`关闭《${tab.title}》`}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (openBookTabs.length > 0) {
                          void closeBookTab(tab.bookRoot, { confirmUnsaved: true });
                        } else {
                          void closeActiveBookToHome({ confirmUnsaved: true });
                        }
                      }}
                    >
                      <X size={13} weight="bold" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </nav>
      </div>

      <div className="ns-topbar-drag-spacer" aria-hidden="true" />

      <div className="ns-topbar-group">
        {inWorkbench && (
          <button
            type="button"
            className="ns-icon-btn"
            onClick={() => setCommandPaletteOpen(true)}
            title={`快速跳转与命令面板 (${cmdShortcut})`}
            aria-label={`快速跳转与命令面板 (${cmdShortcut})`}
          >
            <Command size={15} />
          </button>
        )}

        {inWorkbench && (
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            onClick={() => openEntityGraphTab()}
            title="打开人物与设定关系图谱"
          >
            <ShareNetwork size={14} />
            <span className="ns-btn-label">关系图谱</span>
          </button>
        )}

        {inWorkbench && books.length > 0 && (
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            onClick={() => setExportModalOpen(true)}
            title="导出整书或分卷（TXT / EPUB / DOCX）"
          >
            <DownloadSimple size={14} />
            <span className="ns-btn-label">导出</span>
          </button>
        )}

        <button
          type="button"
          className="ns-btn ns-btn-compact"
          onClick={() => void openSettingsModal("reference")}
          title="管理外部知识库直连与参考书架"
        >
          <Books size={14} />
          <span className="ns-btn-label">知识库</span>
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
                    {active && <Check size={12} weight="bold" style={{ marginLeft: "auto" }} />}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="ns-divider-v" />

        <div className="ns-panel-toggles">
          {inWorkbench && (
            <>
              <button
                type="button"
                className={`ns-icon-btn ${leftSidebarOpen && !focusMode ? "is-active" : ""}`}
                onClick={toggleLeftSidebar}
                title="切换左侧目录栏"
              >
                <SidebarSimple size={15} />
              </button>
              <button
                type="button"
                className={`ns-icon-btn ${bottomDrawerOpen && !focusMode ? "is-active" : ""}`}
                onClick={toggleBottomDrawer}
                title={`切换底部白板 (${formatShortcut("Alt+B")})`}
              >
                <Rows size={15} />
              </button>
              <button
                type="button"
                className={`ns-icon-btn ${rightSidebarOpen && !focusMode ? "is-active" : ""}`}
                onClick={toggleRightSidebar}
                title="切换右侧辅助栏"
              >
                <Sidebar size={15} />
              </button>
              <button
                type="button"
                className={`ns-icon-btn ${focusMode ? "is-active" : ""}`}
                onClick={toggleFocusMode}
                title={`专注模式 (${focusShortcutLabel})`}
              >
                {focusMode ? <ArrowsInSimple size={15} /> : <ArrowsOutSimple size={15} />}
              </button>
            </>
          )}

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
                <ArrowsClockwise size={12} />
              ) : (
                <Sparkle size={12} />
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
            <GearSix size={15} />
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

import { useMemo } from "react";
import { Clock, FolderOpen, Sparkle, Trash } from "@phosphor-icons/react";
import { formatShortcut } from "../../shared/shortcut-label";
import { CentaureaLogo } from "../components/CentaureaLogo";
import { useWorkspaceStore } from "../stores/workspace-store";
import { THEME_CATALOG } from "./theme-catalog";

export function WorkspaceWelcomeScreen() {
  const theme = useWorkspaceStore((s) => s.theme);
  const settings = useWorkspaceStore((s) => s.settings);
  const setTheme = useWorkspaceStore((s) => s.setTheme);
  const pickAndOpenFolder = useWorkspaceStore((s) => s.pickAndOpenFolder);
  const openWorkspace = useWorkspaceStore((s) => s.openWorkspace);
  const createDemoVault = useWorkspaceStore((s) => s.createDemoVault);
  const removeRecentWorkspace = useWorkspaceStore((s) => s.removeRecentWorkspace);

  const recentList = useMemo(() => settings?.recentWorkspaces ?? [], [settings]);

  return (
    <div className="ns-welcome-host">
      <section className="ns-welcome-card">
        <div className="ns-welcome-hero">
          <span className="ns-welcome-icon">
            <CentaureaLogo size={24} />
          </span>
          <div>
            <h1>开始写你的长篇</h1>
            <p>本地 Markdown 书稿 · 兼容 Obsidian · AI 只读正文、只改设定</p>
          </div>
        </div>

        <div className="ns-welcome-cta-row">
          <button
            type="button"
            className="ns-btn ns-btn-primary"
            onClick={() => void pickAndOpenFolder()}
          >
            <FolderOpen size={15} />
            <span>打开小说书库 / 作品文件夹</span>
          </button>

          <button
            type="button"
            className="ns-btn"
            onClick={() => void createDemoVault({ confirmUnsaved: true })}
          >
            <Sparkle size={15} weight="duotone" />
            <span>快速新建示例书库</span>
          </button>
        </div>

        <div className="ns-recent-section">
          <div className="ns-recent-title">
            <Clock size={13} />
            <span>最近打开的工作区</span>
          </div>

          {recentList.length === 0 ? (
            <div className="ns-recent-empty">
              暂无历史记录，可点击上方按钮打开现有 Obsidian 小说库或新建示例书库。
            </div>
          ) : (
            <div className="ns-recent-list">
              {recentList.map((item) => (
                <div key={item.path} className="ns-recent-row">
                  <button
                    type="button"
                    className="ns-recent-open-btn"
                    onClick={() => void openWorkspace(item.path, { confirmUnsaved: true })}
                  >
                    <div className="ns-recent-main">
                      <span className="ns-recent-name">{item.name}</span>
                      <span className="ns-mode-pill">
                        {item.mode === "vault" ? "多书总书库" : "单书专享"}
                      </span>
                    </div>
                    <span className="ns-recent-path">{item.path}</span>
                  </button>
                  <button
                    type="button"
                    className="ns-icon-btn ns-recent-remove-btn"
                    title="从最近记录移除"
                    aria-label={`从最近记录移除 ${item.name}`}
                    onClick={() => void removeRecentWorkspace(item.path)}
                  >
                    <Trash size={13} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="ns-welcome-footer">
          <div className="ns-welcome-shortcuts">
            <span className="ns-welcome-shortcut-item">
              <kbd className="ns-kbd-hint">{formatShortcut("Mod+P")}</kbd>
              <span>全局跳转</span>
            </span>
            <span className="ns-welcome-shortcut-item">
              <kbd className="ns-kbd-hint">{formatShortcut("Alt+E")}</kbd>
              <span>原位扩写</span>
            </span>
            <span className="ns-welcome-shortcut-item">
              <kbd className="ns-kbd-hint">{formatShortcut("F11")}</kbd>
              <span>专注写作</span>
            </span>
          </div>

          <div className="ns-segmented" role="group" aria-label="快捷切换主题">
            {THEME_CATALOG.map((item) => {
              const active = theme === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`ns-seg-btn ${active ? "is-active" : ""}`}
                  aria-pressed={active}
                  title={item.label}
                  onClick={() => void setTheme(item.id)}
                >
                  <span className="ns-theme-swatch" data-theme-preview={item.id} aria-hidden="true">
                    <span className="ns-theme-swatch-accent" />
                  </span>
                  <span>{item.shortLabel}</span>
                </button>
              );
            })}
          </div>
        </div>
      </section>
    </div>
  );
}

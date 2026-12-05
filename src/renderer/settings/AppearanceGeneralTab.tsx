import { useEffect, useState } from "react";
import { Check, CircleNotch, FolderOpen } from "@phosphor-icons/react";
import { PathToken, SwitchToggle } from "../components/ui";
import { THEME_CATALOG } from "../layout/theme-catalog";
import { useSettingsStore } from "../stores/settings-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import "../styles/settings-v07.css";

export function AppearanceGeneralTab() {
  const theme = useWorkspaceStore((s) => s.theme);
  const setTheme = useWorkspaceStore((s) => s.setTheme);
  const bookshelfCatalog = useWorkspaceStore((s) => s.bookshelfCatalog);
  const bookshelfLoading = useWorkspaceStore((s) => s.bookshelfLoading);
  const loadBookshelfCatalog = useWorkspaceStore((s) => s.loadBookshelfCatalog);
  const wsSettings = useWorkspaceStore((s) => s.settings);
  const flashStatus = useWorkspaceStore((s) => s.flashStatus);

  const appSettings = useSettingsStore((s) => s.appSettings);
  const setAutoSaveEnabled = useSettingsStore((s) => s.setAutoSaveEnabled);
  const setAutoCheckUpdates = useSettingsStore((s) => s.setAutoCheckUpdates);

  const [pickingVault, setPickingVault] = useState(false);

  useEffect(() => {
    if (!bookshelfCatalog && !bookshelfLoading) {
      void loadBookshelfCatalog();
    }
  }, [bookshelfCatalog, bookshelfLoading, loadBookshelfCatalog]);

  const primaryVaultPath =
    bookshelfCatalog?.primaryVaultPath ?? appSettings?.primaryVaultPath ?? null;
  const primaryVaultName = bookshelfCatalog?.primaryVaultName ?? null;
  const defaultVaultPath = bookshelfCatalog?.defaultVaultPath ?? null;
  const defaultVaultName = bookshelfCatalog?.defaultVaultName ?? null;
  const autoSaveEnabled = (appSettings?.autoSaveEnabled ?? wsSettings?.autoSaveEnabled) !== false;
  const autoCheckUpdates = appSettings?.autoCheckUpdates !== false;

  const handleChangePrimaryVault = async () => {
    const api = window.novelApi;
    if (!api?.bookshelf || pickingVault) return;
    setPickingVault(true);
    try {
      const res = await api.bookshelf.setPrimaryVault();
      if (!res.ok) {
        useSettingsStore.setState({ errorMessage: res.error });
        return;
      }
      if (!res.data.canceled) {
        useWorkspaceStore.setState({
          bookshelfCatalog: res.data.catalog,
          bookshelfLoading: false
        });
        const appRes = await api.settings.getApp();
        if (appRes.ok) {
          useSettingsStore.setState({ appSettings: appRes.data });
          useWorkspaceStore.setState({ settings: appRes.data });
        }
        flashStatus(
          res.data.catalog.primaryVaultName
            ? `已切换主书库：${res.data.catalog.primaryVaultName}`
            : "已更新主书库目录"
        );
      }
    } finally {
      setPickingVault(false);
    }
  };

  return (
    <div className="ns-settings-pane">
      <div className="ns-settings-form-card">
        <div className="ns-settings-form-head">
          <div>
            <h4>软件主题色卡</h4>
            <p>即时切换全软件界面、稿纸配色与自定义标题栏色调，并与顶栏主题菜单实时同步。</p>
          </div>
        </div>

        <div className="ns-settings-theme-grid" role="radiogroup" aria-label="软件主题色卡">
          {THEME_CATALOG.map((item) => {
            const isActive = theme === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={isActive}
                data-theme-preview={item.id}
                className={`ns-settings-theme-card ${isActive ? "is-active" : ""}`}
                onClick={() => void setTheme(item.id)}
              >
                <span className="ns-settings-theme-preview" aria-hidden="true">
                  <span className="ns-settings-theme-bars">
                    <span className="ns-settings-theme-dot-bg" />
                    <span className="ns-settings-theme-dot-accent" />
                  </span>
                  <span className="ns-settings-theme-accent-bar" />
                </span>
                <span className="ns-settings-theme-meta">
                  <span className="ns-settings-theme-name">{item.label}</span>
                  {isActive && (
                    <span className="ns-settings-theme-check" aria-hidden="true">
                      <Check size={11} weight="bold" />
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="ns-settings-form-card">
        <div className="ns-settings-form-head">
          <div>
            <h4>主书库目录管理</h4>
            <p>书架主页会聚合扫描主书库下全部作品文件夹，新建作品也默认存放在此目录内。</p>
          </div>
        </div>

        <div className="ns-settings-vault-row">
          <div className="ns-settings-vault-info">
            {primaryVaultName && (
              <span className="ns-settings-vault-name">{primaryVaultName}</span>
            )}
            {primaryVaultPath ? (
              <PathToken mono title={primaryVaultPath}>
                {primaryVaultPath}
              </PathToken>
            ) : (
              <span className="ns-settings-vault-empty">
                {defaultVaultPath ? (
                  <>
                    尚未绑定主书库；新建作品时将自动初始化默认书库
                    {defaultVaultName ? `「${defaultVaultName}」` : ""}（
                    <PathToken mono title={defaultVaultPath}>
                      {defaultVaultPath}
                    </PathToken>
                    ）
                  </>
                ) : (
                  "尚未绑定主书库目录"
                )}
              </span>
            )}
          </div>
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            disabled={pickingVault}
            onClick={() => void handleChangePrimaryVault()}
          >
            {pickingVault ? (
              <CircleNotch size={13} className="ns-spin" />
            ) : (
              <FolderOpen size={13} />
            )}
            <span>{primaryVaultPath ? "更换主书库目录" : "选择主书库目录"}</span>
          </button>
        </div>
      </div>

      <div className="ns-settings-form-card">
        <div className="ns-settings-form-head">
          <div>
            <h4>通用保存与启动偏好</h4>
            <p>控制原稿自动保存行为与启动更新检查策略，与编辑器及关于页面实时同步。</p>
          </div>
        </div>

        <div className="ns-settings-toggle-stack">
          <SwitchToggle
            checked={autoSaveEnabled}
            onChange={(checked) => void setAutoSaveEnabled(checked)}
            label="停笔自动保存原稿"
            description="默认开启，停笔片刻后自动将修改写入原稿；关闭后仅通过手动保存。"
          />
          <div className="ns-settings-divider" />
          <SwitchToggle
            checked={autoCheckUpdates}
            onChange={(checked) => void setAutoCheckUpdates(checked)}
            label="启动时自动检查更新"
            description="打开应用后静默检测新版本，发现新版本时仅温和提示，绝不打断写作或自动重启。"
          />
        </div>
      </div>
    </div>
  );
}

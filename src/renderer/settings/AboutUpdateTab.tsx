import { useEffect, useState } from "react";
import {
  CaretDown,
  CaretUp,
  CheckCircle,
  CircleNotch,
  Globe,
  ShieldCheck,
  WarningCircle
} from "@phosphor-icons/react";
import {
  APP_DEFAULT_OFFICIAL_UPDATE_BASE_URL,
  APP_EN_NAME,
  APP_NAME,
  APP_VERSION_FALLBACK
} from "../../shared/brand";
import type { UpdateChannelMode } from "../../shared/types";
import { FlatSelect } from "../components/ui";
import { useSettingsStore } from "../stores/settings-store";
import { useUpdaterStore } from "../stores/updater-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import {
  CHANNEL_MODE_OPTIONS,
  formatPlatformLabel,
  getChannelModeDisplayName
} from "./about-update-helpers";
import { UpdateProgressCard } from "./UpdateProgressCard";

export function AboutUpdateTab() {
  const appSettings = useSettingsStore((s) => s.appSettings);
  const setAutoCheckUpdates = useSettingsStore((s) => s.setAutoCheckUpdates);

  const updateState = useUpdaterStore((s) => s.state);
  const appInfo = useUpdaterStore((s) => s.appInfo);
  const savingBeforeInstall = useUpdaterStore((s) => s.savingBeforeInstall);
  const actionError = useUpdaterStore((s) => s.actionError);
  const refreshState = useUpdaterStore((s) => s.refreshState);
  const checkForUpdates = useUpdaterStore((s) => s.checkForUpdates);
  const downloadUpdate = useUpdaterStore((s) => s.downloadUpdate);
  const installUpdate = useUpdaterStore((s) => s.installUpdate);
  const openReleasePage = useUpdaterStore((s) => s.openReleasePage);
  const openOfficialWebsite = useUpdaterStore((s) => s.openOfficialWebsite);
  const openDownloadUrl = useUpdaterStore((s) => s.openDownloadUrl);

  const savedChannelMode: UpdateChannelMode =
    appSettings?.updateChannelMode ?? updateState?.channelMode ?? "auto";
  const savedOfficialUrl = appSettings?.customUpdateBaseUrl ?? "";
  const savedMirrorPrefix = appSettings?.customMirrorPrefix ?? "";

  const [customUpdateBaseUrl, setCustomUpdateBaseUrl] = useState(savedOfficialUrl);
  const [customMirrorPrefix, setCustomMirrorPrefix] = useState(savedMirrorPrefix);
  const [advancedOpen, setAdvancedOpen] = useState(
    () =>
      savedChannelMode === "official-custom" ||
      Boolean(savedOfficialUrl) ||
      Boolean(savedMirrorPrefix)
  );
  const [savingSource, setSavingSource] = useState(false);
  const [sourceFeedback, setSourceFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    void refreshState();
  }, [refreshState]);

  useEffect(() => {
    setCustomUpdateBaseUrl(savedOfficialUrl);
    setCustomMirrorPrefix(savedMirrorPrefix);
    if (savedChannelMode === "official-custom" || savedOfficialUrl || savedMirrorPrefix) {
      setAdvancedOpen(true);
    }
  }, [savedChannelMode, savedOfficialUrl, savedMirrorPrefix]);

  const handleChannelModeChange = async (nextValue: string) => {
    const api = window.novelApi;
    if (!api) return;
    const mode = nextValue as UpdateChannelMode;
    if (mode === "official-custom") {
      setAdvancedOpen(true);
    }
    setSavingSource(true);
    setSourceFeedback(null);
    const res = await api.settings.updateApp({ updateChannelMode: mode });
    setSavingSource(false);
    if (!res.ok) {
      setSourceFeedback({ ok: false, text: res.error });
      return;
    }
    useSettingsStore.setState({ appSettings: res.data });
    useWorkspaceStore.setState({ settings: res.data });
    await refreshState();
    setSourceFeedback({
      ok: true,
      text: `已切换更新策略：${getChannelModeDisplayName(mode)}`
    });
  };

  const handleSaveCustomUrls = async () => {
    const api = window.novelApi;
    if (!api) return;
    setSavingSource(true);
    setSourceFeedback(null);
    const res = await api.settings.updateApp({
      customUpdateBaseUrl: customUpdateBaseUrl.trim(),
      customMirrorPrefix: customMirrorPrefix.trim()
    });
    setSavingSource(false);
    if (!res.ok) {
      setSourceFeedback({ ok: false, text: res.error });
      return;
    }
    useSettingsStore.setState({ appSettings: res.data });
    useWorkspaceStore.setState({ settings: res.data });
    await refreshState();
    setSourceFeedback({
      ok: true,
      text: "自定义 HTTPS 更新源配置已保存并生效。"
    });
  };

  const currentVersion = updateState?.currentVersion ?? appInfo?.version ?? APP_VERSION_FALLBACK;
  const supportMode = updateState?.supportMode ?? "dev";
  const trustLevel = updateState?.trustLevel;
  const isMirrorUnverified = trustLevel === "mirror-unverified";
  const autoCheckUpdates = appSettings?.autoCheckUpdates !== false;
  const activeSourceLabel =
    updateState?.downloadProgress?.sourceLabel ??
    updateState?.activeSourceLabel ??
    getChannelModeDisplayName(savedChannelMode);

  const supportBadgeText =
    supportMode === "native"
      ? "支持应用内一键更新"
      : supportMode === "manual"
        ? "下载页手动更新"
        : "开发态运行";

  return (
    <div className="ns-settings-pane">
      <div className="ns-settings-form-card">
        <div className="ns-settings-form-head">
          <div>
            <h4>
              {APP_NAME} ({APP_EN_NAME}) <span className="ns-badge is-accent">v{currentVersion}</span>
            </h4>
            <p>面向长篇小说作家的桌面写作工作台 · MIT 开源许可</p>
          </div>
          <span className={`ns-badge ${supportMode === "native" ? "is-success" : "is-muted"}`}>
            <ShieldCheck size={11} />
            {supportBadgeText}
          </span>
        </div>

        <div className="ns-updater-meta-grid">
          <div className="ns-updater-meta-item">
            <span className="ns-updater-meta-label">运行环境</span>
            <span className="ns-updater-meta-value">
              {formatPlatformLabel(appInfo?.platform, appInfo?.arch)}
            </span>
          </div>
          <div className="ns-updater-meta-item">
            <span className="ns-updater-meta-label">当前生效源</span>
            <span className="ns-updater-meta-value">{activeSourceLabel}</span>
          </div>
          <div className="ns-updater-meta-item">
            <span className="ns-updater-meta-label">安全校验状态</span>
            <span className="ns-updater-meta-value">
              {isMirrorUnverified
                ? "仅镜像版本提示（未核验）"
                : trustLevel === "authoritative"
                  ? "权威 SHA-512 已锚定"
                  : "强制官方 SHA-512 校验"}
            </span>
          </div>
        </div>

        {updateState?.supportReason && (
          <div className="ns-updater-note">{updateState.supportReason}</div>
        )}
      </div>

      <div className="ns-settings-form-card">
        <div className="ns-settings-toolbar">
          <div>
            <h4>更新下载源策略</h4>
            <p>
              默认采用「官网主源 → 内置国内加速镜像池 → GitHub 官方源」三级自动回退；所有应用内静默安装均强制锚定权威清单 SHA-512。
            </p>
          </div>
          <button
            type="button"
            className="ns-btn ns-btn-compact ns-btn-ghost"
            onClick={() => setAdvancedOpen((prev) => !prev)}
          >
            <Globe size={12} />
            <span>{advancedOpen ? "收起高级源配置" : "高级源配置"}</span>
            {advancedOpen ? <CaretUp size={12} /> : <CaretDown size={12} />}
          </button>
        </div>

        <div className="ns-updater-note">
          内置官方主源：<strong>{APP_DEFAULT_OFFICIAL_UPDATE_BASE_URL}</strong>
          {updateState?.supportMode === "native" ? "（支持增量更新，仅下载变化部分）" : ""}
        </div>

        <div className="ns-field">
          <label className="ns-field-label" htmlFor="ns-update-channel-select">
            下载通道模式
          </label>
          <FlatSelect
            id="ns-update-channel-select"
            ariaLabel="更新下载通道模式"
            value={savedChannelMode}
            options={CHANNEL_MODE_OPTIONS}
            disabled={savingSource}
            onChange={(val) => void handleChannelModeChange(val)}
          />
        </div>

        {advancedOpen && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div className="ns-field">
              <label className="ns-field-label" htmlFor="ns-custom-update-base-url">
                自定义更新源覆盖（可选，留空默认使用官网 huanzhi.me）
              </label>
              <input
                id="ns-custom-update-base-url"
                type="url"
                className="ns-input"
                value={customUpdateBaseUrl}
                onChange={(e) => setCustomUpdateBaseUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleSaveCustomUrls();
                }}
                placeholder={`留空即默认连接 ${APP_DEFAULT_OFFICIAL_UPDATE_BASE_URL}`}
              />
            </div>

            <div className="ns-field">
              <label className="ns-field-label" htmlFor="ns-custom-mirror-prefix">
                自定义镜像前缀（HTTPS，可选）
              </label>
              <div className="ns-field-input-row">
                <input
                  id="ns-custom-mirror-prefix"
                  type="url"
                  className="ns-input"
                  value={customMirrorPrefix}
                  onChange={(e) => setCustomMirrorPrefix(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleSaveCustomUrls();
                  }}
                  placeholder="https://ghfast.top/（仅在智能加速模式下作为优先镜像）"
                />
                <button
                  type="button"
                  className="ns-btn ns-btn-primary ns-btn-compact"
                  disabled={savingSource}
                  onClick={() => void handleSaveCustomUrls()}
                >
                  {savingSource ? <CircleNotch size={12} className="ns-spin" /> : null}
                  <span>保存源配置</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {sourceFeedback && (
          <div
            className={`ns-test-feedback ${sourceFeedback.ok ? "is-ok" : "is-error"}`}
            role={sourceFeedback.ok ? "status" : "alert"}
          >
            {sourceFeedback.ok ? <CheckCircle size={14} /> : <WarningCircle size={14} />}
            <span>{sourceFeedback.text}</span>
          </div>
        )}
      </div>

      <UpdateProgressCard
        updateState={updateState}
        currentVersion={currentVersion}
        activeSourceLabel={activeSourceLabel}
        savingBeforeInstall={savingBeforeInstall}
        actionError={actionError}
        autoCheckUpdates={autoCheckUpdates}
        onCheckForUpdates={() => void checkForUpdates()}
        onDownloadUpdate={() => void downloadUpdate()}
        onInstallUpdate={() => void installUpdate()}
        onOpenReleasePage={() => void openReleasePage()}
        onOpenOfficialWebsite={() => void openOfficialWebsite()}
        onOpenDownloadUrl={() => void openDownloadUrl()}
        onSetAutoCheckUpdates={(checked) => void setAutoCheckUpdates(checked)}
      />
    </div>
  );
}

import { useEffect, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  Globe,
  Loader2,
  RefreshCw,
  RotateCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles
} from "lucide-react";
import { APP_EN_NAME, APP_NAME, APP_VERSION_FALLBACK } from "../../shared/brand";
import type { UpdateChannelMode } from "../../shared/types";
import { AssistantMarkdown } from "../assistant/AssistantMarkdown";
import { FlatSelect, SwitchToggle, type FlatSelectOption } from "../components/ui";
import { useSettingsStore } from "../stores/settings-store";
import { useUpdaterStore } from "../stores/updater-store";
import { useWorkspaceStore } from "../stores/workspace-store";

const CHANNEL_MODE_OPTIONS: readonly FlatSelectOption[] = [
  {
    value: "auto",
    label: "智能加速（推荐）",
    description: "官网主源 → 国内加速镜像池 → GitHub 官方源，强制 SHA-512 核验"
  },
  {
    value: "github-direct",
    label: "仅 GitHub 官方源",
    description: "跳过所有第三方加速节点，全程直连 GitHub 官方服务器"
  },
  {
    value: "official-custom",
    label: "自有官网主源",
    description: "仅从已配置的 HTTPS 自有官网更新目录检查并下载安装包"
  }
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

function formatDateTime(iso?: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function formatPlatformLabel(platform?: NodeJS.Platform, arch?: string): string {
  const osName =
    platform === "win32"
      ? "Windows"
      : platform === "darwin"
        ? "macOS"
        : platform === "linux"
          ? "Linux"
          : platform ?? "Desktop";
  return arch ? `${osName} (${arch})` : osName;
}

function getChannelModeDisplayName(mode?: UpdateChannelMode): string {
  switch (mode) {
    case "official-custom":
      return "自有官网主源";
    case "github-direct":
      return "仅 GitHub 官方源";
    case "auto":
    default:
      return "智能加速（三级回退）";
  }
}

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
  const status = updateState?.status ?? "idle";
  const supportMode = updateState?.supportMode ?? "dev";
  const trustLevel = updateState?.trustLevel;
  const isMirrorUnverified = trustLevel === "mirror-unverified";
  const autoCheckUpdates = appSettings?.autoCheckUpdates !== false;
  const checkedAtLabel = formatDateTime(updateState?.checkedAt);
  const releaseDateLabel = formatDateTime(updateState?.releaseDate);
  const progress = updateState?.downloadProgress;
  const progressPercent = Math.max(0, Math.min(100, progress?.percent ?? 0));
  const activeSourceLabel =
    progress?.sourceLabel ??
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
            {advancedOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
          </button>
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
                自有官网更新源（HTTPS，预留）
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
                placeholder="https://dl.example.com/releases（需托管 release-meta.json 与安装包）"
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
                  {savingSource ? <Loader2 size={12} className="ns-spin" /> : null}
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
            {sourceFeedback.ok ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />}
            <span>{sourceFeedback.text}</span>
          </div>
        )}
      </div>

      <div className="ns-settings-form-card">
        <div className="ns-settings-toolbar">
          <div>
            <h4>软件版本与自动更新</h4>
            <p>
              每次发布新版本后，点击检查更新即可按所选加速策略拉取清单并在校验通过后完成升级。
              {checkedAtLabel ? `（上次检查：${checkedAtLabel}）` : ""}
            </p>
          </div>
          <div style={{ display: "inline-flex", gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              className="ns-btn ns-btn-compact"
              disabled={status === "checking" || status === "downloading" || savingBeforeInstall}
              onClick={() => void checkForUpdates()}
            >
              {status === "checking" ? (
                <Loader2 size={12} className="ns-spin" />
              ) : (
                <RefreshCw size={12} />
              )}
              <span>{status === "checking" ? "正在检查…" : "检查更新"}</span>
            </button>
            <button
              type="button"
              className="ns-btn ns-btn-compact"
              onClick={() => void openReleasePage()}
            >
              <ExternalLink size={12} />
              <span>GitHub Releases</span>
            </button>
          </div>
        </div>

        {status === "not-available" && (
          <div className="ns-test-feedback is-ok" role="status">
            <CheckCircle2 size={14} />
            <span>
              当前已是最新版本（v{currentVersion}）
              {updateState?.activeSourceLabel ? ` · 来源：${updateState.activeSourceLabel}` : ""}。
            </span>
          </div>
        )}

        {(status === "error" || actionError) && (
          <div className="ns-test-feedback is-error" role="alert">
            <AlertCircle size={14} />
            <span>{actionError ?? updateState?.errorMessage ?? "检查更新时出现异常，请稍后重试。"}</span>
          </div>
        )}

        {status === "available" && updateState?.availableVersion && (
          <div className="ns-updater-status-box is-available">
            <div className="ns-updater-status-head">
              <div className="ns-updater-status-title">
                {isMirrorUnverified ? <ShieldAlert size={14} /> : <Sparkles size={14} />}
                <span>
                  发现新版本 <strong>v{updateState.availableVersion}</strong>
                </span>
                {updateState.activeSourceLabel && (
                  <span className={`ns-badge ${isMirrorUnverified ? "is-warning" : "is-accent"}`}>
                    {updateState.activeSourceLabel}
                  </span>
                )}
                {releaseDateLabel && <span className="ns-updater-date">{releaseDateLabel}</span>}
              </div>

              {isMirrorUnverified ? (
                <button
                  type="button"
                  className="ns-btn ns-btn-primary ns-btn-compact"
                  onClick={() => void openDownloadUrl()}
                >
                  <ExternalLink size={12} />
                  <span>前往下载页手动更新</span>
                </button>
              ) : supportMode === "native" ? (
                <button
                  type="button"
                  className="ns-btn ns-btn-primary ns-btn-compact"
                  onClick={() => void downloadUpdate()}
                >
                  <Download size={12} />
                  <span>下载并准备安装</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="ns-btn ns-btn-primary ns-btn-compact"
                  onClick={() => void openDownloadUrl()}
                >
                  <ExternalLink size={12} />
                  <span>高速下载新版</span>
                </button>
              )}
            </div>
            <p className="ns-updater-status-desc">
              {isMirrorUnverified
                ? "已通过加速节点发现新版，当前网络未完成官方哈希直连核验，出于安全考虑已禁用应用内静默安装，请点击前往下载页手动更新。"
                : supportMode === "native"
                  ? "更新包将按已选通道后台下载并与权威清单 SHA-512 严格比对，下载期间你可以继续写作，不会强制重启。"
                  : "点击按钮打开对应高速下载通道或发布页面下载安装包覆盖安装即可（所有本地书库与配置会自动保留）。"}
            </p>
          </div>
        )}

        {status === "downloading" && (
          <div className="ns-updater-status-box is-downloading">
            <div className="ns-updater-status-head">
              <div className="ns-updater-status-title">
                <Loader2 size={14} className="ns-spin" />
                <span>
                  正在下载更新包
                  {updateState?.availableVersion ? ` v${updateState.availableVersion}` : ""}…
                </span>
                {activeSourceLabel && <span className="ns-badge is-accent">{activeSourceLabel}</span>}
              </div>
              <span className="ns-updater-progress-num">{progressPercent.toFixed(1)}%</span>
            </div>
            <div
              className="ns-updater-progress-track"
              role="progressbar"
              aria-valuenow={Math.round(progressPercent)}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div
                className="ns-updater-progress-fill"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
            <div className="ns-updater-progress-meta">
              <span>
                {progress && progress.total > 0
                  ? `${formatBytes(progress.transferred)} / ${formatBytes(progress.total)}`
                  : "正在连接下载节点…"}
              </span>
              <span>
                {progress && progress.bytesPerSecond > 0
                  ? `${formatBytes(progress.bytesPerSecond)}/s`
                  : ""}
              </span>
            </div>
          </div>
        )}

        {status === "downloaded" && (
          <div className="ns-updater-status-box is-ready">
            <div className="ns-updater-status-head">
              <div className="ns-updater-status-title">
                <CheckCircle2 size={14} />
                <span>
                  新版本{" "}
                  <strong>v{updateState?.availableVersion ?? ""}</strong> 已下载并通过校验
                </span>
                {updateState?.activeSourceLabel && (
                  <span className="ns-badge is-success">{updateState.activeSourceLabel}</span>
                )}
              </div>
              {isMirrorUnverified ? (
                <button
                  type="button"
                  className="ns-btn ns-btn-primary ns-btn-compact"
                  onClick={() => void openDownloadUrl()}
                >
                  <ExternalLink size={12} />
                  <span>前往下载页手动更新</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="ns-btn ns-btn-primary ns-btn-compact"
                  disabled={savingBeforeInstall}
                  onClick={() => void installUpdate()}
                >
                  {savingBeforeInstall ? (
                    <Loader2 size={12} className="ns-spin" />
                  ) : (
                    <RotateCw size={12} />
                  )}
                  <span>{savingBeforeInstall ? "正在保存草稿…" : "保存并重启安装"}</span>
                </button>
              )}
            </div>
            <p className="ns-updater-status-desc">
              点击重启前会自动保存当前所有未保存草稿并安全关闭本地数据库，随后静默覆盖安装并自动重启（无需再走安装向导）。
            </p>
          </div>
        )}

        {updateState?.releaseNotes && (
          <div className="ns-updater-notes-card">
            <div className="ns-updater-notes-head">
              <span>更新日志</span>
              {updateState.availableVersion && <span>v{updateState.availableVersion}</span>}
            </div>
            <div className="ns-updater-notes-body">
              <AssistantMarkdown content={updateState.releaseNotes} />
            </div>
          </div>
        )}

        <div style={{ paddingTop: 4 }}>
          <SwitchToggle
            checked={autoCheckUpdates}
            onChange={(checked) => void setAutoCheckUpdates(checked)}
            label="启动时自动检查新版本"
            description="打开应用 2.5 秒后静默检查更新，有新版本时在书架主页与顶栏温和提示，绝不打断写作或自动重启。"
          />
        </div>
      </div>
    </div>
  );
}

import { useEffect } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  RotateCw,
  ShieldCheck,
  Sparkles
} from "lucide-react";
import { APP_EN_NAME, APP_NAME, APP_VERSION_FALLBACK } from "../../shared/brand";
import { AssistantMarkdown } from "../assistant/AssistantMarkdown";
import { useSettingsStore } from "../stores/settings-store";
import { useUpdaterStore } from "../stores/updater-store";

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

  useEffect(() => {
    void refreshState();
  }, [refreshState]);

  const currentVersion = updateState?.currentVersion ?? appInfo?.version ?? APP_VERSION_FALLBACK;
  const status = updateState?.status ?? "idle";
  const supportMode = updateState?.supportMode ?? "dev";
  const autoCheckUpdates = appSettings?.autoCheckUpdates !== false;
  const checkedAtLabel = formatDateTime(updateState?.checkedAt);
  const releaseDateLabel = formatDateTime(updateState?.releaseDate);
  const progress = updateState?.downloadProgress;
  const progressPercent = Math.max(0, Math.min(100, progress?.percent ?? 0));

  const supportBadgeText =
    supportMode === "native"
      ? "支持应用内一键更新"
      : supportMode === "manual"
        ? "GitHub Releases 下载更新"
        : "开发态运行";

  return (
    <div className="ns-settings-pane">
      <div className="ns-settings-form-card">
        <div className="ns-settings-form-head">
          <div>
            <h4>
              {APP_NAME} ({APP_EN_NAME}) <span className="ns-badge is-accent">v{currentVersion}</span>
            </h4>
            <p>
              面向长篇小说作家的桌面写作工作台 · MIT 开源许可
            </p>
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
            <span className="ns-updater-meta-label">Electron / Node</span>
            <span className="ns-updater-meta-value">
              {appInfo ? `${appInfo.electronVersion} / ${appInfo.nodeVersion}` : "—"}
            </span>
          </div>
          <div className="ns-updater-meta-item">
            <span className="ns-updater-meta-label">更新源</span>
            <span className="ns-updater-meta-value">GitHub Releases（官方仓库）</span>
          </div>
        </div>

        {updateState?.supportReason && (
          <div className="ns-updater-note">{updateState.supportReason}</div>
        )}
      </div>

      <div className="ns-settings-form-card">
        <div className="ns-settings-toolbar">
          <div>
            <h4>软件版本与自动更新</h4>
            <p>
              每次向 GitHub 仓库发布新版本标签后，点击检查更新即可获取最新安装包并在软件内完成升级。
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
            <span>当前已是最新版本（v{currentVersion}）。</span>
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
                <Sparkles size={14} />
                <span>
                  发现新版本 <strong>v{updateState.availableVersion}</strong>
                </span>
                {releaseDateLabel && <span className="ns-updater-date">{releaseDateLabel}</span>}
              </div>
              {supportMode === "native" ? (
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
                  onClick={() => void openReleasePage()}
                >
                  <ExternalLink size={12} />
                  <span>前往 GitHub 下载新版</span>
                </button>
              )}
            </div>
            <p className="ns-updater-status-desc">
              {supportMode === "native"
                ? "更新包将从 GitHub Releases 后台下载并进行 SHA-512 完整性校验，下载期间你可以继续写作，不会强制重启。"
                : "点击按钮打开对应版本的 GitHub Release 页面下载安装包覆盖安装即可（所有本地书库与配置会自动保留）。"}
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
              </div>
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
            </div>
            <p className="ns-updater-status-desc">
              点击重启前会自动保存当前所有未保存草稿并安全关闭本地数据库，随后静默覆盖安装并自动重启（无需再走安装向导）；如果暂时不想重启，下次退出软件时也会自动完成安装。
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

        <label className="ns-toggle-row" style={{ paddingTop: 4 }}>
          <div className="ns-toggle-text">
            <span className="ns-toggle-title">启动时自动检查新版本</span>
            <span className="ns-toggle-sub">
              打开应用几秒后静默检查 GitHub Releases，有新版本时仅在顶栏温和提示，绝不打断写作或自动重启。
            </span>
          </div>
          <input
            type="checkbox"
            checked={autoCheckUpdates}
            onChange={(e) => void setAutoCheckUpdates(e.target.checked)}
          />
        </label>
      </div>
    </div>
  );
}

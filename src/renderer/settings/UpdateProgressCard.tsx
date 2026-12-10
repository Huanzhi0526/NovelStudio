import {
  ArrowClockwise,
  ArrowsClockwise,
  ArrowSquareOut,
  CheckCircle,
  CircleNotch,
  DownloadSimple,
  Globe,
  ShieldWarning,
  Sparkle,
  WarningCircle
} from "@phosphor-icons/react";
import type { UpdateStateSnapshot } from "../../shared/types";
import { AssistantMarkdown } from "../assistant/AssistantMarkdown";
import { SwitchToggle } from "../components/ui";
import { formatBytes, formatDateTime } from "./about-update-helpers";

export interface UpdateProgressCardProps {
  updateState: UpdateStateSnapshot | null;
  currentVersion: string;
  activeSourceLabel: string;
  savingBeforeInstall: boolean;
  actionError: string | null;
  autoCheckUpdates: boolean;
  onCheckForUpdates: () => void;
  onDownloadUpdate: () => void;
  onInstallUpdate: () => void;
  onOpenReleasePage: () => void;
  onOpenOfficialWebsite: () => void;
  onOpenDownloadUrl: () => void;
  onSetAutoCheckUpdates: (checked: boolean) => void;
}

export function UpdateProgressCard({
  updateState,
  currentVersion,
  activeSourceLabel,
  savingBeforeInstall,
  actionError,
  autoCheckUpdates,
  onCheckForUpdates,
  onDownloadUpdate,
  onInstallUpdate,
  onOpenReleasePage,
  onOpenOfficialWebsite,
  onOpenDownloadUrl,
  onSetAutoCheckUpdates
}: UpdateProgressCardProps) {
  const status = updateState?.status ?? "idle";
  const supportMode = updateState?.supportMode ?? "dev";
  const isMirrorUnverified = updateState?.trustLevel === "mirror-unverified";
  const checkedAtLabel = formatDateTime(updateState?.checkedAt);
  const releaseDateLabel = formatDateTime(updateState?.releaseDate);
  const progress = updateState?.downloadProgress;
  const progressPercent = Math.max(0, Math.min(100, progress?.percent ?? 0));

  return (
    <div className="ns-settings-form-card">
      <div className="ns-settings-toolbar">
        <div>
          <h4>软件版本与自动更新</h4>
          <p>
            每次发布新版本后，点击检查更新即可按所选加速策略拉取清单并在校验通过后完成升级。
            {checkedAtLabel ? `（上次检查：${checkedAtLabel}）` : ""}
          </p>
        </div>
        <div
          style={{
            display: "inline-flex",
            gap: 6,
            flex: "0 1 auto",
            flexWrap: "wrap",
            justifyContent: "flex-end"
          }}
        >
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            disabled={status === "checking" || status === "downloading" || savingBeforeInstall}
            onClick={onCheckForUpdates}
          >
            {status === "checking" ? (
              <CircleNotch size={12} className="ns-spin" />
            ) : (
              <ArrowsClockwise size={12} />
            )}
            <span>{status === "checking" ? "正在检查…" : "检查更新"}</span>
          </button>
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            onClick={onOpenOfficialWebsite}
          >
            <Globe size={12} />
            <span>访问官网</span>
          </button>
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            onClick={onOpenReleasePage}
          >
            <ArrowSquareOut size={12} />
            <span>GitHub Releases</span>
          </button>
        </div>
      </div>

      {status === "not-available" && (
        <div className="ns-test-feedback is-ok" role="status">
          <CheckCircle size={14} />
          <span>
            当前已是最新版本（v{currentVersion}）
            {updateState?.activeSourceLabel ? ` · 来源：${updateState.activeSourceLabel}` : ""}。
          </span>
        </div>
      )}

      {(status === "error" || actionError) && (
        <div className="ns-test-feedback is-error" role="alert">
          <WarningCircle size={14} />
          <span>{actionError ?? updateState?.errorMessage ?? "检查更新时出现异常，请稍后重试。"}</span>
        </div>
      )}

      {status === "available" && updateState?.availableVersion && (
        <div className="ns-updater-status-box is-available">
          <div className="ns-updater-status-head">
            <div className="ns-updater-status-title">
              {isMirrorUnverified ? <ShieldWarning size={14} /> : <Sparkle size={14} />}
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
                onClick={onOpenDownloadUrl}
              >
                <ArrowSquareOut size={12} />
                <span>前往下载页手动更新</span>
              </button>
            ) : supportMode === "native" ? (
              <button
                type="button"
                className="ns-btn ns-btn-primary ns-btn-compact"
                onClick={onDownloadUpdate}
              >
                <DownloadSimple size={12} />
                <span>下载并准备安装</span>
              </button>
            ) : (
              <button
                type="button"
                className="ns-btn ns-btn-primary ns-btn-compact"
                onClick={onOpenDownloadUrl}
              >
                <ArrowSquareOut size={12} />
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
              <CircleNotch size={14} className="ns-spin" />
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
              <CheckCircle size={14} />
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
                onClick={onOpenDownloadUrl}
              >
                <ArrowSquareOut size={12} />
                <span>前往下载页手动更新</span>
              </button>
            ) : (
              <button
                type="button"
                className="ns-btn ns-btn-primary ns-btn-compact"
                disabled={savingBeforeInstall}
                onClick={onInstallUpdate}
              >
                {savingBeforeInstall ? (
                  <CircleNotch size={12} className="ns-spin" />
                ) : (
                  <ArrowClockwise size={12} />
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
          onChange={onSetAutoCheckUpdates}
          label="启动时自动检查新版本"
          description="打开应用 2.5 秒后静默检查更新，有新版本时在书架主页与顶栏温和提示，绝不打断写作或自动重启。"
        />
      </div>
    </div>
  );
}

import {
  ArrowSquareOut,
  ArrowsClockwise,
  CheckCircle,
  DownloadSimple,
  Info,
  ShieldCheck,
  ShieldWarning,
  Sparkle,
  SpinnerGap,
  WarningCircle,
  X
} from "@phosphor-icons/react";
import { useSettingsStore } from "../stores/settings-store";
import { useUpdaterStore } from "../stores/updater-store";
import "../styles/home-update-banner.css";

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

function extractReleaseSummaryLine(notes?: string): string {
  if (!notes) return "点击「查看详情」浏览完整更新说明。";
  const lines = notes
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) =>
      line
        .replace(/^#{1,6}\s*/, "")
        .replace(/^[-*+]\s+/, "")
        .replace(/^\d+\.\s+/, "")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/[*_`~]/g, "")
        .trim()
    )
    .filter((line) => line.length > 0 && !line.startsWith(">") && !line.startsWith("|"));

  const first = lines.find((line) => line.length >= 4) ?? lines[0];
  if (!first) return "点击「查看详情」浏览完整更新说明。";
  return first.length > 96 ? `${first.slice(0, 96)}…` : first;
}

export function HomeUpdateBanner() {
  const updateState = useUpdaterStore((s) => s.state);
  const savingBeforeInstall = useUpdaterStore((s) => s.savingBeforeInstall);
  const actionError = useUpdaterStore((s) => s.actionError);
  const dismissedVersion = useUpdaterStore((s) => s.dismissedVersion);
  const downloadUpdate = useUpdaterStore((s) => s.downloadUpdate);
  const installUpdate = useUpdaterStore((s) => s.installUpdate);
  const openDownloadUrl = useUpdaterStore((s) => s.openDownloadUrl);
  const dismissUpdateBanner = useUpdaterStore((s) => s.dismissUpdateBanner);
  const clearActionError = useUpdaterStore((s) => s.clearActionError);
  const openSettingsModal = useSettingsStore((s) => s.openModal);

  if (!updateState) return null;
  const { status, availableVersion, supportMode, trustLevel } = updateState;
  if (status !== "available" && status !== "downloading" && status !== "downloaded") {
    return null;
  }

  const cleanVersion = (availableVersion ?? "").trim().replace(/^v/i, "");
  if (status === "available" && dismissedVersion && cleanVersion && dismissedVersion === cleanVersion) {
    return null;
  }

  const isMirrorUnverified = trustLevel === "mirror-unverified";
  const isNativeAuthoritative = supportMode === "native" && !isMirrorUnverified;
  const progress = updateState.downloadProgress;
  const progressPercent = Math.max(0, Math.min(100, progress?.percent ?? 0));
  const activeSourceLabel = progress?.sourceLabel ?? updateState.activeSourceLabel;
  const summaryLine = extractReleaseSummaryLine(updateState.releaseNotes);

  const bannerStateClass = isMirrorUnverified
    ? "is-unverified"
    : status === "downloaded"
      ? "is-downloaded"
      : "";

  return (
    <section
      className={`ns-home-update-banner ${bannerStateClass}`.trim()}
      aria-label="软件更新提示"
      role="region"
    >
      <div className="ns-home-update-main">
        <div className="ns-home-update-info">
          <span className="ns-home-update-icon" aria-hidden="true">
            {isMirrorUnverified ? (
              <ShieldWarning size={18} weight="duotone" />
            ) : status === "downloading" ? (
              <SpinnerGap size={18} className="ns-spin" />
            ) : status === "downloaded" ? (
              <CheckCircle size={18} weight="duotone" />
            ) : (
              <Sparkle size={18} weight="duotone" />
            )}
          </span>

          <div className="ns-home-update-copy">
            <div className="ns-home-update-headline">
              <span>
                {status === "downloaded" && !isMirrorUnverified
                  ? "新版本已准备就绪"
                  : status === "downloading"
                    ? "正在下载新版本"
                    : "发现新版本"}
              </span>
              {cleanVersion && <span className="ns-home-update-version">v{cleanVersion}</span>}
              {activeSourceLabel && (
                <span className="ns-home-update-source-tag">
                  {isMirrorUnverified ? <ShieldWarning size={11} /> : <ShieldCheck size={11} />}
                  <span>{activeSourceLabel}</span>
                </span>
              )}
            </div>

            <p className="ns-home-update-summary">
              {isMirrorUnverified
                ? "已通过加速节点发现新版，当前网络未完成官方哈希直连核验，请点击前往下载页手动更新。"
                : status === "downloaded"
                  ? "安装包已通过 SHA-512 权威完整性校验，点击即可自动保存并重启完成升级。"
                  : status === "downloading"
                    ? progress && progress.total > 0
                      ? `已下载 ${formatBytes(progress.transferred)} / ${formatBytes(progress.total)} · 校验后可直接静默重启更新`
                      : "正在连接高速下载节点…"
                    : summaryLine}
            </p>
          </div>
        </div>

        <div className="ns-home-update-actions">
          <button
            type="button"
            className="ns-btn ns-btn-compact ns-btn-ghost"
            onClick={() => void openSettingsModal("about")}
          >
            <Info size={13} />
            <span>查看详情</span>
          </button>

          {status === "available" && (
            <>
              {isMirrorUnverified ? (
                <button
                  type="button"
                  className="ns-btn ns-btn-primary ns-btn-compact"
                  onClick={() => void openDownloadUrl()}
                >
                  <ArrowSquareOut size={13} />
                  <span>前往下载页手动更新</span>
                </button>
              ) : isNativeAuthoritative ? (
                <button
                  type="button"
                  className="ns-btn ns-btn-primary ns-btn-compact"
                  onClick={() => void downloadUpdate()}
                >
                  <DownloadSimple size={13} weight="bold" />
                  <span>立即更新</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="ns-btn ns-btn-primary ns-btn-compact"
                  onClick={() => void openDownloadUrl()}
                >
                  <ArrowSquareOut size={13} />
                  <span>高速下载新版</span>
                </button>
              )}

              {cleanVersion && (
                <button
                  type="button"
                  className="ns-home-update-dismiss"
                  onClick={() => dismissUpdateBanner(cleanVersion)}
                  aria-label="本次忽略更新"
                  title="本次忽略"
                >
                  <X size={14} />
                </button>
              )}
            </>
          )}

          {status === "downloaded" && (
            isMirrorUnverified ? (
              <button
                type="button"
                className="ns-btn ns-btn-primary ns-btn-compact"
                onClick={() => void openDownloadUrl()}
              >
                <ArrowSquareOut size={13} />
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
                  <SpinnerGap size={13} className="ns-spin" />
                ) : (
                  <ArrowsClockwise size={13} weight="bold" />
                )}
                <span>{savingBeforeInstall ? "正在保存草稿…" : "保存并立即重启更新"}</span>
              </button>
            )
          )}
        </div>
      </div>

      {status === "downloading" && (
        <div className="ns-home-update-progress-wrap">
          <div
            className="ns-home-update-progress-track"
            role="progressbar"
            aria-valuenow={Math.round(progressPercent)}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className="ns-home-update-progress-fill"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
          <div className="ns-home-update-progress-meta">
            <span>{progressPercent.toFixed(1)}%</span>
            <span>
              {progress && progress.bytesPerSecond > 0
                ? `${formatBytes(progress.bytesPerSecond)}/s`
                : "连接节点中…"}
            </span>
          </div>
        </div>
      )}

      {actionError && (
        <div className="ns-home-update-error" role="alert">
          <span className="ns-home-update-error-text">
            <WarningCircle size={13} />
            <span>{actionError}</span>
          </span>
          <button
            type="button"
            className="ns-home-update-dismiss"
            onClick={clearActionError}
            aria-label="关闭错误提示"
          >
            <X size={12} />
          </button>
        </div>
      )}
    </section>
  );
}

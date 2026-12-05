import type { UpdateDownloadProgress, UpdateStateSnapshot } from "../../shared/types";
import {
  buildVersionReleaseUrl,
  formatUpdaterError,
  normalizeReleaseNotes
} from "./release-manifest-parser";
import {
  PROGRESS_EMIT_INTERVAL_MS,
  type NativeAutoUpdaterLike
} from "./updater-types";

export async function loadElectronAutoUpdater(): Promise<NativeAutoUpdaterLike> {
  const mod = (await import("electron-updater")) as {
    autoUpdater?: NativeAutoUpdaterLike;
    default?: { autoUpdater?: NativeAutoUpdaterLike };
  };
  const updater = mod.autoUpdater ?? mod.default?.autoUpdater;
  if (!updater) {
    throw new Error("electron-updater autoUpdater instance unavailable");
  }
  return updater;
}

export interface NativeUpdaterBindingsHost {
  getState: () => UpdateStateSnapshot;
  emitState: (patch: Partial<UpdateStateSnapshot>) => UpdateStateSnapshot;
  clearVerifiedPending: () => void;
  getLastProgressEmitMs: () => number;
  setLastProgressEmitMs: (ms: number) => void;
  isInstalling: () => boolean;
  clearInstallingAndNotifyFailure: () => void;
  isActiveCheckSilent: () => boolean;
  isNativeOpActive?: () => boolean;
  onNativeDownloadVerified?: () => void;
  getNativeSourceLabel?: () => string | undefined;
}

export function bindNativeAutoUpdaterEvents(
  updater: NativeAutoUpdaterLike,
  host: NativeUpdaterBindingsHost
): void {
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = true;
  updater.autoRunAppAfterInstall = true;
  updater.allowPrerelease = false;
  updater.disableWebInstaller = true;
  updater.logger = {
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {}
  };

  const resolveSourceLabel = () => host.getNativeSourceLabel?.() ?? "GitHub 官方源";

  updater.on("checking-for-update", () => {
    if (host.isNativeOpActive && !host.isNativeOpActive()) return;
    const status = host.getState().status;
    if (status === "downloading" || status === "downloaded") return;
    host.emitState({
      status: "checking",
      errorMessage: undefined
    });
  });

  updater.on("update-available", (info) => {
    if (host.isNativeOpActive && !host.isNativeOpActive()) return;
    const version = String(info?.version ?? "").trim().replace(/^v/i, "");
    host.clearVerifiedPending();
    host.emitState({
      status: "available",
      availableVersion: version || undefined,
      releaseName: info?.releaseName
        ? String(info.releaseName)
        : version
          ? `v${version}`
          : undefined,
      releaseNotes: normalizeReleaseNotes(info?.releaseNotes),
      releaseDate: info?.releaseDate,
      releaseUrl: buildVersionReleaseUrl(version || undefined),
      trustLevel: "authoritative",
      activeSourceLabel: resolveSourceLabel(),
      downloadProgress: undefined,
      checkedAt: new Date().toISOString(),
      errorMessage: undefined
    });
  });

  updater.on("update-not-available", () => {
    if (host.isNativeOpActive && !host.isNativeOpActive()) return;
    host.clearVerifiedPending();
    host.emitState({
      status: "not-available",
      availableVersion: undefined,
      releaseName: undefined,
      releaseNotes: undefined,
      releaseDate: undefined,
      trustLevel: "authoritative",
      activeSourceLabel: resolveSourceLabel(),
      downloadProgress: undefined,
      checkedAt: new Date().toISOString(),
      errorMessage: undefined
    });
  });

  updater.on("download-progress", (progress) => {
    if (host.isNativeOpActive && !host.isNativeOpActive()) return;
    const now = Date.now();
    const percent = Math.max(0, Math.min(100, Number(progress?.percent ?? 0)));
    if (percent > 0 && percent < 100 && now - host.getLastProgressEmitMs() < PROGRESS_EMIT_INTERVAL_MS) {
      return;
    }
    host.setLastProgressEmitMs(now);
    const sourceLabel = resolveSourceLabel();
    const normalized: UpdateDownloadProgress = {
      percent,
      transferred: Math.max(0, Number(progress?.transferred ?? 0)),
      total: Math.max(0, Number(progress?.total ?? 0)),
      bytesPerSecond: Math.max(0, Number(progress?.bytesPerSecond ?? 0)),
      sourceLabel
    };
    host.emitState({
      status: "downloading",
      activeSourceLabel: sourceLabel,
      downloadProgress: normalized,
      errorMessage: undefined
    });
  });

  updater.on("update-downloaded", (info) => {
    if (host.isNativeOpActive && !host.isNativeOpActive()) return;
    const state = host.getState();
    const version = String(info?.version ?? state.availableVersion ?? "")
      .trim()
      .replace(/^v/i, "");
    const prevTotal = state.downloadProgress?.total ?? 0;
    const sourceLabel = state.activeSourceLabel ?? resolveSourceLabel();
    host.onNativeDownloadVerified?.();
    host.emitState({
      status: "downloaded",
      availableVersion: version || state.availableVersion,
      releaseName: info?.releaseName ? String(info.releaseName) : state.releaseName,
      releaseNotes: normalizeReleaseNotes(info?.releaseNotes) ?? state.releaseNotes,
      releaseDate: info?.releaseDate ?? state.releaseDate,
      releaseUrl: buildVersionReleaseUrl(version || state.availableVersion),
      trustLevel: "authoritative",
      activeSourceLabel: sourceLabel,
      downloadProgress: {
        percent: 100,
        transferred: prevTotal,
        total: prevTotal,
        bytesPerSecond: 0,
        sourceLabel
      },
      errorMessage: undefined
    });
  });

  updater.on("error", (err) => {
    if (host.isInstalling()) {
      host.clearInstallingAndNotifyFailure();
    }
    if (host.isNativeOpActive && !host.isNativeOpActive()) return;
    if (host.isActiveCheckSilent() && host.getState().status === "checking") {
      host.emitState({
        status: "idle",
        errorMessage: undefined
      });
      return;
    }
    host.emitState({
      status: "error",
      errorMessage: formatUpdaterError(err)
    });
  });
}

export async function runInjectedNativeCheckFlow(options: {
  silent: boolean;
  ensureNativeUpdater: () => Promise<NativeAutoUpdaterLike>;
  getState: () => UpdateStateSnapshot;
  emitState: (patch: Partial<UpdateStateSnapshot>) => UpdateStateSnapshot;
  setNativeUpdaterChecked: (checked: boolean) => void;
}): Promise<UpdateStateSnapshot> {
  try {
    const updater = await options.ensureNativeUpdater();
    await updater.checkForUpdates();
    options.setNativeUpdaterChecked(true);
    if (options.getState().status === "checking") {
      options.emitState({
        status: "not-available",
        trustLevel: "authoritative",
        checkedAt: new Date().toISOString()
      });
    }
    return options.getState();
  } catch (err) {
    options.setNativeUpdaterChecked(false);
    if (options.silent) return options.emitState({ status: "idle", errorMessage: undefined });
    return options.emitState({
      status: "error",
      errorMessage: formatUpdaterError(err),
      checkedAt: new Date().toISOString()
    });
  }
}

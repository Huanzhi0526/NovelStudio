import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_RELEASES_URL, APP_WEBSITE_URL } from "../../shared/brand";
import type { UpdateChannelMode, UpdateSourcePreferences, UpdateStateSnapshot } from "../../shared/types";
import { runDifferentialWithFallbackFlow } from "./differential-updater";
import { bindNativeAutoUpdaterEvents, loadElectronAutoUpdater, runInjectedNativeCheckFlow } from "./native-updater-bridge";
import {
  compareSemver, detectUpdateSupportMode, formatUpdaterError, normalizeReleaseNotes,
  parseLatestYamlToManifest, parseSemverParts, sanitizeReleaseUrl
} from "./release-manifest-parser";
import { isAllowedExternalDownloadUrl, normalizeUpdateChannelMode, resolveBestDownloadUrl } from "./update-source-resolver";
import { runNativeFallbackDownloadFlow, runTieredSourceCheckFlow, runVerifiedOrNativeInstall } from "./updater-state-helpers";
import {
  DEFAULT_STARTUP_CHECK_DELAY_MS,
  type AppUpdaterServiceOptions, type NativeAutoUpdaterLike, type NativeDownloadProgressLike,
  type NativeUpdateInfoLike, type PendingVerifiedAsset
} from "./updater-types";

export {
  compareSemver, DEFAULT_STARTUP_CHECK_DELAY_MS, detectUpdateSupportMode, formatUpdaterError,
  normalizeReleaseNotes, parseLatestYamlToManifest, parseSemverParts, sanitizeReleaseUrl,
  type AppUpdaterServiceOptions, type NativeAutoUpdaterLike, type NativeDownloadProgressLike, type NativeUpdateInfoLike
};

export class AppUpdaterService {
  private state: UpdateStateSnapshot;
  private readonly options: AppUpdaterServiceOptions;
  private overrideSourcePreferences: UpdateSourcePreferences | null = null;
  private nativeUpdater: NativeAutoUpdaterLike | null | undefined;
  private nativeBound = false;
  private nativeUpdaterChecked = false;
  private checkingPromise: Promise<UpdateStateSnapshot> | null = null;
  private downloadingPromise: Promise<UpdateStateSnapshot> | null = null;
  private activeCheckController: AbortController | null = null;
  private activeDownloadController: AbortController | null = null;
  private sourceEpoch = 0;
  private activeCheckSilent = false;
  private installing = false;
  private lastProgressEmitMs = 0;
  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingVerifiedAsset: PendingVerifiedAsset | null = null;
  private verifiedInstallerPath: string | null = null;
  private activeNativeOpEpoch: number | null = null;
  private nativeDownloadVerifiedEpoch: number | null = null;
  private activeNativeCancel: (() => void) | null = null;
  private nativeSourceLabel: string | undefined = undefined;
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly userDataDir: string;
  private readonly fetchImpl: typeof fetch;
  private readonly verifyDns: boolean;
  private readonly hasCustomFetch: boolean;
  private readonly hasInjectedNativeUpdater: boolean;

  constructor(options: AppUpdaterServiceOptions) {
    this.options = options;
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? (this.platform === "win32" ? "x64" : process.arch);
    this.env = options.env ?? process.env;
    const resourcesPath = options.resourcesPath ?? process.resourcesPath ?? "";
    const hasAppUpdateConfig =
      options.hasAppUpdateConfig !== undefined
        ? options.hasAppUpdateConfig
        : Boolean(resourcesPath && existsSync(join(resourcesPath, "app-update.yml")));

    const support = detectUpdateSupportMode({
      isPackaged: options.isPackaged,
      platform: this.platform,
      hasAppUpdateConfig,
      env: this.env
    });

    this.userDataDir = options.userDataDir ?? tmpdir();
    this.hasCustomFetch = Boolean(options.fetchImpl);
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.verifyDns = options.verifyDns ?? !options.fetchImpl;
    this.hasInjectedNativeUpdater = Boolean(options.nativeUpdater);
    this.nativeUpdater = options.nativeUpdater;

    const initialPrefs = this.resolveSourcePreferences();
    this.state = {
      status: "idle",
      currentVersion: options.currentVersion.trim().replace(/^v/i, "") || "0.1.0",
      supportMode: support.mode,
      ...(support.reason ? { supportReason: support.reason } : {}),
      releaseUrl: APP_RELEASES_URL,
      channelMode: normalizeUpdateChannelMode(initialPrefs.updateChannelMode)
    };
  }

  private resolveSourcePreferences(): UpdateSourcePreferences {
    const base = this.options.getSourcePreferences?.() ?? {};
    return this.overrideSourcePreferences ? { ...base, ...this.overrideSourcePreferences } : base;
  }

  getState(): UpdateStateSnapshot {
    return {
      ...this.state,
      ...(this.state.downloadProgress ? { downloadProgress: { ...this.state.downloadProgress } } : {})
    };
  }

  updateSourcePreferences(prefs: UpdateSourcePreferences): UpdateStateSnapshot {
    this.sourceEpoch += 1;
    this.overrideSourcePreferences = { ...prefs };
    const effective = this.resolveSourcePreferences();
    const channelMode: UpdateChannelMode = normalizeUpdateChannelMode(effective.updateChannelMode);
    if (this.installing) return this.emitState({ channelMode });

    this.checkingPromise = null;
    if (this.activeCheckController) {
      this.activeCheckController.abort(new Error("更新源配置已变更，已取消旧检查"));
      this.activeCheckController = null;
    }
    if (this.activeDownloadController) {
      this.activeDownloadController.abort(new Error("更新源配置已变更，已取消旧下载"));
      this.activeDownloadController = null;
    }
    if (this.verifiedInstallerPath) {
      try {
        rmSync(this.verifiedInstallerPath, { force: true });
      } catch {
        // ignore cleanup failure
      }
    }
    this.pendingVerifiedAsset = null;
    this.verifiedInstallerPath = null;
    this.nativeUpdaterChecked = false;
    this.activeNativeOpEpoch = null;
    this.nativeDownloadVerifiedEpoch = null;
    if (this.activeNativeCancel) {
      try { this.activeNativeCancel(); } catch { /* ignore */ }
      this.activeNativeCancel = null;
    }
    this.nativeSourceLabel = undefined;

    return this.emitState({
      status: "idle",
      availableVersion: undefined,
      releaseName: undefined,
      releaseNotes: undefined,
      releaseDate: undefined,
      releaseUrl: APP_RELEASES_URL,
      downloadUrl: undefined,
      trustLevel: undefined,
      activeSourceLabel: undefined,
      downloadProgress: undefined,
      errorMessage: undefined,
      channelMode
    });
  }

  scheduleStartupCheck(enabled: boolean, delayMs = DEFAULT_STARTUP_CHECK_DELAY_MS): void {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (!enabled || !this.options.isPackaged) return;
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null;
      void this.checkForUpdates({ silent: true });
    }, Math.max(0, delayMs));
    this.startupTimer.unref?.();
  }

  dispose(): void {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.activeCheckController) {
      this.activeCheckController.abort(new Error("应用退出，已取消更新检查"));
      this.activeCheckController = null;
    }
    if (this.activeDownloadController) {
      this.activeDownloadController.abort(new Error("应用退出，已取消更新下载"));
      this.activeDownloadController = null;
    }
    this.activeNativeOpEpoch = null;
    this.nativeDownloadVerifiedEpoch = null;
    if (this.activeNativeCancel) {
      try { this.activeNativeCancel(); } catch { /* ignore */ }
      this.activeNativeCancel = null;
    }
  }

  private emitState(patch: Partial<UpdateStateSnapshot>): UpdateStateSnapshot {
    this.state = { ...this.state, ...patch };
    const snapshot = this.getState();
    this.options.onStateChange?.(snapshot);
    return snapshot;
  }

  private async ensureNativeUpdater(): Promise<NativeAutoUpdaterLike> {
    if (!this.nativeUpdater) {
      this.nativeUpdater = await loadElectronAutoUpdater();
    }
    const updater = this.nativeUpdater;
    if (!this.nativeBound) {
      this.nativeBound = true;
      bindNativeAutoUpdaterEvents(updater, {
        getState: () => this.state,
        emitState: (patch) => this.emitState(patch),
        clearVerifiedPending: () => {
          this.pendingVerifiedAsset = null;
          this.verifiedInstallerPath = null;
        },
        getLastProgressEmitMs: () => this.lastProgressEmitMs,
        setLastProgressEmitMs: (ms) => { this.lastProgressEmitMs = ms; },
        isInstalling: () => this.installing,
        clearInstallingAndNotifyFailure: () => {
          this.installing = false;
          this.options.onInstallQuitFailed?.();
        },
        isActiveCheckSilent: () => this.activeCheckSilent,
        isNativeOpActive: () => this.activeNativeOpEpoch !== null && this.activeNativeOpEpoch === this.sourceEpoch,
        onNativeDownloadVerified: () => {
          if (this.activeNativeOpEpoch !== null && this.activeNativeOpEpoch === this.sourceEpoch) {
            this.nativeDownloadVerifiedEpoch = this.sourceEpoch;
          }
        },
        getNativeSourceLabel: () => this.nativeSourceLabel
      });
    }
    return updater;
  }

  async checkForUpdates(options?: { silent?: boolean }): Promise<UpdateStateSnapshot> {
    if (this.state.status === "downloading" || this.state.status === "downloaded") {
      return this.getState();
    }
    if (this.checkingPromise) return this.checkingPromise;

    const silent = Boolean(options?.silent);
    this.activeCheckSilent = silent;
    const checkEpoch = this.sourceEpoch;
    const prefs = this.resolveSourcePreferences();
    const channelMode = normalizeUpdateChannelMode(prefs.updateChannelMode);

    const run = async (): Promise<UpdateStateSnapshot> => {
      this.emitState({ status: "checking", channelMode, errorMessage: undefined });

      if (this.state.supportMode === "native" && this.hasInjectedNativeUpdater && !this.hasCustomFetch) {
        this.activeNativeOpEpoch = checkEpoch;
        return runInjectedNativeCheckFlow({
          silent,
          ensureNativeUpdater: () => this.ensureNativeUpdater(),
          getState: () => this.getState(),
          emitState: (patch) => this.emitState(patch),
          setNativeUpdaterChecked: (checked) => { this.nativeUpdaterChecked = checked; }
        });
      }

      const checkController = new AbortController();
      this.activeCheckController = checkController;
      try {
        return await runTieredSourceCheckFlow({
          silent,
          prefs,
          currentVersion: this.state.currentVersion,
          platform: this.platform,
          arch: this.arch,
          env: this.env,
          fetchImpl: this.fetchImpl,
          lookupImpl: this.options.lookupImpl,
          verifyDns: this.verifyDns,
          signal: checkController.signal,
          isStale: () => checkEpoch !== this.sourceEpoch,
          getState: () => this.getState(),
          emitState: (patch) => this.emitState(patch),
          setPendingAsset: (asset) => { this.pendingVerifiedAsset = asset; },
          clearVerifiedInstallerPath: () => { this.verifiedInstallerPath = null; }
        });
      } finally {
        if (this.activeCheckController === checkController) {
          this.activeCheckController = null;
        }
      }
    };

    const checkPromise = run().finally(() => {
      if (this.checkingPromise === checkPromise) this.checkingPromise = null;
      if (this.sourceEpoch === checkEpoch) this.activeCheckSilent = false;
    });
    this.checkingPromise = checkPromise;
    return checkPromise;
  }

  async downloadUpdate(): Promise<UpdateStateSnapshot> {
    if (this.state.status === "downloaded") return this.getState();
    if (this.downloadingPromise) return this.downloadingPromise;
    if (this.state.trustLevel === "mirror-unverified") {
      throw new Error(
        "当前仅通过加速节点发现新版本，尚未完成官方 SHA-512 直连核验，已禁止应用内静默安装，请前往下载页手动更新。"
      );
    }
    if (this.state.supportMode !== "native") {
      await this.openDownloadUrl();
      return this.getState();
    }
    if (
      this.state.status !== "available" &&
      !(this.state.status === "error" && this.state.availableVersion)
    ) {
      throw new Error("当前没有待下载的新版本，请先检查更新。");
    }

    const downloadEpoch = this.sourceEpoch;
    const prefs = this.resolveSourcePreferences();
    const channelMode = normalizeUpdateChannelMode(prefs.updateChannelMode);
    const verifiedAsset = this.pendingVerifiedAsset;

    const run = async (): Promise<UpdateStateSnapshot> => {
      this.lastProgressEmitMs = 0;
      if (verifiedAsset && this.state.trustLevel === "authoritative") {
        let ownController: AbortController | null = null;
        return runDifferentialWithFallbackFlow({
          supportMode: this.state.supportMode,
          platform: this.platform,
          env: this.env,
          verifiedAsset,
          prefs,
          channelMode,
          userDataDir: this.userDataDir,
          fetchImpl: this.fetchImpl,
          lookupImpl: this.options.lookupImpl,
          verifyDns: this.verifyDns,
          isStale: () => downloadEpoch !== this.sourceEpoch,
          getState: () => this.getState(),
          emitState: (patch) => this.emitState(patch),
          setActiveController: (controller) => {
            if (controller) {
              ownController = controller;
              this.activeDownloadController = controller;
            } else if (this.activeDownloadController === ownController) {
              this.activeDownloadController = null;
            }
          },
          setVerifiedInstallerPath: (filePath) => { this.verifiedInstallerPath = filePath; },
          getLastProgressEmitMs: () => this.lastProgressEmitMs,
          setLastProgressEmitMs: (ms) => { this.lastProgressEmitMs = ms; }
        });
      }

      return runNativeFallbackDownloadFlow({
        channelMode,
        nativeUpdaterChecked: this.nativeUpdaterChecked,
        ensureNativeUpdater: () => this.ensureNativeUpdater(),
        getState: () => this.getState(),
        emitState: (patch) => this.emitState(patch),
        isStale: () => downloadEpoch !== this.sourceEpoch,
        onNativeDownloadBegin: () => {
          this.activeNativeOpEpoch = downloadEpoch;
          this.nativeDownloadVerifiedEpoch = null;
          let cancelled = false;
          const token = {
            get cancelled() { return cancelled; },
            cancel() { cancelled = true; }
          };
          this.activeNativeCancel = () => token.cancel();
          return { cancelToken: token };
        },
        onNativeDownloadEnd: (succeeded) => {
          this.activeNativeCancel = null;
          if (!succeeded && this.nativeDownloadVerifiedEpoch === downloadEpoch) {
            this.nativeDownloadVerifiedEpoch = null;
          }
        }
      });
    };

    this.downloadingPromise = run().finally(() => {
      this.downloadingPromise = null;
    });
    return this.downloadingPromise;
  }

  async installUpdate(): Promise<{ started: boolean }> {
    if (this.installing) return { started: true };
    if (this.state.trustLevel === "mirror-unverified") {
      throw new Error("当前更新未经官方 SHA-512 校验，禁止应用内静默安装。");
    }
    if (this.state.supportMode !== "native") {
      await this.openDownloadUrl();
      return { started: false };
    }
    if (this.state.status !== "downloaded") {
      throw new Error("更新包尚未下载完成，无法立即安装。");
    }

    this.installing = true;
    try {
      const result = await runVerifiedOrNativeInstall({
        verifiedInstallerPath: this.verifiedInstallerPath,
        pendingVerifiedAsset: this.pendingVerifiedAsset,
        hasVerifiedNativeDownload:
          this.nativeDownloadVerifiedEpoch !== null &&
          this.nativeDownloadVerifiedEpoch === this.sourceEpoch,
        platform: this.platform,
        env: this.env,
        launchVerifiedInstaller: this.options.launchVerifiedInstaller,
        prepareForInstallQuit: this.options.prepareForInstallQuit,
        ensureNativeUpdater: () => this.ensureNativeUpdater(),
        isStillInstalling: () => this.installing
      });
      if (!result.started) this.installing = false;
      return result;
    } catch (err) {
      this.installing = false;
      this.options.onInstallQuitFailed?.();
      this.emitState({ status: "error", errorMessage: formatUpdaterError(err) });
      throw err;
    }
  }

  async openReleasePage(): Promise<{ url: string }> {
    const safeUrl = sanitizeReleaseUrl(this.state.releaseUrl);
    await this.options.openExternalUrl?.(safeUrl);
    return { url: safeUrl };
  }

  async openOfficialWebsite(): Promise<{ url: string }> {
    await this.options.openExternalUrl?.(APP_WEBSITE_URL);
    return { url: APP_WEBSITE_URL };
  }

  async openDownloadUrl(): Promise<{ url: string }> {
    if (this.state.trustLevel === "mirror-unverified") {
      await this.options.openExternalUrl?.(APP_RELEASES_URL);
      return { url: APP_RELEASES_URL };
    }
    const prefs = this.resolveSourcePreferences();
    const candidate =
      this.state.downloadUrl ||
      resolveBestDownloadUrl({
        prefs,
        version: this.state.availableVersion,
        fileName: this.pendingVerifiedAsset?.file,
        releaseUrl: this.state.releaseUrl,
        trustLevel: this.state.trustLevel
      });
    const safeUrl = isAllowedExternalDownloadUrl(candidate, prefs)
      ? candidate
      : sanitizeReleaseUrl(this.state.releaseUrl);
    await this.options.openExternalUrl?.(safeUrl);
    return { url: safeUrl };
  }
}

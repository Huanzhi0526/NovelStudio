import { rmSync } from "node:fs";
import { join } from "node:path";
import { APP_DEFAULT_OFFICIAL_UPDATE_BASE_URL, APP_RELEASES_URL } from "../../shared/brand";
import type {
  UpdateChannelMode,
  UpdateSourcePreferences,
  UpdateStateSnapshot
} from "../../shared/types";
import { runTieredMetadataCheck } from "./metadata-fetcher";
import { compareSemver, formatUpdaterError, sanitizeReleaseUrl } from "./release-manifest-parser";
import {
  buildAssetDownloadCandidates,
  isValidSha512Base64,
  normalizeUpdateChannelMode,
  resolveAuthoritativeOfficialBaseUrl,
  resolveBestDownloadUrl,
  resolveBuiltInOfficialBaseUrl,
  resolveManifestAsset,
  sanitizeCustomUpdateUrl,
  type DnsLookupImpl,
  type MetadataSourceCandidate
} from "./update-source-resolver";
import {
  PROGRESS_EMIT_INTERVAL_MS,
  type NativeAutoUpdaterLike,
  type ParsedMetadataOutcome,
  type PendingVerifiedAsset
} from "./updater-types";
import { downloadVerifiedAsset, verifyFileIntegrity } from "./verified-asset-downloader";
import { launchDefaultVerifiedInstaller } from "./verified-installer-launcher";

export function buildMetadataTransition(options: {
  currentVersion: string;
  platform: NodeJS.Platform;
  arch: string;
  env: NodeJS.ProcessEnv;
  outcome: ParsedMetadataOutcome;
  candidate: MetadataSourceCandidate;
  prefs: UpdateSourcePreferences;
  channelMode: UpdateChannelMode;
}): {
  pendingVerifiedAsset: PendingVerifiedAsset | null;
  statePatch: Partial<UpdateStateSnapshot>;
} {
  const { outcome, candidate, prefs, channelMode } = options;
  const cmp = compareSemver(outcome.version, options.currentVersion);
  if (cmp <= 0) {
    return {
      pendingVerifiedAsset: null,
      statePatch: {
        status: "not-available",
        availableVersion: undefined,
        releaseName: undefined,
        releaseNotes: undefined,
        releaseDate: outcome.releaseDate,
        releaseUrl: APP_RELEASES_URL,
        downloadUrl: undefined,
        trustLevel: candidate.trustLevel,
        activeSourceLabel: candidate.label,
        channelMode,
        downloadProgress: undefined,
        checkedAt: new Date().toISOString(),
        errorMessage: undefined
      }
    };
  }

  const resolvedAsset = outcome.manifest
    ? resolveManifestAsset(outcome.manifest, {
        platform: options.platform,
        arch: options.arch,
        env: options.env
      })
    : null;

  const sourceKind = candidate.kind === "official-custom" ? "official-custom" : "github-direct";
  const sourceBaseUrl =
    sourceKind === "official-custom"
      ? candidate.trustLevel === "authoritative"
        ? resolveAuthoritativeOfficialBaseUrl(prefs)
        : resolveBuiltInOfficialBaseUrl()
      : `${APP_RELEASES_URL}/download/v${encodeURIComponent(outcome.version)}`;
  const pendingVerifiedAsset: PendingVerifiedAsset | null =
    candidate.trustLevel === "authoritative" &&
    resolvedAsset &&
    resolvedAsset.asset.size > 0 &&
    isValidSha512Base64(resolvedAsset.asset.sha512)
      ? {
          version: outcome.version,
          file: resolvedAsset.asset.file,
          size: resolvedAsset.asset.size,
          sha512: resolvedAsset.asset.sha512,
          sourceKind,
          ...(sourceBaseUrl ? { sourceBaseUrl } : {}),
          ...(resolvedAsset.asset.blockmap ? { blockmap: resolvedAsset.asset.blockmap } : {})
        }
      : null;

  const safeReleaseUrl =
    candidate.trustLevel === "mirror-unverified"
      ? APP_RELEASES_URL
      : sanitizeReleaseUrl(outcome.releaseUrl);
  const downloadUrl = resolveBestDownloadUrl({
    prefs,
    version: outcome.version,
    fileName: candidate.trustLevel === "authoritative" ? resolvedAsset?.asset.file : undefined,
    releaseUrl: safeReleaseUrl,
    trustLevel: candidate.trustLevel
  });

  return {
    pendingVerifiedAsset,
    statePatch: {
      status: "available",
      availableVersion: outcome.version,
      releaseName: outcome.releaseName ?? `v${outcome.version}`,
      releaseNotes: outcome.releaseNotes,
      releaseDate: outcome.releaseDate,
      releaseUrl: safeReleaseUrl,
      downloadUrl,
      trustLevel: candidate.trustLevel,
      activeSourceLabel: candidate.label,
      channelMode,
      downloadProgress: undefined,
      checkedAt: new Date().toISOString(),
      errorMessage: undefined
    }
  };
}

export async function runTieredSourceCheckFlow(options: {
  silent: boolean;
  prefs: UpdateSourcePreferences;
  currentVersion: string;
  platform: NodeJS.Platform;
  arch: string;
  env: NodeJS.ProcessEnv;
  fetchImpl: typeof fetch;
  lookupImpl?: DnsLookupImpl;
  verifyDns: boolean;
  signal?: AbortSignal;
  isStale: () => boolean;
  getState: () => UpdateStateSnapshot;
  emitState: (patch: Partial<UpdateStateSnapshot>) => UpdateStateSnapshot;
  setPendingAsset: (asset: PendingVerifiedAsset | null) => void;
  clearVerifiedInstallerPath: () => void;
}): Promise<UpdateStateSnapshot> {
  const channelMode = normalizeUpdateChannelMode(options.prefs.updateChannelMode);
  const hasValidOfficial = Boolean(
    sanitizeCustomUpdateUrl(options.prefs.customUpdateBaseUrl, { trailingSlash: false }) ||
      sanitizeCustomUpdateUrl(APP_DEFAULT_OFFICIAL_UPDATE_BASE_URL, { trailingSlash: false })
  );
  if (channelMode === "official-custom" && !hasValidOfficial) {
    if (options.silent) {
      return options.emitState({ status: "idle", channelMode, errorMessage: undefined });
    }
    return options.emitState({
      status: "error",
      channelMode,
      errorMessage: "已选择「仅官网主源（huanzhi.me）」，请先在设置中填写有效的 HTTPS 官网更新源地址。",
      checkedAt: new Date().toISOString()
    });
  }

  const resolution = await runTieredMetadataCheck({
    ctx: {
      currentVersion: options.currentVersion,
      platform: options.platform,
      arch: options.arch,
      env: options.env,
      fetchImpl: options.fetchImpl,
      lookupImpl: options.lookupImpl,
      verifyDns: options.verifyDns,
      signal: options.signal
    },
    prefs: options.prefs,
    channelMode,
    isStale: options.isStale
  });

  if (resolution.kind === "stale") return options.getState();
  if (resolution.kind === "matched") {
    const transition = buildMetadataTransition({
      currentVersion: options.currentVersion,
      platform: options.platform,
      arch: options.arch,
      env: options.env,
      outcome: resolution.outcome,
      candidate: resolution.candidate,
      prefs: options.prefs,
      channelMode
    });
    options.setPendingAsset(transition.pendingVerifiedAsset);
    options.clearVerifiedInstallerPath();
    return options.emitState(transition.statePatch);
  }
  if (resolution.kind === "not-found") {
    options.setPendingAsset(null);
    options.clearVerifiedInstallerPath();
    if (options.silent) {
      return options.emitState({ status: "idle", channelMode, errorMessage: undefined });
    }
    return options.emitState({
      status: "not-available",
      availableVersion: undefined,
      releaseNotes: undefined,
      trustLevel: "authoritative",
      channelMode,
      checkedAt: new Date().toISOString(),
      errorMessage: undefined
    });
  }
  if (options.silent) {
    return options.emitState({ status: "idle", channelMode, errorMessage: undefined });
  }
  return options.emitState({
    status: "error",
    channelMode,
    errorMessage: formatUpdaterError(resolution.error),
    checkedAt: new Date().toISOString()
  });
}

export async function runVerifiedDownloadFlow(options: {
  platform?: NodeJS.Platform;
  verifiedAsset: PendingVerifiedAsset;
  prefs: UpdateSourcePreferences;
  channelMode: UpdateChannelMode;
  userDataDir: string;
  fetchImpl: typeof fetch;
  lookupImpl?: DnsLookupImpl;
  verifyDns: boolean;
  signal?: AbortSignal;
  isStale: () => boolean;
  getState: () => UpdateStateSnapshot;
  emitState: (patch: Partial<UpdateStateSnapshot>) => UpdateStateSnapshot;
  setActiveController: (controller: AbortController | null) => void;
  setVerifiedInstallerPath: (filePath: string | null) => void;
  getLastProgressEmitMs: () => number;
  setLastProgressEmitMs: (ms: number) => void;
  onFullDownloadVerified?: (filePath: string, signal: AbortSignal) => Promise<void>;
}): Promise<UpdateStateSnapshot> {
  const { verifiedAsset, prefs, channelMode } = options;
  const candidates = buildAssetDownloadCandidates({
    prefs,
    fileName: verifiedAsset.file,
    version: verifiedAsset.version,
    authoritativeSourceKind: verifiedAsset.sourceKind,
    authoritativeSourceBaseUrl: verifiedAsset.sourceBaseUrl
  });
  if (candidates.length === 0) {
    return options.emitState({
      status: "error",
      channelMode,
      errorMessage: "当前更新源策略下没有可用的下载节点，请检查官网源设置。"
    });
  }

  const controller = new AbortController();
  options.setActiveController(controller);
  options.emitState({
    status: "downloading",
    channelMode,
    activeSourceLabel: candidates[0].label,
    downloadProgress: {
      percent: 0,
      transferred: 0,
      total: verifiedAsset.size,
      bytesPerSecond: 0,
      sourceLabel: candidates[0].label
    },
    errorMessage: undefined
  });

  try {
    const result = await downloadVerifiedAsset({
      candidates: candidates.map((c) => ({ url: c.url, label: c.label })),
      destDir: join(options.userDataDir, "pending-updates"),
      fileName: verifiedAsset.file,
      expectedSize: verifiedAsset.size,
      expectedSha512: verifiedAsset.sha512,
      fetchImpl: options.fetchImpl,
      lookupImpl: options.lookupImpl,
      verifyDns: options.verifyDns,
      signal: controller.signal,
      onProgress: (progress) => {
        if (options.isStale()) return;
        const now = Date.now();
        if (
          progress.percent > 0 &&
          progress.percent < 100 &&
          now - options.getLastProgressEmitMs() < PROGRESS_EMIT_INTERVAL_MS
        ) {
          return;
        }
        options.setLastProgressEmitMs(now);
        options.emitState({
          status: "downloading",
          activeSourceLabel: progress.sourceLabel ?? options.getState().activeSourceLabel,
          downloadProgress: progress,
          errorMessage: undefined
        });
      }
    });
    if (options.isStale()) {
      try {
        rmSync(result.filePath, { force: true });
      } catch {
        // ignore cleanup
      }
      return options.getState();
    }
    options.setVerifiedInstallerPath(result.filePath);
    const downloadedSnapshot = options.emitState({
      status: "downloaded",
      activeSourceLabel: result.sourceLabel,
      channelMode,
      downloadProgress: {
        percent: 100,
        transferred: result.size,
        total: result.size,
        bytesPerSecond: 0,
        sourceLabel: result.sourceLabel
      },
      errorMessage: undefined
    });
    // Optional differential cache seeding runs strictly off the install-ready critical path
    if (options.onFullDownloadVerified) {
      const seedController = new AbortController();
      void Promise.resolve()
        .then(() => options.onFullDownloadVerified?.(result.filePath, seedController.signal))
        .catch(() => {});
    }
    return downloadedSnapshot;
  } catch (err) {
    if (options.isStale()) return options.getState();
    options.setVerifiedInstallerPath(null);
    return options.emitState({
      status: "error",
      channelMode,
      errorMessage: formatUpdaterError(err)
    });
  } finally {
    options.setActiveController(null);
  }
}

export async function runVerifiedOrNativeInstall(options: {
  verifiedInstallerPath: string | null;
  pendingVerifiedAsset: PendingVerifiedAsset | null;
  hasVerifiedNativeDownload?: boolean;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  launchVerifiedInstaller?: (filePath: string) => Promise<void>;
  prepareForInstallQuit?: () => Promise<boolean | void>;
  ensureNativeUpdater: () => Promise<NativeAutoUpdaterLike>;
  isStillInstalling: () => boolean;
}): Promise<{ started: boolean }> {
  if (options.verifiedInstallerPath) {
    if (!options.pendingVerifiedAsset) {
      throw new Error("缺少权威清单校验信息，已中止安装。");
    }
    const { size, sha512 } = options.pendingVerifiedAsset;
    await verifyFileIntegrity(options.verifiedInstallerPath, size, sha512);
    const allowed = await options.prepareForInstallQuit?.();
    if (allowed === false) return { started: false };
    // Re-verify the exact artifact after quit approval to eliminate TOCTOU during dialog wait
    await verifyFileIntegrity(options.verifiedInstallerPath, size, sha512);
    if (options.launchVerifiedInstaller) {
      await options.launchVerifiedInstaller(options.verifiedInstallerPath);
    } else {
      await launchDefaultVerifiedInstaller({
        platform: options.platform,
        env: options.env,
        filePath: options.verifiedInstallerPath,
        expectedSize: size,
        expectedSha512: sha512
      });
    }
    return { started: true };
  }

  if (!options.hasVerifiedNativeDownload) {
    throw new Error("未检测到已通过权威校验的安装包，已拒绝执行静默安装。");
  }
  const updater = await options.ensureNativeUpdater();
  const allowed = await options.prepareForInstallQuit?.();
  if (allowed === false) return { started: false };
  updater.quitAndInstall(true, true);
  if (!options.isStillInstalling()) return { started: false };
  return { started: true };
}

export async function runNativeFallbackDownloadFlow(options: {
  channelMode: UpdateChannelMode;
  nativeUpdaterChecked: boolean;
  ensureNativeUpdater: () => Promise<NativeAutoUpdaterLike>;
  getState: () => UpdateStateSnapshot;
  emitState: (patch: Partial<UpdateStateSnapshot>) => UpdateStateSnapshot;
  isStale?: () => boolean;
  onNativeDownloadBegin?: () => { cancelToken?: unknown };
  onNativeDownloadEnd?: (succeeded: boolean) => void;
}): Promise<UpdateStateSnapshot> {
  if (options.channelMode === "official-custom") {
    return options.emitState({
      status: "error",
      channelMode: options.channelMode,
      errorMessage: "官网主源未提供包含有效 SHA-512 的安装包清单，已拒绝回退下载。"
    });
  }
  if (!options.nativeUpdaterChecked) {
    return options.emitState({
      status: "error",
      channelMode: options.channelMode,
      errorMessage:
        "官方清单暂未包含当前平台的 SHA-512 校验信息，无法执行应用内静默更新，请点击「手动下载安装」前往官方发布页获取。"
    });
  }

  const { cancelToken } = options.onNativeDownloadBegin?.() ?? {};
  options.emitState({
    status: "downloading",
    channelMode: options.channelMode,
    activeSourceLabel: "GitHub 官方源",
    downloadProgress: {
      percent: 0,
      transferred: 0,
      total: 0,
      bytesPerSecond: 0,
      sourceLabel: "GitHub 官方源"
    },
    errorMessage: undefined
  });
  try {
    const updater = await options.ensureNativeUpdater();
    await updater.downloadUpdate(cancelToken);
    const ok = !options.isStale?.() && options.getState().status === "downloaded";
    options.onNativeDownloadEnd?.(ok);
    return options.getState();
  } catch (err) {
    options.onNativeDownloadEnd?.(false);
    if (options.isStale?.()) return options.getState();
    if (options.getState().status === "error") return options.getState();
    return options.emitState({ status: "error", errorMessage: formatUpdaterError(err) });
  }
}

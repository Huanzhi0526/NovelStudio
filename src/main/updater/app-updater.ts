import { randomUUID } from "node:crypto";
import {
  chmodSync,
  constants as fsConstants,
  copyFileSync,
  existsSync,
  lstatSync,
  renameSync,
  rmSync
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import {
  APP_RELEASES_URL,
  APP_REPO_NAME,
  APP_REPO_OWNER
} from "../../shared/brand";
import type {
  ReleaseMetaAsset,
  ReleaseMetaManifest,
  UpdateChannelMode,
  UpdateDownloadProgress,
  UpdateSourcePreferences,
  UpdateStateSnapshot,
  UpdateSupportMode
} from "../../shared/types";
import {
  buildAssetDownloadCandidates,
  buildMetadataCheckPlan,
  fetchWithSafeRedirects,
  isAllowedExternalDownloadUrl,
  isSafeArtifactFilename,
  isValidSha512Base64,
  MAX_UPDATE_INSTALLER_BYTES,
  normalizeUpdateChannelMode,
  resolveBestDownloadUrl,
  resolveManifestAsset,
  sanitizeCustomUpdateUrl,
  type DnsLookupImpl,
  type MetadataSourceCandidate,
  type ReleaseAssetPlatformKey
} from "./update-source-resolver";
import { downloadVerifiedAsset, verifyFileIntegrity } from "./verified-asset-downloader";

export const DEFAULT_STARTUP_CHECK_DELAY_MS = 2500;

export interface NativeUpdateInfoLike {
  version: string;
  releaseName?: string | null;
  releaseNotes?: string | Array<{ version?: string; note?: string | null }> | null;
  releaseDate?: string;
}

export interface NativeDownloadProgressLike {
  percent: number;
  transferred: number;
  total: number;
  bytesPerSecond: number;
}

export interface NativeAutoUpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  autoRunAppAfterInstall?: boolean;
  allowPrerelease?: boolean;
  disableWebInstaller?: boolean;
  logger?: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
    debug?: (...args: unknown[]) => void;
  } | null;
  on(event: "checking-for-update", listener: () => void): unknown;
  on(event: "update-available", listener: (info: NativeUpdateInfoLike) => void): unknown;
  on(event: "update-not-available", listener: (info: NativeUpdateInfoLike) => void): unknown;
  on(event: "download-progress", listener: (progress: NativeDownloadProgressLike) => void): unknown;
  on(event: "update-downloaded", listener: (info: NativeUpdateInfoLike) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  removeAllListeners?(event?: string): unknown;
  checkForUpdates(): Promise<unknown>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
}

export interface AppUpdaterServiceOptions {
  currentVersion: string;
  isPackaged: boolean;
  platform?: NodeJS.Platform;
  arch?: string;
  resourcesPath?: string;
  userDataDir?: string;
  env?: NodeJS.ProcessEnv;
  hasAppUpdateConfig?: boolean;
  getSourcePreferences?: () => UpdateSourcePreferences;
  launchVerifiedInstaller?: (filePath: string) => Promise<void>;
  onStateChange?: (state: UpdateStateSnapshot) => void;
  prepareForInstallQuit?: () => Promise<boolean | void>;
  onInstallQuitFailed?: () => void;
  openExternalUrl?: (url: string) => Promise<void>;
  fetchImpl?: typeof fetch;
  lookupImpl?: DnsLookupImpl;
  verifyDns?: boolean;
  nativeUpdater?: NativeAutoUpdaterLike | null;
}

interface SemverParts {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

interface ParsedMetadataOutcome {
  version: string;
  releaseName?: string;
  releaseNotes?: string;
  releaseDate?: string;
  releaseUrl: string;
  manifest?: ReleaseMetaManifest;
}

interface PendingVerifiedAsset {
  version: string;
  file: string;
  size: number;
  sha512: string;
}

const MAX_RELEASE_NOTES_CHARS = 12_000;
const PROGRESS_EMIT_INTERVAL_MS = 120;
const METADATA_TIMEOUT_MS = 6_000;

export function parseSemverParts(raw: string): SemverParts | null {
  const cleaned = raw.trim().replace(/^v/i, "");
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(cleaned);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split(".") : []
  };
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  if (!pa || !pb) {
    return a.trim().localeCompare(b.trim());
  }
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;

  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;

  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i++) {
    const segA = pa.prerelease[i];
    const segB = pb.prerelease[i];
    if (segA === undefined) return -1;
    if (segB === undefined) return 1;
    const numA = /^\d+$/.test(segA) ? Number(segA) : null;
    const numB = /^\d+$/.test(segB) ? Number(segB) : null;
    if (numA !== null && numB !== null) {
      if (numA !== numB) return numA - numB;
    } else if (numA !== null) {
      return -1;
    } else if (numB !== null) {
      return 1;
    } else {
      const cmp = segA.localeCompare(segB);
      if (cmp !== 0) return cmp;
    }
  }
  return 0;
}

export function detectUpdateSupportMode(options: {
  isPackaged: boolean;
  platform: NodeJS.Platform;
  hasAppUpdateConfig: boolean;
  env?: NodeJS.ProcessEnv;
}): { mode: UpdateSupportMode; reason?: string } {
  if (!options.isPackaged) {
    return {
      mode: "dev",
      reason: "当前为开发态运行，支持检查新版本并打开高速下载通道；打包安装版支持一键应用内更新。"
    };
  }
  if (options.platform === "win32") {
    if (options.hasAppUpdateConfig) {
      return { mode: "native" };
    }
    return {
      mode: "manual",
      reason: "当前安装包未包含自动更新配置，请通过官方下载通道或 GitHub Releases 下载新版安装。"
    };
  }
  if (options.platform === "linux") {
    const isAppImage = Boolean(options.env?.["APPIMAGE"]);
    if (isAppImage && options.hasAppUpdateConfig) {
      return { mode: "native" };
    }
    return {
      mode: "manual",
      reason: "Linux 下仅 AppImage 版本支持应用内直接替换升级；当前安装方式可通过官方下载通道获取新版。"
    };
  }
  if (options.platform === "darwin") {
    return {
      mode: "manual",
      reason: "开源版 macOS 安装包未携带商业代码签名，检测到新版本后将引导下载最新 DMG。"
    };
  }
  return {
    mode: "manual",
    reason: "当前平台暂不支持应用内自动替换，检测到新版本后可前往下载页获取新版。"
  };
}

export function sanitizeReleaseUrl(raw?: string | null): string {
  if (!raw || typeof raw !== "string") return APP_RELEASES_URL;
  try {
    const parsed = new URL(raw.trim());
    const expectedPrefix = `/${APP_REPO_OWNER}/${APP_REPO_NAME}`.toLowerCase();
    const pathnameLower = parsed.pathname.toLowerCase();
    if (
      parsed.protocol === "https:" &&
      parsed.hostname.toLowerCase() === "github.com" &&
      (pathnameLower === expectedPrefix || pathnameLower.startsWith(`${expectedPrefix}/`))
    ) {
      return parsed.toString();
    }
  } catch {
    // fallback below
  }
  return APP_RELEASES_URL;
}

function decodeBasicHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

function cleanReleaseNoteString(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const looksLikeHtml = /<(?:p|br|ul|ol|li|h[1-6]|div|a|strong|em|code)\b/i.test(trimmed);
  let text = trimmed;
  if (looksLikeHtml) {
    text = text
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(?:p|div|h[1-6]|ul|ol)>/gi, "\n\n")
      .replace(/<li\b[^>]*>/gi, "- ")
      .replace(/<\/li>/gi, "\n")
      .replace(/<[^>]+>/g, "");
    text = decodeBasicHtmlEntities(text);
  }
  return text.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function normalizeReleaseNotes(raw: unknown): string | undefined {
  if (!raw) return undefined;
  let combined = "";
  if (typeof raw === "string") {
    combined = cleanReleaseNoteString(raw);
  } else if (Array.isArray(raw)) {
    const chunks: string[] = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const rec = item as { version?: unknown; note?: unknown };
      const note = typeof rec.note === "string" ? cleanReleaseNoteString(rec.note) : "";
      if (!note) continue;
      const heading =
        typeof rec.version === "string" && rec.version.trim()
          ? `### v${rec.version.replace(/^v/i, "")}\n`
          : "";
      chunks.push(`${heading}${note}`);
    }
    combined = chunks.join("\n\n");
  }
  if (!combined) return undefined;
  if (combined.length > MAX_RELEASE_NOTES_CHARS) {
    return `${combined.slice(0, MAX_RELEASE_NOTES_CHARS)}…`;
  }
  return combined;
}

export function formatUpdaterError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  const lower = msg.toLowerCase();
  if (
    lower.includes("404") ||
    lower.includes("no published versions") ||
    lower.includes("cannot find latest") ||
    lower.includes("latest.yml") ||
    lower.includes("latest-linux.yml")
  ) {
    return "暂未找到对应的自动更新清单（新版可能仍在构建中，请稍后重试或点击前往 GitHub Releases 查看）。";
  }
  if (
    lower.includes("enotfound") ||
    lower.includes("econnrefused") ||
    lower.includes("etimedout") ||
    lower.includes("econnreset") ||
    lower.includes("err_internet_disconnected") ||
    lower.includes("err_connection") ||
    lower.includes("fetch failed") ||
    lower.includes("timeout") ||
    lower.includes("aborted")
  ) {
    return "无法连接 GitHub 或加速更新服务器，请检查网络或切换更新源后重试。";
  }
  const clean = msg.replace(/\s+/g, " ").trim();
  if (!clean) return "检查更新失败，请稍后重试。";
  return clean.length > 240 ? `${clean.slice(0, 240)}…` : clean;
}

function unquoteYamlValue(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function inferPlatformKeyFromFile(fileName: string): ReleaseAssetPlatformKey | null {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".exe")) return "win32-x64-nsis";
  if (lower.endsWith(".appimage")) return "linux-x64-appimage";
  if (lower.endsWith(".deb")) return "linux-x64-deb";
  if (lower.endsWith(".dmg")) {
    if (lower.includes("arm64") || lower.includes("aarch64")) return "darwin-arm64-dmg";
    return "darwin-x64-dmg";
  }
  return null;
}

export function parseLatestYamlToManifest(rawText: string): ReleaseMetaManifest | null {
  if (typeof rawText !== "string" || !rawText.trim()) return null;
  const lines = rawText.replace(/\r\n/g, "\n").split("\n");
  let version = "";
  let releaseDate = "";
  let legacyPath = "";
  let legacySha512 = "";
  const files: Array<{ url?: string; sha512?: string; size?: number }> = [];
  let inFiles = false;
  let currentFile: { url?: string; sha512?: string; size?: number } | null = null;

  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const topMatch = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
    if (topMatch) {
      inFiles = topMatch[1] === "files";
      currentFile = null;
      const val = unquoteYamlValue(topMatch[2]);
      if (topMatch[1] === "version") version = val.replace(/^v/i, "");
      else if (topMatch[1] === "releaseDate") releaseDate = val;
      else if (topMatch[1] === "path") legacyPath = val;
      else if (topMatch[1] === "sha512") legacySha512 = val;
      continue;
    }

    if (inFiles) {
      const itemStart = /^\s*-\s+([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
      if (itemStart) {
        currentFile = {};
        files.push(currentFile);
        const key = itemStart[1];
        const val = unquoteYamlValue(itemStart[2]);
        if (key === "url") currentFile.url = val;
        else if (key === "sha512") currentFile.sha512 = val;
        else if (key === "size") currentFile.size = Number(val);
        continue;
      }
      const itemProp = /^\s+([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
      if (itemProp && currentFile) {
        const key = itemProp[1];
        const val = unquoteYamlValue(itemProp[2]);
        if (key === "url") currentFile.url = val;
        else if (key === "sha512") currentFile.sha512 = val;
        else if (key === "size") currentFile.size = Number(val);
      }
    }
  }

  if (!version || !parseSemverParts(version)) return null;
  const assets: Record<string, ReleaseMetaAsset> = {};
  for (const f of files) {
    if (
      !f.url ||
      !isSafeArtifactFilename(f.url) ||
      !isValidSha512Base64(f.sha512) ||
      !Number.isSafeInteger(f.size) ||
      (f.size ?? 0) <= 0 ||
      (f.size ?? 0) > MAX_UPDATE_INSTALLER_BYTES
    ) {
      continue;
    }
    const key = inferPlatformKeyFromFile(f.url);
    if (key) {
      assets[key] = {
        file: f.url,
        size: Number(f.size),
        sha512: f.sha512!.trim()
      };
    }
  }
  if (
    Object.keys(assets).length === 0 &&
    legacyPath &&
    isSafeArtifactFilename(legacyPath) &&
    isValidSha512Base64(legacySha512)
  ) {
    const key = inferPlatformKeyFromFile(legacyPath);
    if (key) {
      // Without size from files[], verified-asset-downloader will not trust it.
      assets[key] = {
        file: legacyPath,
        size: 0,
        sha512: legacySha512.trim()
      };
    }
  }

  return {
    version,
    tag: `v${version}`,
    publishedAt: releaseDate || new Date().toISOString(),
    assets
  };
}

function parseReleaseMetaJson(raw: unknown): ReleaseMetaManifest | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const rawVersion = typeof rec.version === "string" ? rec.version.trim().replace(/^v/i, "") : "";
  if (!rawVersion || !parseSemverParts(rawVersion)) return null;
  const rawTag = typeof rec.tag === "string" && rec.tag.trim() ? rec.tag.trim() : `v${rawVersion}`;
  if (rawTag.replace(/^v/i, "") !== rawVersion) {
    return null;
  }
  const publishedAt =
    typeof rec.publishedAt === "string" && rec.publishedAt.trim()
      ? rec.publishedAt.trim()
      : new Date().toISOString();
  const releaseNotes = normalizeReleaseNotes(rec.releaseNotes);
  const assets: Record<string, ReleaseMetaAsset> = {};
  if (rec.assets && typeof rec.assets === "object" && !Array.isArray(rec.assets)) {
    for (const [k, val] of Object.entries(rec.assets as Record<string, unknown>)) {
      if (!val || typeof val !== "object" || Array.isArray(val)) continue;
      const a = val as Record<string, unknown>;
      if (
        typeof a.file === "string" &&
        isSafeArtifactFilename(a.file) &&
        typeof a.size === "number" &&
        Number.isSafeInteger(a.size) &&
        a.size > 0 &&
        a.size <= MAX_UPDATE_INSTALLER_BYTES &&
        typeof a.sha512 === "string" &&
        isValidSha512Base64(a.sha512)
      ) {
        assets[k] = {
          file: a.file.trim(),
          size: a.size,
          sha512: a.sha512.trim(),
          ...(typeof a.sha256 === "string" && a.sha256.trim() ? { sha256: a.sha256.trim() } : {})
        };
      }
    }
  }
  return {
    version: rawVersion,
    tag: rawTag,
    publishedAt,
    ...(releaseNotes ? { releaseNotes } : {}),
    assets
  };
}

async function loadElectronAutoUpdater(): Promise<NativeAutoUpdaterLike> {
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

export class AppUpdaterService {
  private state: UpdateStateSnapshot;
  private readonly isPackaged: boolean;
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly userDataDir: string;
  private readonly getSourcePreferences?: () => UpdateSourcePreferences;
  private overrideSourcePreferences: UpdateSourcePreferences | null = null;
  private readonly launchVerifiedInstaller?: (filePath: string) => Promise<void>;
  private readonly onStateChange?: (state: UpdateStateSnapshot) => void;
  private readonly prepareForInstallQuit?: () => Promise<boolean | void>;
  private readonly onInstallQuitFailed?: () => void;
  private readonly openExternalUrl?: (url: string) => Promise<void>;
  private readonly fetchImpl: typeof fetch;
  private readonly lookupImpl?: DnsLookupImpl;
  private readonly verifyDns: boolean;
  private readonly hasCustomFetch: boolean;
  private readonly hasInjectedNativeUpdater: boolean;
  private nativeUpdater: NativeAutoUpdaterLike | null | undefined;
  private nativeBound = false;
  private nativeUpdaterChecked = false;
  private checkingPromise: Promise<UpdateStateSnapshot> | null = null;
  private downloadingPromise: Promise<UpdateStateSnapshot> | null = null;
  private activeDownloadController: AbortController | null = null;
  private sourceEpoch = 0;
  private activeCheckSilent = false;
  private installing = false;
  private lastProgressEmitMs = 0;
  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingVerifiedAsset: PendingVerifiedAsset | null = null;
  private verifiedInstallerPath: string | null = null;

  constructor(options: AppUpdaterServiceOptions) {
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

    this.isPackaged = options.isPackaged;
    this.userDataDir = options.userDataDir ?? tmpdir();
    this.getSourcePreferences = options.getSourcePreferences;
    this.launchVerifiedInstaller = options.launchVerifiedInstaller;
    this.onStateChange = options.onStateChange;
    this.prepareForInstallQuit = options.prepareForInstallQuit;
    this.onInstallQuitFailed = options.onInstallQuitFailed;
    this.openExternalUrl = options.openExternalUrl;
    this.hasCustomFetch = Boolean(options.fetchImpl);
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.lookupImpl = options.lookupImpl;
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
    const base = this.getSourcePreferences?.() ?? {};
    if (!this.overrideSourcePreferences) return base;
    return {
      ...base,
      ...this.overrideSourcePreferences
    };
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

    const effective = this.resolveSourcePreferences();
    const channelMode: UpdateChannelMode = normalizeUpdateChannelMode(effective.updateChannelMode);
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
    if (!enabled || !this.isPackaged) return;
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
    if (this.activeDownloadController) {
      this.activeDownloadController.abort(new Error("应用退出，已取消更新下载"));
      this.activeDownloadController = null;
    }
  }

  private emitState(patch: Partial<UpdateStateSnapshot>): UpdateStateSnapshot {
    this.state = {
      ...this.state,
      ...patch
    };
    const snapshot = this.getState();
    this.onStateChange?.(snapshot);
    return snapshot;
  }

  private buildVersionReleaseUrl(version?: string): string {
    if (!version) return APP_RELEASES_URL;
    const tag = version.startsWith("v") ? version : `v${version}`;
    return sanitizeReleaseUrl(`${APP_RELEASES_URL}/tag/${encodeURIComponent(tag)}`);
  }

  private async ensureNativeUpdater(): Promise<NativeAutoUpdaterLike> {
    if (!this.nativeUpdater) {
      this.nativeUpdater = await loadElectronAutoUpdater();
    }
    const updater = this.nativeUpdater;
    if (!this.nativeBound) {
      this.nativeBound = true;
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

      updater.on("checking-for-update", () => {
        if (this.state.status === "downloading" || this.state.status === "downloaded") return;
        this.emitState({
          status: "checking",
          errorMessage: undefined
        });
      });

      updater.on("update-available", (info) => {
        const version = String(info?.version ?? "").trim().replace(/^v/i, "");
        this.pendingVerifiedAsset = null;
        this.verifiedInstallerPath = null;
        this.emitState({
          status: "available",
          availableVersion: version || undefined,
          releaseName: info?.releaseName
            ? String(info.releaseName)
            : version
              ? `v${version}`
              : undefined,
          releaseNotes: normalizeReleaseNotes(info?.releaseNotes),
          releaseDate: info?.releaseDate,
          releaseUrl: this.buildVersionReleaseUrl(version || undefined),
          trustLevel: "authoritative",
          activeSourceLabel: "GitHub 官方源",
          downloadProgress: undefined,
          checkedAt: new Date().toISOString(),
          errorMessage: undefined
        });
      });

      updater.on("update-not-available", () => {
        this.pendingVerifiedAsset = null;
        this.verifiedInstallerPath = null;
        this.emitState({
          status: "not-available",
          availableVersion: undefined,
          releaseName: undefined,
          releaseNotes: undefined,
          releaseDate: undefined,
          trustLevel: "authoritative",
          activeSourceLabel: "GitHub 官方源",
          downloadProgress: undefined,
          checkedAt: new Date().toISOString(),
          errorMessage: undefined
        });
      });

      updater.on("download-progress", (progress) => {
        const now = Date.now();
        const percent = Math.max(0, Math.min(100, Number(progress?.percent ?? 0)));
        if (percent > 0 && percent < 100 && now - this.lastProgressEmitMs < PROGRESS_EMIT_INTERVAL_MS) {
          return;
        }
        this.lastProgressEmitMs = now;
        const normalized: UpdateDownloadProgress = {
          percent,
          transferred: Math.max(0, Number(progress?.transferred ?? 0)),
          total: Math.max(0, Number(progress?.total ?? 0)),
          bytesPerSecond: Math.max(0, Number(progress?.bytesPerSecond ?? 0)),
          sourceLabel: "GitHub 官方源"
        };
        this.emitState({
          status: "downloading",
          activeSourceLabel: "GitHub 官方源",
          downloadProgress: normalized,
          errorMessage: undefined
        });
      });

      updater.on("update-downloaded", (info) => {
        const version = String(info?.version ?? this.state.availableVersion ?? "")
          .trim()
          .replace(/^v/i, "");
        const prevTotal = this.state.downloadProgress?.total ?? 0;
        this.emitState({
          status: "downloaded",
          availableVersion: version || this.state.availableVersion,
          releaseName: info?.releaseName ? String(info.releaseName) : this.state.releaseName,
          releaseNotes: normalizeReleaseNotes(info?.releaseNotes) ?? this.state.releaseNotes,
          releaseDate: info?.releaseDate ?? this.state.releaseDate,
          releaseUrl: this.buildVersionReleaseUrl(version || this.state.availableVersion),
          trustLevel: "authoritative",
          activeSourceLabel: this.state.activeSourceLabel ?? "GitHub 官方源",
          downloadProgress: {
            percent: 100,
            transferred: prevTotal,
            total: prevTotal,
            bytesPerSecond: 0,
            sourceLabel: this.state.activeSourceLabel ?? "GitHub 官方源"
          },
          errorMessage: undefined
        });
      });

      updater.on("error", (err) => {
        if (this.installing) {
          this.installing = false;
          this.onInstallQuitFailed?.();
        }
        if (this.activeCheckSilent && this.state.status === "checking") {
          this.emitState({
            status: "idle",
            errorMessage: undefined
          });
          return;
        }
        this.emitState({
          status: "error",
          errorMessage: formatUpdaterError(err)
        });
      });
    }
    return updater;
  }

  private async fetchMetadataCandidate(
    candidate: MetadataSourceCandidate
  ): Promise<{ outcome: ParsedMetadataOutcome | null; isNotFound: boolean }> {
    const headers: Record<string, string> = {
      "User-Agent": `Novel-Studio/${this.state.currentVersion}`
    };
    if (candidate.format === "github-api") {
      headers["Accept"] = "application/vnd.github+json";
    }
    const res = await fetchWithSafeRedirects(candidate.url, {
      fetchImpl: this.fetchImpl,
      headers,
      signal: AbortSignal.timeout(METADATA_TIMEOUT_MS),
      allowQueryOnRedirect: candidate.format !== "github-api",
      authoritativeOnly: candidate.trustLevel === "authoritative",
      verifyDns: this.verifyDns,
      lookupImpl: this.lookupImpl,
      fieldLabel: candidate.label
    });

    if (res.status === 404) {
      return { outcome: null, isNotFound: true };
    }
    if (!res.ok) {
      throw new Error(`${candidate.label} HTTP ${res.status}`);
    }

    if (candidate.format === "release-meta") {
      const json = await res.json();
      const manifest = parseReleaseMetaJson(json);
      if (!manifest) {
        throw new Error(`${candidate.label} release-meta.json 格式无效`);
      }
      return {
        isNotFound: false,
        outcome: {
          version: manifest.version,
          releaseName: manifest.tag || `v${manifest.version}`,
          releaseNotes: manifest.releaseNotes,
          releaseDate: manifest.publishedAt,
          releaseUrl: this.buildVersionReleaseUrl(manifest.version),
          manifest
        }
      };
    }

    if (candidate.format === "latest-yml") {
      const text = await res.text();
      const manifest = parseLatestYamlToManifest(text);
      if (!manifest) {
        throw new Error(`${candidate.label} YAML 清单格式无效`);
      }
      return {
        isNotFound: false,
        outcome: {
          version: manifest.version,
          releaseName: `v${manifest.version}`,
          releaseDate: manifest.publishedAt,
          releaseUrl: this.buildVersionReleaseUrl(manifest.version),
          manifest
        }
      };
    }

    const data = (await res.json()) as {
      tag_name?: string;
      name?: string;
      body?: string;
      published_at?: string;
      html_url?: string;
      prerelease?: boolean;
      draft?: boolean;
    };
    const latestVersion = String(data.tag_name ?? "").trim().replace(/^v/i, "");
    if (!latestVersion || data.draft || data.prerelease) {
      return { outcome: null, isNotFound: true };
    }
    if (!parseSemverParts(latestVersion)) {
      throw new Error(`${candidate.label} 返回的版本号格式无效`);
    }
    return {
      isNotFound: false,
      outcome: {
        version: latestVersion,
        releaseName: data.name?.trim() || `v${latestVersion}`,
        releaseNotes: normalizeReleaseNotes(data.body),
        releaseDate: data.published_at,
        releaseUrl: sanitizeReleaseUrl(data.html_url || this.buildVersionReleaseUrl(latestVersion))
      }
    };
  }

  private applyMetadataResult(
    outcome: ParsedMetadataOutcome,
    candidate: MetadataSourceCandidate,
    prefs: UpdateSourcePreferences,
    channelMode: UpdateChannelMode
  ): UpdateStateSnapshot {
    const cmp = compareSemver(outcome.version, this.state.currentVersion);
    if (cmp <= 0) {
      this.pendingVerifiedAsset = null;
      this.verifiedInstallerPath = null;
      return this.emitState({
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
      });
    }

    const resolvedAsset = outcome.manifest
      ? resolveManifestAsset(outcome.manifest, {
          platform: this.platform,
          arch: this.arch,
          env: this.env
        })
      : null;

    if (
      candidate.trustLevel === "authoritative" &&
      resolvedAsset &&
      resolvedAsset.asset.size > 0 &&
      isValidSha512Base64(resolvedAsset.asset.sha512)
    ) {
      this.pendingVerifiedAsset = {
        version: outcome.version,
        file: resolvedAsset.asset.file,
        size: resolvedAsset.asset.size,
        sha512: resolvedAsset.asset.sha512
      };
    } else {
      // Never accept asset hashes from unverified mirror metadata.
      this.pendingVerifiedAsset = null;
    }
    this.verifiedInstallerPath = null;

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

    return this.emitState({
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
    });
  }

  private async checkViaTieredSources(
    silent: boolean,
    prefs: UpdateSourcePreferences,
    checkEpoch: number
  ): Promise<UpdateStateSnapshot> {
    const channelMode = normalizeUpdateChannelMode(prefs.updateChannelMode);
    const hasValidOfficial = Boolean(
      sanitizeCustomUpdateUrl(prefs.customUpdateBaseUrl, { trailingSlash: false })
    );
    if (channelMode === "official-custom" && !hasValidOfficial) {
      if (silent) {
        return this.emitState({ status: "idle", channelMode, errorMessage: undefined });
      }
      return this.emitState({
        status: "error",
        channelMode,
        errorMessage: "已选择「自有官网主源」，请先在设置中填写有效的 HTTPS 官网更新源地址。",
        checkedAt: new Date().toISOString()
      });
    }

    const plan = buildMetadataCheckPlan(prefs, this.platform);
    let lastError: unknown = null;
    let sawNotFoundOnly = false;
    let fallbackAuthoritative: {
      outcome: ParsedMetadataOutcome;
      candidate: MetadataSourceCandidate;
    } | null = null;

    for (const candidate of plan.authoritative) {
      if (checkEpoch !== this.sourceEpoch) {
        return this.getState();
      }
      try {
        const { outcome, isNotFound } = await this.fetchMetadataCandidate(candidate);
        if (checkEpoch !== this.sourceEpoch) {
          return this.getState();
        }
        if (outcome) {
          const cmp = compareSemver(outcome.version, this.state.currentVersion);
          if (cmp <= 0) {
            return this.applyMetadataResult(outcome, candidate, prefs, channelMode);
          }
          const resolvedAsset = outcome.manifest
            ? resolveManifestAsset(outcome.manifest, {
                platform: this.platform,
                arch: this.arch,
                env: this.env
              })
            : null;
          if (resolvedAsset) {
            const enrichedOutcome: ParsedMetadataOutcome =
              !outcome.releaseNotes &&
              fallbackAuthoritative?.outcome.releaseNotes &&
              fallbackAuthoritative.outcome.version === outcome.version
                ? { ...outcome, releaseNotes: fallbackAuthoritative.outcome.releaseNotes }
                : outcome;
            return this.applyMetadataResult(enrichedOutcome, candidate, prefs, channelMode);
          }
          if (fallbackAuthoritative === null) {
            fallbackAuthoritative = { outcome, candidate };
          } else {
            const prev: { outcome: ParsedMetadataOutcome; candidate: MetadataSourceCandidate } =
              fallbackAuthoritative;
            if (
              !prev.outcome.releaseNotes &&
              outcome.releaseNotes &&
              prev.outcome.version === outcome.version
            ) {
              fallbackAuthoritative = {
                candidate: prev.candidate,
                outcome: { ...prev.outcome, releaseNotes: outcome.releaseNotes }
              };
            }
          }
          continue;
        }
        if (isNotFound) {
          sawNotFoundOnly = true;
        }
      } catch (err) {
        lastError = err;
      }
    }

    if (checkEpoch !== this.sourceEpoch) {
      return this.getState();
    }

    if (fallbackAuthoritative) {
      return this.applyMetadataResult(
        fallbackAuthoritative.outcome,
        fallbackAuthoritative.candidate,
        prefs,
        channelMode
      );
    }

    if (sawNotFoundOnly && !lastError) {
      this.pendingVerifiedAsset = null;
      this.verifiedInstallerPath = null;
      if (silent) {
        return this.emitState({ status: "idle", channelMode, errorMessage: undefined });
      }
      return this.emitState({
        status: "not-available",
        availableVersion: undefined,
        releaseNotes: undefined,
        trustLevel: "authoritative",
        channelMode,
        checkedAt: new Date().toISOString(),
        errorMessage: undefined
      });
    }

    if (plan.mirrors.length > 0) {
      for (const mirrorCandidate of plan.mirrors) {
        if (checkEpoch !== this.sourceEpoch) {
          return this.getState();
        }
        try {
          const { outcome } = await this.fetchMetadataCandidate(mirrorCandidate);
          if (checkEpoch !== this.sourceEpoch) {
            return this.getState();
          }
          if (outcome) {
            return this.applyMetadataResult(outcome, mirrorCandidate, prefs, channelMode);
          }
        } catch (err) {
          lastError = err;
        }
      }
    }

    if (checkEpoch !== this.sourceEpoch) {
      return this.getState();
    }

    if (silent) {
      return this.emitState({
        status: "idle",
        channelMode,
        errorMessage: undefined
      });
    }
    return this.emitState({
      status: "error",
      channelMode,
      errorMessage: formatUpdaterError(lastError),
      checkedAt: new Date().toISOString()
    });
  }

  async checkForUpdates(options?: { silent?: boolean }): Promise<UpdateStateSnapshot> {
    if (this.state.status === "downloading" || this.state.status === "downloaded") {
      return this.getState();
    }
    if (this.checkingPromise) {
      return this.checkingPromise;
    }

    const silent = Boolean(options?.silent);
    this.activeCheckSilent = silent;
    const checkEpoch = this.sourceEpoch;
    const prefs = this.resolveSourcePreferences();
    const channelMode = normalizeUpdateChannelMode(prefs.updateChannelMode);

    const run = async (): Promise<UpdateStateSnapshot> => {
      this.emitState({
        status: "checking",
        channelMode,
        errorMessage: undefined
      });

      // Preserve deterministic legacy mock behavior when tests inject nativeUpdater without fetchImpl.
      if (
        this.state.supportMode === "native" &&
        this.hasInjectedNativeUpdater &&
        !this.hasCustomFetch
      ) {
        try {
          const updater = await this.ensureNativeUpdater();
          await updater.checkForUpdates();
          this.nativeUpdaterChecked = true;
          if (this.state.status === "checking") {
            this.emitState({
              status: "not-available",
              trustLevel: "authoritative",
              checkedAt: new Date().toISOString()
            });
          }
          return this.getState();
        } catch (err) {
          this.nativeUpdaterChecked = false;
          if (silent) {
            return this.emitState({
              status: "idle",
              errorMessage: undefined
            });
          }
          return this.emitState({
            status: "error",
            errorMessage: formatUpdaterError(err),
            checkedAt: new Date().toISOString()
          });
        }
      }

      return this.checkViaTieredSources(silent, prefs, checkEpoch);
    };

    this.checkingPromise = run().finally(() => {
      this.checkingPromise = null;
      this.activeCheckSilent = false;
    });
    return this.checkingPromise;
  }

  async downloadUpdate(): Promise<UpdateStateSnapshot> {
    if (this.state.status === "downloaded") {
      return this.getState();
    }
    if (this.downloadingPromise) {
      return this.downloadingPromise;
    }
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
        const candidates = buildAssetDownloadCandidates({
          prefs,
          fileName: verifiedAsset.file,
          version: verifiedAsset.version
        });
        if (candidates.length === 0) {
          return this.emitState({
            status: "error",
            channelMode,
            errorMessage: "当前更新源策略下没有可用的下载节点，请检查官网源设置。"
          });
        }
        const controller = new AbortController();
        this.activeDownloadController = controller;
        this.emitState({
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
            destDir: join(this.userDataDir, "pending-updates"),
            fileName: verifiedAsset.file,
            expectedSize: verifiedAsset.size,
            expectedSha512: verifiedAsset.sha512,
            fetchImpl: this.fetchImpl,
            lookupImpl: this.lookupImpl,
            verifyDns: this.verifyDns,
            signal: controller.signal,
            onProgress: (progress) => {
              if (downloadEpoch !== this.sourceEpoch) return;
              const now = Date.now();
              if (
                progress.percent > 0 &&
                progress.percent < 100 &&
                now - this.lastProgressEmitMs < PROGRESS_EMIT_INTERVAL_MS
              ) {
                return;
              }
              this.lastProgressEmitMs = now;
              this.emitState({
                status: "downloading",
                activeSourceLabel: progress.sourceLabel ?? this.state.activeSourceLabel,
                downloadProgress: progress,
                errorMessage: undefined
              });
            }
          });
          if (downloadEpoch !== this.sourceEpoch) {
            try {
              rmSync(result.filePath, { force: true });
            } catch {
              // ignore cleanup
            }
            return this.getState();
          }
          this.verifiedInstallerPath = result.filePath;
          return this.emitState({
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
        } catch (err) {
          if (downloadEpoch !== this.sourceEpoch) {
            return this.getState();
          }
          this.verifiedInstallerPath = null;
          return this.emitState({
            status: "error",
            channelMode,
            errorMessage: formatUpdaterError(err)
          });
        } finally {
          if (this.activeDownloadController === controller) {
            this.activeDownloadController = null;
          }
        }
      }

      if (channelMode === "official-custom") {
        return this.emitState({
          status: "error",
          channelMode,
          errorMessage: "官网主源未提供包含有效 SHA-512 的安装包清单，已拒绝回退下载。"
        });
      }

      if (!this.nativeUpdaterChecked) {
        return this.emitState({
          status: "error",
          channelMode,
          errorMessage:
            "官方清单暂未包含当前平台的 SHA-512 校验信息，无法执行应用内静默更新，请点击「手动下载安装」前往官方发布页获取。"
        });
      }

      this.emitState({
        status: "downloading",
        channelMode,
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
        const updater = await this.ensureNativeUpdater();
        await updater.downloadUpdate();
        return this.getState();
      } catch (err) {
        return this.emitState({
          status: "error",
          errorMessage: formatUpdaterError(err)
        });
      }
    };

    this.downloadingPromise = run().finally(() => {
      this.downloadingPromise = null;
    });
    return this.downloadingPromise;
  }

  private async launchDefaultVerifiedInstaller(
    filePath: string,
    expectedSize: number,
    expectedSha512: string
  ): Promise<void> {
    if (this.platform === "win32") {
      const { spawn } = await import("node:child_process");
      const { app } = await import("electron");
      await new Promise<void>((resolveSpawn, rejectSpawn) => {
        const child = spawn(filePath, ["/S", "--updated", "--force-run"], {
          detached: true,
          stdio: "ignore",
          windowsHide: true
        });
        const onError = (err: Error) => {
          child.off("spawn", onSpawn);
          rejectSpawn(err);
        };
        const onSpawn = () => {
          child.off("error", onError);
          child.unref();
          resolveSpawn();
        };
        child.once("error", onError);
        child.once("spawn", onSpawn);
      });
      app.quit();
      return;
    }

    if (this.platform === "linux") {
      const appImageTarget = this.env["APPIMAGE"];
      if (!appImageTarget || !isAbsolute(appImageTarget)) {
        throw new Error("未检测到合法的 APPIMAGE 绝对路径，无法原子替换当前 AppImage。");
      }
      const origStat = lstatSync(appImageTarget);
      if (origStat.isSymbolicLink() || !origStat.isFile()) {
        throw new Error("APPIMAGE 目标不是普通文件（拒绝覆盖符号链接或目录）。");
      }
      const origMode = (origStat.mode & 0o777) | 0o100;
      const { app } = await import("electron");
      const stagedPath = join(
        dirname(appImageTarget),
        `.${basename(appImageTarget)}.${randomUUID()}.tmp`
      );
      try {
        copyFileSync(filePath, stagedPath, fsConstants.COPYFILE_EXCL);
        chmodSync(stagedPath, origMode);
        await verifyFileIntegrity(stagedPath, expectedSize, expectedSha512);
        const curStat = lstatSync(appImageTarget);
        if (
          curStat.isSymbolicLink() ||
          !curStat.isFile() ||
          curStat.dev !== origStat.dev ||
          curStat.ino !== origStat.ino
        ) {
          throw new Error("APPIMAGE 目标文件在安装期间发生变化，已中止替换。");
        }
        renameSync(stagedPath, appImageTarget);
      } catch (err) {
        try {
          rmSync(stagedPath, { force: true });
        } catch {
          // ignore cleanup failure
        }
        throw err;
      }
      app.relaunch({ execPath: appImageTarget });
      app.quit();
      return;
    }

    throw new Error(`当前平台 (${this.platform}) 不支持应用内静默安装。`);
  }

  async installUpdate(): Promise<{ started: boolean }> {
    if (this.installing) {
      return { started: true };
    }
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
      if (this.verifiedInstallerPath) {
        if (!this.pendingVerifiedAsset) {
          throw new Error("缺少权威清单校验信息，已中止安装。");
        }
        const { size, sha512 } = this.pendingVerifiedAsset;
        await verifyFileIntegrity(this.verifiedInstallerPath, size, sha512);
        const allowed = await this.prepareForInstallQuit?.();
        if (allowed === false) {
          this.installing = false;
          return { started: false };
        }
        if (this.launchVerifiedInstaller) {
          await this.launchVerifiedInstaller(this.verifiedInstallerPath);
        } else {
          await this.launchDefaultVerifiedInstaller(this.verifiedInstallerPath, size, sha512);
        }
        return { started: true };
      }

      const updater = await this.ensureNativeUpdater();
      const allowed = await this.prepareForInstallQuit?.();
      if (allowed === false) {
        this.installing = false;
        return { started: false };
      }
      // Silent NSIS overlay install & auto-relaunch when triggered in-app (first-time installer stays wizard-based).
      updater.quitAndInstall(true, true);
      if (!this.installing) {
        return { started: false };
      }
      return { started: true };
    } catch (err) {
      this.installing = false;
      this.onInstallQuitFailed?.();
      this.emitState({
        status: "error",
        errorMessage: formatUpdaterError(err)
      });
      throw err;
    }
  }

  async openReleasePage(): Promise<{ url: string }> {
    const safeUrl = sanitizeReleaseUrl(this.state.releaseUrl);
    await this.openExternalUrl?.(safeUrl);
    return { url: safeUrl };
  }

  async openDownloadUrl(): Promise<{ url: string }> {
    if (this.state.trustLevel === "mirror-unverified") {
      await this.openExternalUrl?.(APP_RELEASES_URL);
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
    await this.openExternalUrl?.(safeUrl);
    return { url: safeUrl };
  }
}

import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  APP_LATEST_RELEASE_API_URL,
  APP_RELEASES_URL,
  APP_REPO_NAME,
  APP_REPO_OWNER
} from "../../shared/brand";
import type {
  UpdateDownloadProgress,
  UpdateStateSnapshot,
  UpdateSupportMode
} from "../../shared/types";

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
  resourcesPath?: string;
  env?: NodeJS.ProcessEnv;
  hasAppUpdateConfig?: boolean;
  onStateChange?: (state: UpdateStateSnapshot) => void;
  prepareForInstallQuit?: () => Promise<boolean | void>;
  onInstallQuitFailed?: () => void;
  openExternalUrl?: (url: string) => Promise<void>;
  fetchImpl?: typeof fetch;
  nativeUpdater?: NativeAutoUpdaterLike | null;
}

interface SemverParts {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

const MAX_RELEASE_NOTES_CHARS = 12_000;
const PROGRESS_EMIT_INTERVAL_MS = 120;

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
      reason: "当前为开发态运行，支持检查 GitHub 新版本并跳转下载页；打包安装版支持一键应用内更新。"
    };
  }
  if (options.platform === "win32") {
    if (options.hasAppUpdateConfig) {
      return { mode: "native" };
    }
    return {
      mode: "manual",
      reason: "当前安装包未包含自动更新配置，请通过 GitHub Releases 下载新版安装。"
    };
  }
  if (options.platform === "linux") {
    const isAppImage = Boolean(options.env?.["APPIMAGE"]);
    if (isAppImage && options.hasAppUpdateConfig) {
      return { mode: "native" };
    }
    return {
      mode: "manual",
      reason: "Linux 下仅 AppImage 版本支持应用内直接替换升级；当前安装方式可通过 GitHub Releases 下载新版。"
    };
  }
  if (options.platform === "darwin") {
    return {
      mode: "manual",
      reason: "开源版 macOS 安装包未携带商业代码签名，检测到新版本后将引导至 GitHub Releases 下载最新 DMG。"
    };
  }
  return {
    mode: "manual",
    reason: "当前平台暂不支持应用内自动替换，检测到新版本后可前往 GitHub Releases 下载。"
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
      const heading = typeof rec.version === "string" && rec.version.trim() ? `### v${rec.version.replace(/^v/i, "")}\n` : "";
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
    return "无法连接 GitHub 更新服务器，请检查网络或代理设置后重试。";
  }
  const clean = msg.replace(/\s+/g, " ").trim();
  if (!clean) return "检查更新失败，请稍后重试。";
  return clean.length > 240 ? `${clean.slice(0, 240)}…` : clean;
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
  private readonly onStateChange?: (state: UpdateStateSnapshot) => void;
  private readonly prepareForInstallQuit?: () => Promise<boolean | void>;
  private readonly onInstallQuitFailed?: () => void;
  private readonly openExternalUrl?: (url: string) => Promise<void>;
  private readonly fetchImpl: typeof fetch;
  private nativeUpdater: NativeAutoUpdaterLike | null | undefined;
  private nativeBound = false;
  private checkingPromise: Promise<UpdateStateSnapshot> | null = null;
  private downloadingPromise: Promise<UpdateStateSnapshot> | null = null;
  private activeCheckSilent = false;
  private installing = false;
  private lastProgressEmitMs = 0;
  private startupTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: AppUpdaterServiceOptions) {
    const platform = options.platform ?? process.platform;
    const resourcesPath = options.resourcesPath ?? process.resourcesPath ?? "";
    const hasAppUpdateConfig =
      options.hasAppUpdateConfig !== undefined
        ? options.hasAppUpdateConfig
        : Boolean(resourcesPath && existsSync(join(resourcesPath, "app-update.yml")));

    const support = detectUpdateSupportMode({
      isPackaged: options.isPackaged,
      platform,
      hasAppUpdateConfig,
      env: options.env ?? process.env
    });

    this.isPackaged = options.isPackaged;
    this.onStateChange = options.onStateChange;
    this.prepareForInstallQuit = options.prepareForInstallQuit;
    this.onInstallQuitFailed = options.onInstallQuitFailed;
    this.openExternalUrl = options.openExternalUrl;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.nativeUpdater = options.nativeUpdater;

    this.state = {
      status: "idle",
      currentVersion: options.currentVersion.trim().replace(/^v/i, "") || "0.1.0",
      supportMode: support.mode,
      ...(support.reason ? { supportReason: support.reason } : {}),
      releaseUrl: APP_RELEASES_URL
    };
  }

  getState(): UpdateStateSnapshot {
    return {
      ...this.state,
      ...(this.state.downloadProgress ? { downloadProgress: { ...this.state.downloadProgress } } : {})
    };
  }

  scheduleStartupCheck(enabled: boolean, delayMs = 6000): void {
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
        this.emitState({
          status: "available",
          availableVersion: version || undefined,
          releaseName: info?.releaseName ? String(info.releaseName) : version ? `v${version}` : undefined,
          releaseNotes: normalizeReleaseNotes(info?.releaseNotes),
          releaseDate: info?.releaseDate,
          releaseUrl: this.buildVersionReleaseUrl(version || undefined),
          downloadProgress: undefined,
          checkedAt: new Date().toISOString(),
          errorMessage: undefined
        });
      });

      updater.on("update-not-available", () => {
        this.emitState({
          status: "not-available",
          availableVersion: undefined,
          releaseName: undefined,
          releaseNotes: undefined,
          releaseDate: undefined,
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
          bytesPerSecond: Math.max(0, Number(progress?.bytesPerSecond ?? 0))
        };
        this.emitState({
          status: "downloading",
          downloadProgress: normalized,
          errorMessage: undefined
        });
      });

      updater.on("update-downloaded", (info) => {
        const version = String(info?.version ?? this.state.availableVersion ?? "").trim().replace(/^v/i, "");
        const prevTotal = this.state.downloadProgress?.total ?? 0;
        this.emitState({
          status: "downloaded",
          availableVersion: version || this.state.availableVersion,
          releaseName: info?.releaseName ? String(info.releaseName) : this.state.releaseName,
          releaseNotes: normalizeReleaseNotes(info?.releaseNotes) ?? this.state.releaseNotes,
          releaseDate: info?.releaseDate ?? this.state.releaseDate,
          releaseUrl: this.buildVersionReleaseUrl(version || this.state.availableVersion),
          downloadProgress: {
            percent: 100,
            transferred: prevTotal,
            total: prevTotal,
            bytesPerSecond: 0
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

  async checkForUpdates(options?: { silent?: boolean }): Promise<UpdateStateSnapshot> {
    if (this.state.status === "downloading" || this.state.status === "downloaded") {
      return this.getState();
    }
    if (this.checkingPromise) {
      return this.checkingPromise;
    }

    const silent = Boolean(options?.silent);
    this.activeCheckSilent = silent;

    const run = async (): Promise<UpdateStateSnapshot> => {
      this.emitState({
        status: "checking",
        errorMessage: undefined
      });

      if (this.state.supportMode === "native") {
        try {
          const updater = await this.ensureNativeUpdater();
          await updater.checkForUpdates();
          // If native updater resolved silently without emitting (e.g. inactive updater), settle cleanly.
          if (this.state.status === "checking") {
            this.emitState({
              status: "not-available",
              checkedAt: new Date().toISOString()
            });
          }
          return this.getState();
        } catch (err) {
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

      return this.checkViaGitHubApi(silent);
    };

    this.checkingPromise = run().finally(() => {
      this.checkingPromise = null;
      this.activeCheckSilent = false;
    });
    return this.checkingPromise;
  }

  private async checkViaGitHubApi(silent: boolean): Promise<UpdateStateSnapshot> {
    try {
      const res = await this.fetchImpl(APP_LATEST_RELEASE_API_URL, {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": `Novel-Studio/${this.state.currentVersion}`
        },
        signal: AbortSignal.timeout(10_000)
      });

      if (res.status === 404) {
        if (silent) {
          return this.emitState({ status: "idle", errorMessage: undefined });
        }
        return this.emitState({
          status: "not-available",
          availableVersion: undefined,
          releaseNotes: undefined,
          checkedAt: new Date().toISOString(),
          errorMessage: undefined
        });
      }

      if (!res.ok) {
        throw new Error(`GitHub API HTTP ${res.status}`);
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
        return this.emitState({
          status: "not-available",
          availableVersion: undefined,
          checkedAt: new Date().toISOString(),
          errorMessage: undefined
        });
      }

      if (compareSemver(latestVersion, this.state.currentVersion) > 0) {
        return this.emitState({
          status: "available",
          availableVersion: latestVersion,
          releaseName: data.name?.trim() || `v${latestVersion}`,
          releaseNotes: normalizeReleaseNotes(data.body),
          releaseDate: data.published_at,
          releaseUrl: sanitizeReleaseUrl(data.html_url || this.buildVersionReleaseUrl(latestVersion)),
          checkedAt: new Date().toISOString(),
          errorMessage: undefined
        });
      }

      return this.emitState({
        status: "not-available",
        availableVersion: undefined,
        releaseName: undefined,
        releaseNotes: undefined,
        releaseDate: data.published_at,
        releaseUrl: APP_RELEASES_URL,
        checkedAt: new Date().toISOString(),
        errorMessage: undefined
      });
    } catch (err) {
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

  async downloadUpdate(): Promise<UpdateStateSnapshot> {
    if (this.state.status === "downloaded") {
      return this.getState();
    }
    if (this.downloadingPromise) {
      return this.downloadingPromise;
    }
    if (this.state.supportMode !== "native") {
      await this.openReleasePage();
      return this.getState();
    }
    if (this.state.status !== "available" && !(this.state.status === "error" && this.state.availableVersion)) {
      throw new Error("当前没有待下载的新版本，请先检查更新。");
    }

    const run = async (): Promise<UpdateStateSnapshot> => {
      this.lastProgressEmitMs = 0;
      this.emitState({
        status: "downloading",
        downloadProgress: {
          percent: 0,
          transferred: 0,
          total: 0,
          bytesPerSecond: 0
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

  async installUpdate(): Promise<{ started: boolean }> {
    if (this.installing) {
      return { started: true };
    }
    if (this.state.supportMode !== "native") {
      await this.openReleasePage();
      return { started: false };
    }
    if (this.state.status !== "downloaded") {
      throw new Error("更新包尚未下载完成，无法立即安装。");
    }

    this.installing = true;
    try {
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
}

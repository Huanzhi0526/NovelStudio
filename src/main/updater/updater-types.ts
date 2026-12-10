import type { ReleaseMetaBlockmap } from "../../shared/updater-types";
import type {
  ReleaseMetaManifest,
  UpdateSourcePreferences,
  UpdateStateSnapshot
} from "../../shared/types";
import type { DnsLookupImpl } from "./update-source-resolver";

export const DEFAULT_STARTUP_CHECK_DELAY_MS = 2500;
export const MAX_RELEASE_NOTES_CHARS = 12_000;
export const PROGRESS_EMIT_INTERVAL_MS = 120;
export const METADATA_TIMEOUT_MS = 6_000;
export const QUICK_SUPERSEDE_TIMEOUT_MS = 2_500;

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
  disableDifferentialDownload?: boolean;
  setFeedURL?: (options: { provider: "generic"; url: string; channel?: string }) => void;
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
  downloadUpdate(cancellationToken?: unknown): Promise<string[] | unknown>;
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

export interface SemverParts {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

export interface ParsedMetadataOutcome {
  version: string;
  releaseName?: string;
  releaseNotes?: string;
  releaseDate?: string;
  releaseUrl: string;
  manifest?: ReleaseMetaManifest;
}

export interface PendingVerifiedAsset {
  version: string;
  file: string;
  size: number;
  sha512: string;
  sourceKind?: "official-custom" | "github-direct";
  sourceBaseUrl?: string;
  blockmap?: ReleaseMetaBlockmap;
}

export type UpdateStatus =
  | "idle"
  | "checking"
  | "available"
  | "not-available"
  | "downloading"
  | "downloaded"
  | "error";

export type UpdateSupportMode = "native" | "manual" | "dev";

export type UpdateChannelMode = "auto" | "official-custom" | "github-direct";

export type UpdateTrustLevel = "authoritative" | "mirror-unverified";

export interface UpdateSourcePreferences {
  updateChannelMode?: UpdateChannelMode;
  customUpdateBaseUrl?: string;
  customMirrorPrefix?: string;
}

export interface ReleaseMetaAsset {
  file: string;
  size: number;
  sha512: string;
  sha256?: string;
}

export interface ReleaseMetaManifest {
  version: string;
  tag: string;
  publishedAt: string;
  releaseNotes?: string;
  assets: Record<string, ReleaseMetaAsset>;
}

export interface UpdateDownloadProgress {
  percent: number;
  transferred: number;
  total: number;
  bytesPerSecond: number;
  sourceLabel?: string;
}

export interface UpdateStateSnapshot {
  status: UpdateStatus;
  currentVersion: string;
  supportMode: UpdateSupportMode;
  supportReason?: string;
  availableVersion?: string;
  releaseName?: string;
  releaseNotes?: string;
  releaseDate?: string;
  releaseUrl: string;
  downloadUrl?: string;
  trustLevel?: UpdateTrustLevel;
  activeSourceLabel?: string;
  channelMode?: UpdateChannelMode;
  downloadProgress?: UpdateDownloadProgress;
  checkedAt?: string;
  errorMessage?: string;
}

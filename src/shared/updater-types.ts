export type UpdateStatus =
  | "idle"
  | "checking"
  | "available"
  | "not-available"
  | "downloading"
  | "downloaded"
  | "error";

export type UpdateSupportMode = "native" | "manual" | "dev";

export interface UpdateDownloadProgress {
  percent: number;
  transferred: number;
  total: number;
  bytesPerSecond: number;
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
  downloadProgress?: UpdateDownloadProgress;
  checkedAt?: string;
  errorMessage?: string;
}

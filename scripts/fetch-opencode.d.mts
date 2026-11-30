export const DEFAULT_OPENCODE_VERSION: string;

export const OPENCODE_ASSET_MAP: Record<string, string>;

export const OPENCODE_SHA256_MAP: Record<string, Record<string, string>>;

export function normalizeOpencodeVersion(version: string): string;

export function resolveExpectedSha256(
  version: string,
  targetKey: string,
  overrideSha256?: string
): string;

export function resolveOpencodeAsset(
  platform?: string,
  arch?: string
): { key: string; assetName: string; binaryName: string };

export function buildDownloadUrl(version: string, assetName: string): string;

export function runFetchOpencode(opts: {
  version: string;
  platform: string;
  arch: string;
  outDir: string;
  sha256?: string;
  dryRun?: boolean;
}): Promise<{
  version: string;
  target: string;
  assetName: string;
  expectedSha256: string;
  url: string;
  destPath: string;
  dryRun?: boolean;
  archiveSha256?: string;
  binSha256?: string;
}>;

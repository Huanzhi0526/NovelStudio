import {
  APP_DEFAULT_DOMESTIC_MIRROR_PREFIXES,
  APP_DEFAULT_OFFICIAL_UPDATE_BASE_URL,
  APP_LATEST_RELEASE_API_URL,
  APP_LATEST_RELEASE_DOWNLOAD_BASE_URL,
  APP_RELEASES_URL,
  APP_REPO_NAME,
  APP_REPO_OWNER
} from "../../shared/brand";
import type {
  ReleaseMetaAsset,
  ReleaseMetaManifest,
  UpdateChannelMode,
  UpdateSourcePreferences,
  UpdateTrustLevel
} from "../../shared/types";
import {
  assertPublicHostnameResolvesSafely,
  assertValidHttpsUpdateUrl,
  fetchWithSafeRedirects,
  isAllowedPublicIp,
  isAuthoritativeRedirectHost,
  isDisallowedUpdateHostname,
  isSafeArtifactFilename,
  isValidSha512Base64,
  MAX_SAFE_REDIRECT_HOPS,
  MAX_UPDATE_INSTALLER_BYTES,
  parseSafeBlockmapMeta,
  sanitizeCustomUpdateUrl,
  validateHttpsUpdateUrl,
  validateRuntimeTransferUrl,
  type DnsLookupImpl,
  type UrlValidationResult
} from "./update-url-security";

export {
  assertPublicHostnameResolvesSafely,
  assertValidHttpsUpdateUrl,
  fetchWithSafeRedirects,
  isAllowedPublicIp,
  isAuthoritativeRedirectHost,
  isDisallowedUpdateHostname,
  isSafeArtifactFilename,
  isValidSha512Base64,
  MAX_SAFE_REDIRECT_HOPS,
  MAX_UPDATE_INSTALLER_BYTES,
  parseSafeBlockmapMeta,
  sanitizeCustomUpdateUrl,
  validateHttpsUpdateUrl,
  validateRuntimeTransferUrl,
  type DnsLookupImpl,
  type UrlValidationResult
};

export type ReleaseAssetPlatformKey =
  | "win32-x64-nsis"
  | "linux-x64-appimage"
  | "linux-x64-deb"
  | "darwin-arm64-dmg"
  | "darwin-x64-dmg";

export type UpdateSourceKind = "official-custom" | "mirror" | "github-direct";

export interface ResolvedSourceCandidate {
  url: string;
  label: string;
  kind: UpdateSourceKind;
  trustLevel: UpdateTrustLevel;
}

export interface MetadataSourceCandidate extends ResolvedSourceCandidate {
  format: "release-meta" | "latest-yml" | "github-api";
}

export function normalizeUpdateChannelMode(raw: unknown): UpdateChannelMode {
  if (raw === "official-custom" || raw === "github-direct" || raw === "auto") {
    return raw;
  }
  return "auto";
}

export function resolvePlatformAssetKey(options: {
  platform: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
}): ReleaseAssetPlatformKey | null {
  const arch = options.arch ?? (options.platform === "win32" ? "x64" : process.arch);
  if (options.platform === "win32") {
    return arch === "x64" ? "win32-x64-nsis" : null;
  }
  if (options.platform === "linux") {
    if (arch !== "x64") return null;
    return options.env?.["APPIMAGE"] ? "linux-x64-appimage" : "linux-x64-deb";
  }
  if (options.platform === "darwin") {
    if (arch === "arm64") return "darwin-arm64-dmg";
    if (arch === "x64") return "darwin-x64-dmg";
    return null;
  }
  return null;
}

export function resolvePlatformLatestYamlName(platform: NodeJS.Platform): string | null {
  if (platform === "linux") return "latest-linux.yml";
  if (platform === "win32" || platform === "darwin") return "latest.yml";
  return null;
}

export function resolveManifestAsset(
  manifest: ReleaseMetaManifest,
  options: { platform: NodeJS.Platform; arch?: string; env?: NodeJS.ProcessEnv }
): { key: ReleaseAssetPlatformKey; asset: ReleaseMetaAsset } | null {
  const primaryKey = resolvePlatformAssetKey(options);
  if (!primaryKey || !manifest.assets || typeof manifest.assets !== "object") {
    return null;
  }
  const candidateKeys: ReleaseAssetPlatformKey[] = [primaryKey];
  if (primaryKey === "linux-x64-deb") {
    candidateKeys.push("linux-x64-appimage");
  }
  for (const key of candidateKeys) {
    const asset = manifest.assets[key];
    if (
      asset &&
      isSafeArtifactFilename(asset.file) &&
      Number.isSafeInteger(asset.size) &&
      asset.size > 0 &&
      asset.size <= MAX_UPDATE_INSTALLER_BYTES &&
      isValidSha512Base64(asset.sha512)
    ) {
      const blockmap = parseSafeBlockmapMeta(asset.blockmap);
      return {
        key,
        asset: {
          file: asset.file.trim(),
          size: asset.size,
          sha512: asset.sha512.trim(),
          ...(typeof asset.sha256 === "string" && asset.sha256.trim()
            ? { sha256: asset.sha256.trim() }
            : {}),
          ...(blockmap ? { blockmap } : {})
        }
      };
    }
  }
  return null;
}

export function resolveBuiltInOfficialBaseUrl(): string | undefined {
  return sanitizeCustomUpdateUrl(APP_DEFAULT_OFFICIAL_UPDATE_BASE_URL, { trailingSlash: false });
}

function resolveUserCustomBaseUrl(prefs: UpdateSourcePreferences): string | undefined {
  return sanitizeCustomUpdateUrl(prefs.customUpdateBaseUrl, { trailingSlash: false });
}

function resolveEffectiveOfficialBaseUrl(prefs: UpdateSourcePreferences): string | undefined {
  return resolveUserCustomBaseUrl(prefs) ?? resolveBuiltInOfficialBaseUrl();
}

function resolveMirrorPrefixes(prefs: UpdateSourcePreferences): Array<{ prefix: string; label: string }> {
  const seen = new Set<string>();
  const result: Array<{ prefix: string; label: string }> = [];

  const addPrefix = (raw: string | undefined, isCustom: boolean) => {
    const clean = sanitizeCustomUpdateUrl(raw, { trailingSlash: true });
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    const host = new URL(clean).hostname;
    result.push({
      prefix: clean,
      label: isCustom ? `自定义加速镜像 (${host})` : `国内加速镜像 (${host})`
    });
  };

  addPrefix(prefs.customMirrorPrefix, true);
  for (const builtIn of APP_DEFAULT_DOMESTIC_MIRROR_PREFIXES) {
    addPrefix(builtIn, false);
  }
  return result;
}

function buildGithubAssetDownloadUrl(fileName: string, version?: string): string {
  const safeFile = encodeURIComponent(fileName.trim());
  const cleanVer = version?.trim().replace(/^v/i, "");
  if (cleanVer) {
    return `${APP_RELEASES_URL}/download/v${encodeURIComponent(cleanVer)}/${safeFile}`;
  }
  return `${APP_LATEST_RELEASE_DOWNLOAD_BASE_URL}/${safeFile}`;
}

export function buildMetadataCheckPlan(
  prefs: UpdateSourcePreferences,
  platform: NodeJS.Platform
): {
  channelMode: UpdateChannelMode;
  authoritative: MetadataSourceCandidate[];
  mirrors: MetadataSourceCandidate[];
} {
  const channelMode = normalizeUpdateChannelMode(prefs.updateChannelMode);
  const builtInOfficialBase = resolveBuiltInOfficialBaseUrl();
  const userCustomBase = resolveUserCustomBaseUrl(prefs);
  const ymlName = resolvePlatformLatestYamlName(platform);
  const authoritative: MetadataSourceCandidate[] = [];
  const mirrors: MetadataSourceCandidate[] = [];

  if (channelMode !== "github-direct" && builtInOfficialBase) {
    authoritative.push({
      url: `${builtInOfficialBase}/release-meta.json`,
      label: "官网主源",
      kind: "official-custom",
      trustLevel: "authoritative",
      format: "release-meta"
    });
    if (ymlName) {
      authoritative.push({
        url: `${builtInOfficialBase}/${ymlName}`,
        label: "官网主源",
        kind: "official-custom",
        trustLevel: "authoritative",
        format: "latest-yml"
      });
    }
  }

  authoritative.push({
    url: `${APP_LATEST_RELEASE_DOWNLOAD_BASE_URL}/release-meta.json`,
    label: "GitHub 官方源",
    kind: "github-direct",
    trustLevel: "authoritative",
    format: "release-meta"
  });
  if (ymlName) {
    authoritative.push({
      url: `${APP_LATEST_RELEASE_DOWNLOAD_BASE_URL}/${ymlName}`,
      label: "GitHub 官方源",
      kind: "github-direct",
      trustLevel: "authoritative",
      format: "latest-yml"
    });
  }
  authoritative.push({
    url: APP_LATEST_RELEASE_API_URL,
    label: "GitHub Releases API",
    kind: "github-direct",
    trustLevel: "authoritative",
    format: "github-api"
  });

  if (
    channelMode !== "github-direct" &&
    userCustomBase &&
    userCustomBase !== builtInOfficialBase
  ) {
    mirrors.push({
      url: `${userCustomBase}/release-meta.json`,
      label: "自定义官网源（未核验）",
      kind: "official-custom",
      trustLevel: "mirror-unverified",
      format: "release-meta"
    });
  }

  if (channelMode === "auto") {
    const githubMetaUrl = `${APP_LATEST_RELEASE_DOWNLOAD_BASE_URL}/release-meta.json`;
    for (const mirror of resolveMirrorPrefixes(prefs)) {
      mirrors.push({
        url: `${mirror.prefix}${githubMetaUrl}`,
        label: mirror.label,
        kind: "mirror",
        trustLevel: "mirror-unverified",
        format: "release-meta"
      });
    }
  }

  return { channelMode, authoritative, mirrors };
}

export function buildAssetDownloadCandidates(options: {
  prefs: UpdateSourcePreferences;
  fileName: string;
  version?: string;
  authoritativeSourceKind?: "official-custom" | "github-direct";
}): ResolvedSourceCandidate[] {
  if (!isSafeArtifactFilename(options.fileName)) {
    throw new Error(`非法安装包文件名: ${options.fileName}`);
  }
  const channelMode = normalizeUpdateChannelMode(options.prefs.updateChannelMode);
  const userCustomBase = resolveUserCustomBaseUrl(options.prefs);
  const officialBase = resolveEffectiveOfficialBaseUrl(options.prefs);
  const githubAssetUrl = buildGithubAssetDownloadUrl(options.fileName, options.version);
  const candidates: ResolvedSourceCandidate[] = [];
  const preferGithubFirst =
    options.authoritativeSourceKind === "github-direct" && !userCustomBase;

  if (channelMode !== "github-direct" && officialBase && !preferGithubFirst) {
    candidates.push({
      url: `${officialBase}/${encodeURIComponent(options.fileName.trim())}`,
      label: "官网主源",
      kind: "official-custom",
      trustLevel: "authoritative"
    });
  }

  if (channelMode === "auto") {
    for (const mirror of resolveMirrorPrefixes(options.prefs)) {
      candidates.push({
        url: `${mirror.prefix}${githubAssetUrl}`,
        label: mirror.label,
        kind: "mirror",
        trustLevel: "authoritative"
      });
    }
  }

  if (channelMode !== "official-custom" || options.authoritativeSourceKind === "github-direct") {
    candidates.push({
      url: githubAssetUrl,
      label: "GitHub 官方源",
      kind: "github-direct",
      trustLevel: "authoritative"
    });
  }

  if (channelMode !== "github-direct" && officialBase && preferGithubFirst) {
    candidates.push({
      url: `${officialBase}/${encodeURIComponent(options.fileName.trim())}`,
      label: "官网主源",
      kind: "official-custom",
      trustLevel: "authoritative"
    });
  }

  return candidates;
}

export function isAllowedExternalDownloadUrl(
  rawUrl: string,
  prefs: UpdateSourcePreferences
): boolean {
  const valid = validateHttpsUpdateUrl(rawUrl);
  if (!valid.ok || !valid.normalized) return false;
  try {
    const parsed = new URL(valid.normalized);
    if (parsed.protocol !== "https:") return false;

    const repoPrefix = `/${APP_REPO_OWNER}/${APP_REPO_NAME}`.toLowerCase();
    const pathLower = parsed.pathname.toLowerCase();
    if (
      parsed.hostname.toLowerCase() === "github.com" &&
      (pathLower === repoPrefix || pathLower.startsWith(`${repoPrefix}/`))
    ) {
      return true;
    }

    const officialBase = resolveEffectiveOfficialBaseUrl(prefs);
    if (officialBase && valid.normalized.startsWith(`${officialBase}/`)) {
      return true;
    }

    const channelMode = normalizeUpdateChannelMode(prefs.updateChannelMode);
    if (channelMode === "auto") {
      for (const mirror of resolveMirrorPrefixes(prefs)) {
        if (valid.normalized.startsWith(`${mirror.prefix}${APP_RELEASES_URL}/`)) {
          return true;
        }
      }
    }
    return false;
  } catch {
    return false;
  }
}

export function resolveBestDownloadUrl(options: {
  prefs: UpdateSourcePreferences;
  version?: string;
  fileName?: string;
  releaseUrl?: string;
  trustLevel?: UpdateTrustLevel;
}): string {
  if (options.trustLevel === "mirror-unverified") {
    return APP_RELEASES_URL;
  }
  if (options.fileName && isSafeArtifactFilename(options.fileName)) {
    const candidates = buildAssetDownloadCandidates({
      prefs: options.prefs,
      fileName: options.fileName,
      version: options.version
    });
    for (const candidate of candidates) {
      if (isAllowedExternalDownloadUrl(candidate.url, options.prefs)) {
        return candidate.url;
      }
    }
  }
  const channelMode = normalizeUpdateChannelMode(options.prefs.updateChannelMode);
  const officialBase = resolveEffectiveOfficialBaseUrl(options.prefs);
  if (channelMode === "official-custom" && officialBase) {
    return `${officialBase}/`;
  }
  if (options.releaseUrl && isAllowedExternalDownloadUrl(options.releaseUrl, options.prefs)) {
    return options.releaseUrl;
  }
  if (options.version) {
    const cleanVer = options.version.trim().replace(/^v/i, "");
    return `${APP_RELEASES_URL}/tag/v${encodeURIComponent(cleanVer)}`;
  }
  return APP_RELEASES_URL;
}

export function formatChannelModeLabel(mode: UpdateChannelMode): string {
  switch (mode) {
    case "official-custom":
      return "自有官网主源";
    case "github-direct":
      return "仅 GitHub 官方源";
    case "auto":
    default:
      return "智能加速（官网 → 国内镜像 → GitHub）";
  }
}

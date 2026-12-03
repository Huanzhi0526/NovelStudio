import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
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

export const MAX_UPDATE_INSTALLER_BYTES = 512 * 1024 * 1024;
export const MAX_SAFE_REDIRECT_HOPS = 6;

const AUTHORITATIVE_GITHUB_HOSTS = new Set<string>([
  "github.com",
  "api.github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "github-releases.githubusercontent.com"
]);

export type DnsLookupImpl = (
  hostname: string
) => Promise<ReadonlyArray<{ address: string; family: number }>>;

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

export type UrlValidationResult =
  | { ok: true; normalized: string }
  | { ok: false; error: string };

const SAFE_ARTIFACT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function normalizeUpdateChannelMode(raw: unknown): UpdateChannelMode {
  if (raw === "official-custom" || raw === "github-direct" || raw === "auto") {
    return raw;
  }
  return "auto";
}

function isDisallowedIpv4(ip: string): boolean {
  const parts = ip.split(".").map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // Link-local / metadata 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // Private 172.16.0.0/12
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF / TEST-NET-1
  if (a === 192 && b === 168) return true; // Private 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // Multicast & reserved 224.0.0.0/4+
  return false;
}

function parseMappedIpv4FromIpv6(bareHost: string): string | null {
  const lower = bareHost.toLowerCase();
  const dottedMatch = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(lower);
  if (dottedMatch) return dottedMatch[1];

  const hexMatch = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (hexMatch) {
    const hi = parseInt(hexMatch[1], 16);
    const lo = parseInt(hexMatch[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }

  // Handle expanded 0:0:0:0:0:ffff:... form
  const expandedMatch = /^(?:0{1,4}:){5}ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (expandedMatch) {
    const hi = parseInt(expandedMatch[1], 16);
    const lo = parseInt(expandedMatch[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return null;
}

function isDisallowedIpv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === "::" || lower === "::1" || lower === "0:0:0:0:0:0:0:1" || lower === "0:0:0:0:0:0:0:0") {
    return true;
  }
  const mappedV4 = parseMappedIpv4FromIpv6(lower);
  if (mappedV4) {
    return isDisallowedIpv4(mappedV4);
  }
  const firstHextet = lower.split(":")[0] ?? "";
  const firstVal = parseInt(firstHextet || "0", 16);
  if (Number.isFinite(firstVal)) {
    // fc00::/7 (ULA private)
    if ((firstVal & 0xfe00) === 0xfc00) return true;
    // fe80::/10 (link-local)
    if ((firstVal & 0xffc0) === 0xfe80) return true;
    // fec0::/10 (deprecated site-local)
    if ((firstVal & 0xffc0) === 0xfec0) return true;
    // ff00::/8 (multicast)
    if ((firstVal & 0xff00) === 0xff00) return true;
  }
  if (lower.startsWith("100::") || lower.startsWith("2001:db8:")) {
    return true;
  }
  return false;
}

export function isDisallowedUpdateHostname(rawHostname: string): boolean {
  const bare = rawHostname.trim().replace(/^\[|\]$/g, "").toLowerCase();
  if (!bare) return true;
  if (
    bare === "localhost" ||
    bare.endsWith(".localhost") ||
    bare.endsWith(".local") ||
    bare.endsWith(".internal") ||
    bare.endsWith(".localdomain") ||
    bare.endsWith(".home.arpa")
  ) {
    return true;
  }
  const ipVersion = isIP(bare);
  if (ipVersion === 4) {
    return isDisallowedIpv4(bare);
  }
  if (ipVersion === 6) {
    return isDisallowedIpv6(bare);
  }
  // Reject bare single-label hostnames without dot (intranet hostnames like http://intranet-server/)
  if (!bare.includes(".")) {
    return true;
  }
  return false;
}

/**
 * Validates that a user-provided update base URL or mirror prefix is a safe public HTTPS URL
 * with no credentials, query/hash smuggling, path traversal, or private/loopback SSRF targets.
 */
export function validateHttpsUpdateUrl(
  raw: string,
  options?: { trailingSlash?: boolean; fieldLabel?: string }
): UrlValidationResult {
  const label = options?.fieldLabel ?? "更新源地址";
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, normalized: "" };
  }
  if (/[\x00-\x1f\x7f\\]/.test(trimmed)) {
    return { ok: false, error: `${label}包含非法字符或反斜杠` };
  }
  const rawAfterScheme = trimmed.replace(/^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#]*/, "");
  const rawDecoded = (() => {
    try {
      return decodeURIComponent(rawAfterScheme);
    } catch {
      return null;
    }
  })();
  if (
    rawDecoded === null ||
    /(?:^|\/)\.\.?(?:\/|$)/.test(rawAfterScheme) ||
    /(?:^|\/)\.\.?(?:\/|$)/.test(rawDecoded)
  ) {
    return { ok: false, error: `${label}路径不允许包含相对跳转段或非法编码` };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: `${label}不是合法的 URL 格式` };
  }

  if (parsed.protocol !== "https:") {
    return { ok: false, error: `${label}必须使用安全的 https:// 协议` };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: `${label}不允许包含用户名或密码` };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, error: `${label}不允许包含查询参数或锚点` };
  }
  if (isDisallowedUpdateHostname(parsed.hostname)) {
    return { ok: false, error: `${label}禁止指向本地回环或内网地址` };
  }

  const decodedPath = (() => {
    try {
      return decodeURIComponent(parsed.pathname);
    } catch {
      return null;
    }
  })();
  if (decodedPath === null || decodedPath.includes("\\")) {
    return { ok: false, error: `${label}路径包含非法编码或字符` };
  }
  const segments = decodedPath.split("/").filter(Boolean);
  if (segments.some((seg) => seg === "." || seg === "..")) {
    return { ok: false, error: `${label}路径不允许包含相对跳转段` };
  }

  const cleanOriginPath = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
  const normalized = options?.trailingSlash ? `${cleanOriginPath}/` : cleanOriginPath;
  return { ok: true, normalized };
}

export function sanitizeCustomUpdateUrl(
  raw: unknown,
  options?: { trailingSlash?: boolean }
): string | undefined {
  if (typeof raw !== "string") return undefined;
  const res = validateHttpsUpdateUrl(raw, options);
  if (!res.ok || !res.normalized) return undefined;
  return res.normalized;
}

export function assertValidHttpsUpdateUrl(
  raw: string,
  fieldLabel: string,
  trailingSlash = false
): string {
  const res = validateHttpsUpdateUrl(raw, { fieldLabel, trailingSlash });
  if (!res.ok) {
    throw new Error(res.error);
  }
  return res.normalized;
}

export function isValidSha512Base64(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed || !/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) return false;
  return Buffer.from(trimmed, "base64").length === 64;
}

export function isAllowedPublicIp(address: string): boolean {
  const bare = address.trim().replace(/^\[|\]$/g, "");
  const version = isIP(bare);
  if (version === 4) return !isDisallowedIpv4(bare);
  if (version === 6) return !isDisallowedIpv6(bare);
  return false;
}

export async function assertPublicHostnameResolvesSafely(
  hostname: string,
  lookupImpl?: DnsLookupImpl
): Promise<void> {
  const bare = hostname.trim().replace(/^\[|\]$/g, "").toLowerCase();
  if (isDisallowedUpdateHostname(bare)) {
    throw new Error(`禁止连接受限或内网更新主机 (${bare})`);
  }
  if (isIP(bare) !== 0) {
    if (!isAllowedPublicIp(bare)) {
      throw new Error(`禁止连接私网或回环地址 (${bare})`);
    }
    return;
  }
  const resolver: DnsLookupImpl =
    lookupImpl ?? ((host) => dnsLookup(host, { all: true, verbatim: true }));
  const records = await resolver(bare);
  if (!records || records.length === 0) {
    throw new Error(`无法解析更新服务器主机名 (${bare})`);
  }
  for (const rec of records) {
    if (!isAllowedPublicIp(rec.address)) {
      throw new Error(`更新服务器主机 (${bare}) 解析到了私网或保留地址，已拦截`);
    }
  }
}

export function validateRuntimeTransferUrl(
  raw: string,
  options?: { allowQuery?: boolean; fieldLabel?: string }
): UrlValidationResult {
  const label = options?.fieldLabel ?? "下载链接";
  const trimmed = raw.trim();
  if (!trimmed || /[\x00-\x1f\x7f\\]/.test(trimmed)) {
    return { ok: false, error: `${label}包含非法字符或为空` };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: `${label}不是合法 URL` };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, error: `${label}必须使用 HTTPS 协议` };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: `${label}不允许包含账号或密码凭据` };
  }
  if (parsed.hash) {
    return { ok: false, error: `${label}不允许包含锚点参数` };
  }
  if (!options?.allowQuery && parsed.search) {
    return { ok: false, error: `${label}不允许包含查询参数` };
  }
  if (isDisallowedUpdateHostname(parsed.hostname)) {
    return { ok: false, error: `${label}禁止指向本机、回环或局域网地址` };
  }
  return { ok: true, normalized: parsed.toString() };
}

export function isAuthoritativeRedirectHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  if (AUTHORITATIVE_GITHUB_HOSTS.has(lower)) return true;
  const builtInOfficial = sanitizeCustomUpdateUrl(APP_DEFAULT_OFFICIAL_UPDATE_BASE_URL, {
    trailingSlash: false
  });
  if (builtInOfficial) {
    try {
      if (new URL(builtInOfficial).hostname.toLowerCase() === lower) {
        return true;
      }
    } catch {
      // ignore invalid built-in URL
    }
  }
  return false;
}

export async function fetchWithSafeRedirects(
  initialUrl: string,
  options: {
    fetchImpl: typeof fetch;
    headers?: Record<string, string>;
    signal?: AbortSignal;
    allowQueryOnRedirect?: boolean;
    authoritativeOnly?: boolean;
    verifyDns?: boolean;
    lookupImpl?: DnsLookupImpl;
    maxHops?: number;
    fieldLabel?: string;
  }
): Promise<Response> {
  const maxHops = options.maxHops ?? MAX_SAFE_REDIRECT_HOPS;
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= maxHops; hop++) {
    const validated = validateRuntimeTransferUrl(currentUrl, {
      allowQuery: hop > 0 && Boolean(options.allowQueryOnRedirect),
      fieldLabel: options.fieldLabel ?? "更新请求地址"
    });
    if (!validated.ok) {
      throw new Error(validated.error);
    }
    const parsed = new URL(validated.normalized);
    if (options.authoritativeOnly && !isAuthoritativeRedirectHost(parsed.hostname)) {
      throw new Error(`权威更新请求被重定向至非官方主机 (${parsed.hostname})，已拒绝`);
    }
    if (options.verifyDns || options.lookupImpl) {
      await assertPublicHostnameResolvesSafely(parsed.hostname, options.lookupImpl);
    }

    const res = await options.fetchImpl(validated.normalized, {
      method: "GET",
      headers: options.headers,
      redirect: "manual",
      signal: options.signal
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers?.get?.("location");
      try {
        await res.body?.cancel?.();
      } catch {
        // ignore cancel error
      }
      if (!location) {
        throw new Error(`${options.fieldLabel ?? "更新请求"}返回重定向 HTTP ${res.status} 但缺少 Location`);
      }
      if (hop === maxHops) {
        throw new Error(`${options.fieldLabel ?? "更新请求"}重定向次数过多（>${maxHops}）`);
      }
      currentUrl = new URL(location, validated.normalized).toString();
      continue;
    }

    return res;
  }

  throw new Error(`${options.fieldLabel ?? "更新请求"}重定向超限`);
}

export function isSafeArtifactFilename(fileName: string): boolean {
  if (typeof fileName !== "string") return false;
  const trimmed = fileName.trim();
  if (!trimmed || trimmed.includes("..")) return false;
  return SAFE_ARTIFACT_NAME_RE.test(trimmed);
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
      return {
        key,
        asset: {
          file: asset.file.trim(),
          size: asset.size,
          sha512: asset.sha512.trim(),
          ...(typeof asset.sha256 === "string" && asset.sha256.trim()
            ? { sha256: asset.sha256.trim() }
            : {})
        }
      };
    }
  }
  return null;
}

function resolveBuiltInOfficialBaseUrl(): string | undefined {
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

  // Only compiled-in official base URL or GitHub official endpoints may act as silent-install trust roots.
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

  // Always check GitHub authoritative endpoints (in official-custom mode, still needed to anchor SHA-512
  // unless a compiled-in official domain is present).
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

  // User-configured custom update base URL is strictly treated as transport/mirror for metadata
  // (never an independent silent-install trust root), while still prioritized for fast verified binary downloads.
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
}): ResolvedSourceCandidate[] {
  if (!isSafeArtifactFilename(options.fileName)) {
    throw new Error(`非法安装包文件名: ${options.fileName}`);
  }
  const channelMode = normalizeUpdateChannelMode(options.prefs.updateChannelMode);
  const officialBase = resolveEffectiveOfficialBaseUrl(options.prefs);
  const githubAssetUrl = buildGithubAssetDownloadUrl(options.fileName, options.version);
  const candidates: ResolvedSourceCandidate[] = [];

  if (channelMode !== "github-direct" && officialBase) {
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

  if (channelMode !== "official-custom") {
    candidates.push({
      url: githubAssetUrl,
      label: "GitHub 官方源",
      kind: "github-direct",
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
  // Never let an unverified mirror dictate an external binary download URL or tag link.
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

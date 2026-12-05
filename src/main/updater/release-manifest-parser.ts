import {
  APP_RELEASES_URL,
  APP_REPO_NAME,
  APP_REPO_OWNER
} from "../../shared/brand";
import type {
  ReleaseMetaAsset,
  ReleaseMetaManifest,
  UpdateSupportMode
} from "../../shared/types";
import {
  isSafeArtifactFilename,
  isValidSha512Base64,
  MAX_UPDATE_INSTALLER_BYTES,
  parseSafeBlockmapMeta,
  type ReleaseAssetPlatformKey
} from "./update-source-resolver";
import { MAX_RELEASE_NOTES_CHARS, type SemverParts } from "./updater-types";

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

export function buildVersionReleaseUrl(version?: string): string {
  if (!version) return APP_RELEASES_URL;
  const tag = version.startsWith("v") ? version : `v${version}`;
  return sanitizeReleaseUrl(`${APP_RELEASES_URL}/tag/${encodeURIComponent(tag)}`);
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

export function parseReleaseMetaJson(raw: unknown): ReleaseMetaManifest | null {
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
        const blockmap = parseSafeBlockmapMeta(a.blockmap);
        assets[k] = {
          file: a.file.trim(),
          size: a.size,
          sha512: a.sha512.trim(),
          ...(typeof a.sha256 === "string" && a.sha256.trim() ? { sha256: a.sha256.trim() } : {}),
          ...(blockmap ? { blockmap } : {})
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

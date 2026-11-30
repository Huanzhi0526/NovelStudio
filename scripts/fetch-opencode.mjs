import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import JSZip from "jszip";

export const DEFAULT_OPENCODE_VERSION = "v1.19.6";

export const OPENCODE_ASSET_MAP = {
  "linux-x64": "opencode-linux-x64.tar.gz",
  "linux-arm64": "opencode-linux-arm64.tar.gz",
  "darwin-arm64": "opencode-darwin-arm64.zip",
  "darwin-x64": "opencode-darwin-x64.zip",
  "win32-x64": "opencode-windows-x64.zip",
  "win32-arm64": "opencode-windows-arm64.zip"
};

export function resolveOpencodeAsset(platform = process.platform, arch = process.arch) {
  const key = `${platform}-${arch}`;
  const assetName = OPENCODE_ASSET_MAP[key];
  if (!assetName) {
    throw new Error(
      `Unsupported platform/arch for opencode: ${key}. Supported: ${Object.keys(OPENCODE_ASSET_MAP).join(", ")}`
    );
  }
  const binaryName = platform === "win32" ? "opencode.exe" : "opencode";
  return { key, assetName, binaryName };
}

export function buildDownloadUrl(version, assetName) {
  const cleanVersion = version.startsWith("v") ? version : `v${version}`;
  return `https://github.com/anomalyco/opencode/releases/download/${cleanVersion}/${assetName}`;
}

export function parseCliArgs(argv = process.argv.slice(2), env = process.env) {
  const opts = {
    version: env.OPENCODE_VERSION?.trim() || DEFAULT_OPENCODE_VERSION,
    platform: process.platform,
    arch: process.arch,
    outDir: "resources/bin",
    dryRun: false
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--version" && argv[i + 1]) {
      opts.version = argv[++i].trim();
    } else if (arg.startsWith("--version=")) {
      opts.version = arg.slice("--version=".length).trim();
    } else if (arg === "--platform" && argv[i + 1]) {
      opts.platform = argv[++i].trim();
    } else if (arg.startsWith("--platform=")) {
      opts.platform = arg.slice("--platform=".length).trim();
    } else if (arg === "--arch" && argv[i + 1]) {
      opts.arch = argv[++i].trim();
    } else if (arg.startsWith("--arch=")) {
      opts.arch = arg.slice("--arch=".length).trim();
    } else if (arg === "--out" && argv[i + 1]) {
      opts.outDir = argv[++i].trim();
    } else if (arg.startsWith("--out=")) {
      opts.outDir = arg.slice("--out=".length).trim();
    }
  }

  return opts;
}

function readTarString(buf, offset, length) {
  let end = offset;
  const max = offset + length;
  while (end < max && buf[end] !== 0) end++;
  return buf.subarray(offset, end).toString("utf8");
}

function extractBinaryFromTarGz(archiveBuf, binaryName) {
  const tarBuf = gunzipSync(archiveBuf);
  let offset = 0;
  let paxPath = null;

  while (offset + 512 <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + 512);
    let empty = true;
    for (let i = 0; i < 512; i++) {
      if (header[i] !== 0) {
        empty = false;
        break;
      }
    }
    if (empty) break;

    const rawName = readTarString(header, 0, 100);
    const prefix = readTarString(header, 345, 155);
    const sizeOctal = readTarString(header, 124, 12).trim();
    const size = sizeOctal ? parseInt(sizeOctal, 8) : 0;
    const typeFlag = String.fromCharCode(header[156] || 48);

    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    const paddedBlocks = Math.ceil(size / 512) * 512;
    offset = dataStart + paddedBlocks;

    if (typeFlag === "x") {
      const paxData = tarBuf.subarray(dataStart, dataEnd).toString("utf8");
      const m = /\d+\s+path=([^\n]+)\n/.exec(paxData);
      if (m) paxPath = m[1];
      continue;
    }

    const fullPath = paxPath || (prefix ? `${prefix}/${rawName}` : rawName);
    paxPath = null;

    if ((typeFlag === "0" || typeFlag === "\0") && size > 0) {
      const normalized = fullPath.replace(/\\/g, "/");
      const base = normalized.split("/").pop();
      if (base === binaryName) {
        return tarBuf.subarray(dataStart, dataEnd);
      }
    }
  }

  throw new Error(`Could not locate '${binaryName}' inside tar.gz archive`);
}

async function extractBinaryFromZip(archiveBuf, binaryName) {
  const zip = await JSZip.loadAsync(archiveBuf);
  for (const [entryPath, file] of Object.entries(zip.files)) {
    if (file.dir) continue;
    const base = entryPath.replace(/\\/g, "/").split("/").pop();
    if (base === binaryName) {
      return await file.async("nodebuffer");
    }
  }
  throw new Error(`Could not locate '${binaryName}' inside zip archive`);
}

export function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

export async function runFetchOpencode(opts) {
  const { key, assetName, binaryName } = resolveOpencodeAsset(opts.platform, opts.arch);
  const url = buildDownloadUrl(opts.version, assetName);
  const outDir = resolve(opts.outDir);
  const destPath = join(outDir, binaryName);

  const summary = {
    version: opts.version,
    target: key,
    assetName,
    url,
    destPath,
    dryRun: opts.dryRun
  };

  if (opts.dryRun) {
    console.log("[fetch:opencode] Dry-run plan:");
    console.log(`  version : ${summary.version}`);
    console.log(`  target  : ${summary.target}`);
    console.log(`  asset   : ${summary.assetName}`);
    console.log(`  url     : ${summary.url}`);
    console.log(`  dest    : ${summary.destPath}`);
    return summary;
  }

  console.log(`[fetch:opencode] Downloading ${url} ...`);
  const response = await fetch(url, {
    redirect: "follow",
    signal: AbortSignal.timeout(120_000)
  });
  if (!response.ok) {
    throw new Error(`Failed to download ${url}: HTTP ${response.status} ${response.statusText}`);
  }
  const archiveBuf = Buffer.from(await response.arrayBuffer());
  const archiveSha256 = sha256Hex(archiveBuf);
  console.log(`[fetch:opencode] Archive SHA256 (${assetName}): ${archiveSha256}`);

  const binaryBuf = assetName.endsWith(".zip")
    ? await extractBinaryFromZip(archiveBuf, binaryName)
    : extractBinaryFromTarGz(archiveBuf, binaryName);

  mkdirSync(dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.tmp`;
  try {
    writeFileSync(tmpPath, binaryBuf);
    if (opts.platform !== "win32") {
      chmodSync(tmpPath, 0o755);
    }
    renameSync(tmpPath, destPath);
  } finally {
    rmSync(tmpPath, { force: true });
  }

  const binSha256 = sha256Hex(binaryBuf);
  console.log(`[fetch:opencode] Extracted to ${destPath}`);
  console.log(`[fetch:opencode] Binary SHA256 (${binaryName}): ${binSha256}`);

  return { ...summary, archiveSha256, binSha256 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const opts = parseCliArgs();
  runFetchOpencode(opts).catch((err) => {
    console.error(`[fetch:opencode] Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}

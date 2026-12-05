import { createHash } from "node:crypto";
import {
  closeSync,
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inflateRawSync } from "node:zlib";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(SCRIPT_DIR, "..");
const SAFE_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const REQUIRED_STRICT_ASSET_KEYS = [
  "win32-x64-nsis",
  "linux-x64-appimage",
  "linux-x64-deb",
  "darwin-arm64-dmg",
  "darwin-x64-dmg"
];

function unquoteYaml(raw) {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseSimpleLatestYaml(rawText) {
  const lines = rawText.replace(/\r\n/g, "\n").split("\n");
  let version = "";
  const files = [];
  let inFiles = false;
  let current = null;
  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const topMatch = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
    if (topMatch) {
      inFiles = topMatch[1] === "files";
      current = null;
      if (topMatch[1] === "version") {
        version = unquoteYaml(topMatch[2]).replace(/^v/i, "");
      }
      continue;
    }
    if (inFiles) {
      const start = /^\s*-\s+([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
      if (start) {
        current = {};
        files.push(current);
        const k = start[1];
        const v = unquoteYaml(start[2]);
        if (k === "url") current.url = v;
        else if (k === "sha512") current.sha512 = v;
        else if (k === "size") current.size = Number(v);
        continue;
      }
      const prop = /^\s+([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
      if (prop && current) {
        const k = prop[1];
        const v = unquoteYaml(prop[2]);
        if (k === "url") current.url = v;
        else if (k === "sha512") current.sha512 = v;
        else if (k === "size") current.size = Number(v);
      }
    }
  }
  return { version, files };
}

function validateStrictArtifacts({ artifactsDir, version, assets }) {
  const missingKeys = REQUIRED_STRICT_ASSET_KEYS.filter((k) => !assets[k]);
  if (missingKeys.length > 0) {
    throw new Error(
      `Strict release-meta check failed: missing required platform artifacts: ${missingKeys.join(", ")}`
    );
  }

  for (const [key, asset] of Object.entries(assets)) {
    if (!asset.file.includes(version)) {
      throw new Error(
        `Strict release-meta check failed: asset "${key}" filename "${asset.file}" does not contain version "${version}"`
      );
    }
  }

  const ymlChecks = [
    { ymlName: "latest.yml", assetKey: "win32-x64-nsis" },
    { ymlName: "latest-linux.yml", assetKey: "linux-x64-appimage" }
  ];

  for (const { ymlName, assetKey } of ymlChecks) {
    const ymlPath = join(artifactsDir, ymlName);
    if (!existsSync(ymlPath)) {
      throw new Error(`Strict release-meta check failed: missing required update manifest ${ymlName}`);
    }
    const parsed = parseSimpleLatestYaml(readFileSync(ymlPath, "utf8"));
    if (parsed.version !== version) {
      throw new Error(
        `Strict release-meta check failed: ${ymlName} version "${parsed.version}" !== "${version}"`
      );
    }
    const expectedAsset = assets[assetKey];
    const matched = parsed.files.find((f) => f.url === expectedAsset.file);
    if (!matched) {
      throw new Error(
        `Strict release-meta check failed: ${ymlName} does not reference "${expectedAsset.file}"`
      );
    }
    if (matched.size !== expectedAsset.size) {
      throw new Error(
        `Strict release-meta check failed: ${ymlName} size (${matched.size}) !== actual (${expectedAsset.size}) for ${expectedAsset.file}`
      );
    }
    if (matched.sha512 !== expectedAsset.sha512) {
      throw new Error(
        `Strict release-meta check failed: ${ymlName} sha512 mismatch for ${expectedAsset.file}`
      );
    }
  }

  const winAsset = assets["win32-x64-nsis"];
  if (!winAsset?.blockmap || !existsSync(join(artifactsDir, winAsset.blockmap.file))) {
    throw new Error(
      `Strict release-meta check failed: missing required .blockmap for win32-x64-nsis (${winAsset?.file ?? "unknown"})`
    );
  }
}

export function classifyArtifactFilename(fileName) {
  if (!fileName || !SAFE_FILENAME_RE.test(fileName)) return null;
  const lower = fileName.toLowerCase();
  if (
    lower.endsWith(".blockmap") ||
    lower.endsWith(".yml") ||
    lower.endsWith(".yaml") ||
    lower.endsWith(".json") ||
    lower.endsWith(".sig") ||
    lower.endsWith(".sha256") ||
    lower.endsWith(".txt")
  ) {
    return null;
  }
  if (lower.endsWith(".exe")) {
    if (lower.includes("uninstaller")) return null;
    return "win32-x64-nsis";
  }
  if (lower.endsWith(".appimage")) {
    return "linux-x64-appimage";
  }
  if (lower.endsWith(".deb")) {
    return "linux-x64-deb";
  }
  if (lower.endsWith(".dmg")) {
    if (lower.includes("arm64") || lower.includes("aarch64")) {
      return "darwin-arm64-dmg";
    }
    if (lower.includes("x64") || lower.includes("x86_64") || lower.includes("intel")) {
      return "darwin-x64-dmg";
    }
  }
  return null;
}

async function computeFileDigests(filePath) {
  const stat = statSync(filePath);
  if (!stat.isFile() || stat.size <= 0) {
    throw new Error(`Artifact file is empty or invalid: ${filePath}`);
  }
  const hash512 = createHash("sha512");
  const hash256 = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) {
    hash512.update(chunk);
    hash256.update(chunk);
  }
  return {
    size: stat.size,
    sha512: hash512.digest("base64"),
    sha256: hash256.digest("hex")
  };
}

function readPackageVersion(packageJsonPath) {
  const pkg = JSON.parse(readFileSync(packageJsonPath, "utf8"));
  const version = typeof pkg.version === "string" ? pkg.version.trim().replace(/^v/i, "") : "";
  if (!version) {
    throw new Error(`Missing version in ${packageJsonPath}`);
  }
  return version;
}

function resolveReleaseNotes({ notesPath, version, projectRoot }) {
  if (notesPath) {
    const absNotes = resolve(notesPath);
    if (!existsSync(absNotes)) {
      throw new Error(`Release notes file not found: ${absNotes}`);
    }
    return readFileSync(absNotes, "utf8").replace(/\r\n/g, "\n").trim();
  }
  const defaultNotesPath = join(projectRoot, "docs", "releases", `v${version}.md`);
  if (existsSync(defaultNotesPath)) {
    return readFileSync(defaultNotesPath, "utf8").replace(/\r\n/g, "\n").trim();
  }
  return "";
}

function extractEmbeddedAppImageBlockmapMeta(fullPath, fileName) {
  let fd = null;
  try {
    const fileSize = statSync(fullPath).size;
    if (fileSize <= 8) return undefined;
    fd = openSync(fullPath, "r");
    const lenBuf = Buffer.allocUnsafe(4);
    if (readSync(fd, lenBuf, 0, 4, fileSize - 4) !== 4) return undefined;
    const bmSize = lenBuf.readUInt32BE(0);
    if (bmSize <= 0 || bmSize > 16 * 1024 * 1024 || bmSize + 4 >= fileSize) return undefined;
    const rawBm = Buffer.allocUnsafe(bmSize);
    if (readSync(fd, rawBm, 0, bmSize, fileSize - 4 - bmSize) !== bmSize) return undefined;
    const parsed = JSON.parse(inflateRawSync(rawBm, { maxOutputLength: 32 * 1024 * 1024 }).toString("utf8"));
    if (!parsed || parsed.version !== "2" || !Array.isArray(parsed.files) || parsed.files.length === 0) {
      return undefined;
    }
    return {
      file: fileName,
      size: bmSize,
      sha256: createHash("sha256").update(rawBm).digest("hex"),
      embedded: true
    };
  } catch {
    return undefined;
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}

export async function generateReleaseMeta(options = {}) {
  const projectRoot = options.projectRoot ? resolve(options.projectRoot) : PROJECT_ROOT;
  const packageJsonPath = join(projectRoot, "package.json");
  const version = (options.version ?? readPackageVersion(packageJsonPath)).trim().replace(/^v/i, "");
  const dryRun = Boolean(options.dryRun);
  const explicitDir = Boolean(options.dir);
  const artifactsDir = resolve(options.dir ?? join(projectRoot, "release"));
  const releaseNotes = resolveReleaseNotes({
    notesPath: options.notesPath,
    version,
    projectRoot
  });

  const assets = {};
  if (existsSync(artifactsDir)) {
    const entries = readdirSync(artifactsDir, { withFileTypes: true })
      .filter((e) => e.isFile())
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      const key = classifyArtifactFilename(entry.name);
      if (!key) continue;
      if (assets[key]) {
        throw new Error(`Duplicate release artifact for platform key "${key}": ${assets[key].file} & ${entry.name}`);
      }
      const fullPath = join(artifactsDir, entry.name);
      const digests = await computeFileDigests(fullPath);
      const blockmapFilename = `${basename(entry.name)}.blockmap`;
      const blockmapPath = join(artifactsDir, blockmapFilename);
      let blockmap;
      if (existsSync(blockmapPath) && statSync(blockmapPath).isFile()) {
        const bmDigests = await computeFileDigests(blockmapPath);
        blockmap = {
          file: blockmapFilename,
          size: bmDigests.size,
          sha256: bmDigests.sha256
        };
      } else if (key === "linux-x64-appimage") {
        blockmap = extractEmbeddedAppImageBlockmapMeta(fullPath, basename(entry.name));
      }
      assets[key] = {
        file: basename(entry.name),
        size: digests.size,
        sha512: digests.sha512,
        sha256: digests.sha256,
        ...(blockmap ? { blockmap } : {})
      };
    }
  } else if (!dryRun || explicitDir) {
    throw new Error(`Artifacts directory not found: ${artifactsDir}`);
  }

  const strict = Boolean(options.strict);

  if (!dryRun && Object.keys(assets).length === 0) {
    throw new Error(`No release artifacts found in: ${artifactsDir}`);
  }

  if (strict) {
    validateStrictArtifacts({ artifactsDir, version, assets });
  }

  const manifest = {
    version,
    tag: `v${version}`,
    publishedAt: options.publishedAt ?? new Date().toISOString(),
    ...(releaseNotes ? { releaseNotes } : {}),
    assets
  };

  if (!dryRun && options.outPath) {
    const outAbs = resolve(options.outPath);
    mkdirSync(dirname(outAbs), { recursive: true });
    writeFileSync(outAbs, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  }

  return manifest;
}

function parseCliArgs(argv) {
  const args = {
    dir: undefined,
    outPath: undefined,
    notesPath: undefined,
    version: undefined,
    dryRun: false,
    strict: false
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      args.dryRun = true;
    } else if (arg === "--strict") {
      args.strict = true;
    } else if (arg === "--dir") {
      args.dir = argv[++i];
    } else if (arg === "--out") {
      args.outPath = argv[++i];
    } else if (arg === "--notes") {
      args.notesPath = argv[++i];
    } else if (arg === "--version") {
      args.version = argv[++i];
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return args;
}

const isMainModule =
  process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMainModule) {
  try {
    const parsed = parseCliArgs(process.argv.slice(2));
    const defaultOut = parsed.dir
      ? join(resolve(parsed.dir), "release-meta.json")
      : join(PROJECT_ROOT, "release", "release-meta.json");
    const manifest = await generateReleaseMeta({
      dir: parsed.dir,
      outPath: parsed.dryRun ? undefined : parsed.outPath ?? defaultOut,
      notesPath: parsed.notesPath,
      version: parsed.version,
      dryRun: parsed.dryRun,
      strict: parsed.strict
    });
    if (parsed.dryRun) {
      console.log(JSON.stringify(manifest, null, 2));
    } else {
      const targetOut = resolve(parsed.outPath ?? defaultOut);
      console.log(
        `Generated ${targetOut} for ${manifest.tag} (${Object.keys(manifest.assets).length} assets)`
      );
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}

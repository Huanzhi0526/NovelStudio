import { createHash } from "node:crypto";
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(SCRIPT_DIR, "..");
const SAFE_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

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
      assets[key] = {
        file: basename(entry.name),
        size: digests.size,
        sha512: digests.sha512,
        sha256: digests.sha256
      };
    }
  } else if (!dryRun || explicitDir) {
    throw new Error(`Artifacts directory not found: ${artifactsDir}`);
  }

  if (!dryRun && Object.keys(assets).length === 0) {
    throw new Error(`No release artifacts found in: ${artifactsDir}`);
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
    dryRun: false
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      args.dryRun = true;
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
      dryRun: parsed.dryRun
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

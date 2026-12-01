import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, extname, join } from "node:path";

// Read YAML with the same parser as electron-updater, using its locked dependency.
const require = createRequire(import.meta.url);
const { load } = createRequire(require.resolve("electron-updater"))("js-yaml");

const [manifestPath] = process.argv.slice(2);
assert(manifestPath, "Pass the path to the generated update manifest");
const isLinux = basename(manifestPath) === "latest-linux.yml";
const installerExtension = isLinux ? ".AppImage" : ".exe";
const outputDir = dirname(manifestPath);
const { version } = require("../package.json");
const manifest = load(readFileSync(manifestPath, "utf8"));
assert.equal(manifest.version, version, "Update manifest version differs from the app version");
assert(Array.isArray(manifest.files), "Update manifest is missing its files list");
const installer = manifest.files.find(({ url }) => extname(url) === installerExtension);
assert(installer, `Missing ${installerExtension} in the update manifest`);
const legacyFile = manifest.files.find(({ url }) => url === manifest.path);
assert(legacyFile, "Legacy update path must point to a listed artifact");
assert.equal(manifest.sha512, legacyFile.sha512, "Legacy artifact checksum differs");

if (isLinux) {
  assert(manifest.files.some(({ url }) => extname(url) === ".deb"), "Missing .deb in the update manifest");
}

for (const { url, size, sha512 } of manifest.files) {
  assert.match(url, /^\w[\w.-]*$/, "Update artifact URL must be a plain filename");
  const path = join(outputDir, url);
  assert(size > 0, `Invalid artifact size for ${url}`);
  assert.equal(statSync(path).size, size, `Size mismatch for ${url}`);
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  assert.equal(hash.digest("base64"), sha512, `SHA-512 mismatch for ${url}`);
  console.log(`Verified ${url} (${size} bytes)`);
}

if (!isLinux) {
  assert(statSync(join(outputDir, `${installer.url}.blockmap`)).size > 0, "Empty NSIS blockmap");
}

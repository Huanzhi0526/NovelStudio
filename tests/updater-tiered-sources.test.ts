import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { APP_LATEST_RELEASE_DOWNLOAD_BASE_URL, APP_RELEASES_URL } from "../src/shared/brand";
import {
  AppUpdaterService,
  DEFAULT_STARTUP_CHECK_DELAY_MS,
  parseLatestYamlToManifest
} from "../src/main/updater/app-updater";
import {
  buildAssetDownloadCandidates,
  buildMetadataCheckPlan,
  isAllowedExternalDownloadUrl,
  resolveBestDownloadUrl,
  resolvePlatformAssetKey,
  validateHttpsUpdateUrl
} from "../src/main/updater/update-source-resolver";
import { downloadVerifiedAsset } from "../src/main/updater/verified-asset-downloader";
import { AppSettingsStore } from "../src/main/workspace/app-settings-store";
import { generateReleaseMeta } from "../scripts/generate-release-meta.mjs";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function sha512Base64(buf: Buffer): string {
  return createHash("sha512").update(buf).digest("base64");
}

function makeStreamResponse(
  chunks: Buffer[],
  options?: { status?: number; totalLength?: number; url?: string; delayMs?: number }
): Response {
  const status = options?.status ?? 200;
  const totalLen =
    options?.totalLength ?? chunks.reduce((sum, item) => sum + item.byteLength, 0);
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const chunk of chunks) {
        if (options?.delayMs) {
          await new Promise((r) => setTimeout(r, options.delayMs));
        }
        controller.enqueue(new Uint8Array(chunk));
      }
      controller.close();
    }
  });
  return {
    ok: status >= 200 && status < 300,
    status,
    url: options?.url ?? "",
    headers: new Headers(totalLen > 0 ? { "content-length": String(totalLen) } : {}),
    body: stream
  } as unknown as Response;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("update-source-resolver SSRF & tiered source rules", () => {
  it("validates HTTPS update URLs and blocks HTTP, credentials, traversal, and SSRF targets", () => {
    expect(validateHttpsUpdateUrl("https://dl.example.com/releases/")).toEqual({
      ok: true,
      normalized: "https://dl.example.com/releases"
    });
    expect(validateHttpsUpdateUrl("https://ghfast.top", { trailingSlash: true })).toEqual({
      ok: true,
      normalized: "https://ghfast.top/"
    });
    expect(validateHttpsUpdateUrl("   ")).toEqual({ ok: true, normalized: "" });

    const invalidCases = [
      "http://dl.example.com/releases",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "https://user:pass@dl.example.com/releases",
      "https://dl.example.com/releases?token=1",
      "https://dl.example.com/releases#hash",
      "https://localhost/releases",
      "https://mybox.local/releases",
      "https://metadata.internal/latest",
      "https://127.0.0.1/releases",
      "https://10.0.0.5/releases",
      "https://172.16.8.1/releases",
      "https://192.168.1.10/releases",
      "https://169.254.169.254/latest",
      "https://0177.0.0.1/releases",
      "https://[::1]/releases",
      "https://[fc00::1]/releases",
      "https://[fe80::1]/releases",
      "https://[::ffff:127.0.0.1]/releases",
      "https://intranet/releases",
      "https://dl.example.com/releases/../secret"
    ];

    for (const candidate of invalidCases) {
      const res = validateHttpsUpdateUrl(candidate);
      expect(res.ok, `Expected SSRF/URL rejection for ${candidate}`).toBe(false);
    }
  });

  it("maps platform asset keys accurately", () => {
    expect(resolvePlatformAssetKey({ platform: "win32", arch: "x64" })).toBe("win32-x64-nsis");
    expect(
      resolvePlatformAssetKey({
        platform: "linux",
        arch: "x64",
        env: { APPIMAGE: "/opt/Centaurea.AppImage" }
      })
    ).toBe("linux-x64-appimage");
    expect(resolvePlatformAssetKey({ platform: "linux", arch: "x64", env: {} })).toBe(
      "linux-x64-deb"
    );
    expect(resolvePlatformAssetKey({ platform: "darwin", arch: "arm64" })).toBe(
      "darwin-arm64-dmg"
    );
    expect(resolvePlatformAssetKey({ platform: "darwin", arch: "x64" })).toBe("darwin-x64-dmg");
  });

  it("builds tiered metadata & download candidate lists respecting channelMode", () => {
    const autoPlan = buildMetadataCheckPlan(
      {
        updateChannelMode: "auto",
        customUpdateBaseUrl: "https://dl.centaurea.example.com/releases",
        customMirrorPrefix: "https://mirror.example.com/"
      },
      "win32"
    );
    // User-configured customUpdateBaseUrl is never an independent silent-install trust root:
    // authoritative metadata comes from compiled-in official endpoints (huanzhi.me) first, then GitHub,
    // while user custom URL stays in mirrors for metadata and #1 in verified binary downloads.
    expect(autoPlan.authoritative[0]).toMatchObject({
      url: "https://huanzhi.me/releases/latest/release-meta.json",
      kind: "official-custom",
      trustLevel: "authoritative"
    });
    expect(autoPlan.authoritative.find((c) => c.kind === "github-direct")).toMatchObject({
      url: `${APP_LATEST_RELEASE_DOWNLOAD_BASE_URL}/release-meta.json`,
      kind: "github-direct",
      trustLevel: "authoritative"
    });
    expect(autoPlan.mirrors[0]).toMatchObject({
      url: "https://dl.centaurea.example.com/releases/release-meta.json",
      kind: "official-custom",
      trustLevel: "mirror-unverified"
    });
    expect(autoPlan.mirrors[1]).toMatchObject({
      url: `https://mirror.example.com/${APP_LATEST_RELEASE_DOWNLOAD_BASE_URL}/release-meta.json`,
      kind: "mirror",
      trustLevel: "mirror-unverified"
    });

    const autoDownloads = buildAssetDownloadCandidates({
      prefs: {
        updateChannelMode: "auto",
        customUpdateBaseUrl: "https://dl.centaurea.example.com/releases",
        customMirrorPrefix: "https://mirror.example.com/"
      },
      fileName: "Centaurea-0.7.0-win-x64.exe",
      version: "0.7.0"
    });
    expect(autoDownloads.map((c) => c.kind)).toEqual([
      "official-custom",
      "mirror",
      "mirror",
      "mirror",
      "github-direct"
    ]);
    expect(autoDownloads[0].url).toBe(
      "https://dl.centaurea.example.com/releases/Centaurea-0.7.0-win-x64.exe"
    );

    const githubOnly = buildAssetDownloadCandidates({
      prefs: {
        updateChannelMode: "github-direct",
        customUpdateBaseUrl: "https://dl.centaurea.example.com/releases",
        customMirrorPrefix: "https://mirror.example.com/"
      },
      fileName: "Centaurea-0.7.0-win-x64.exe",
      version: "0.7.0"
    });
    expect(githubOnly).toHaveLength(1);
    expect(githubOnly[0].kind).toBe("github-direct");
    expect(githubOnly[0].url).toBe(
      `${APP_RELEASES_URL}/download/v0.7.0/Centaurea-0.7.0-win-x64.exe`
    );
  });

  it("enforces external download URL whitelist strictly", () => {
    const prefs = {
      updateChannelMode: "auto" as const,
      customUpdateBaseUrl: "https://dl.centaurea.example.com/releases"
    };
    expect(
      isAllowedExternalDownloadUrl(
        "https://dl.centaurea.example.com/releases/Centaurea-0.7.0-win-x64.exe",
        prefs
      )
    ).toBe(true);
    expect(
      isAllowedExternalDownloadUrl(
        `https://ghfast.top/${APP_RELEASES_URL}/download/v0.7.0/Centaurea-0.7.0-win-x64.exe`,
        prefs
      )
    ).toBe(true);
    expect(isAllowedExternalDownloadUrl("https://evil.example.com/malware.exe", prefs)).toBe(false);
    expect(isAllowedExternalDownloadUrl("http://127.0.0.1/malware.exe", prefs)).toBe(false);

    expect(
      resolveBestDownloadUrl({
        prefs: { updateChannelMode: "github-direct" },
        version: "0.7.0",
        fileName: "Centaurea-0.7.0-win-x64.exe"
      })
    ).toBe(`${APP_RELEASES_URL}/download/v0.7.0/Centaurea-0.7.0-win-x64.exe`);
  });
});

describe("verified-asset-downloader SHA-512 integrity & fallback", () => {
  it("refuses download without valid authoritative size or sha512", async () => {
    const destDir = makeTempDir("ns-dl-missing-hash-");
    await expect(
      downloadVerifiedAsset({
        candidates: [{ url: "https://ghfast.top/https://github.com/a/b/c.exe", label: "mirror" }],
        destDir,
        fileName: "Centaurea-0.7.0-win-x64.exe",
        expectedSize: 0,
        expectedSha512: ""
      })
    ).rejects.toThrow();
  });

  it("rejects tampered package from mirror, deletes temp file, and falls back to valid source", async () => {
    const destDir = makeTempDir("ns-dl-tamper-");
    const validPayload = Buffer.from("authentic-centaurea-installer-binary-payload-v0.7.0");
    const tamperedPayload = Buffer.from("tampered-malicious-installer-binary-payload-XXXX");
    const expectedSha512 = sha512Base64(validPayload);

    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes("mirror-bad")) {
        return makeStreamResponse([tamperedPayload], { totalLength: validPayload.byteLength });
      }
      return makeStreamResponse([validPayload]);
    }) as unknown as typeof fetch;

    const progressEvents: number[] = [];
    const result = await downloadVerifiedAsset({
      candidates: [
        { url: "https://mirror-bad.example.com/Centaurea-0.7.0-win-x64.exe", label: "坏镜像" },
        { url: "https://github.com/Huanzhi0526/NovelStudio/releases/download/v0.7.0/Centaurea-0.7.0-win-x64.exe", label: "GitHub 官方源" }
      ],
      destDir,
      fileName: "Centaurea-0.7.0-win-x64.exe",
      expectedSize: validPayload.byteLength,
      expectedSha512,
      fetchImpl: fetchMock,
      onProgress: (p) => progressEvents.push(p.percent)
    });

    expect(result.sourceLabel).toBe("GitHub 官方源");
    expect(result.sha512).toBe(expectedSha512);
    expect(readFileSync(result.filePath)).toEqual(validPayload);
    expect(readdirSync(destDir)).toEqual(["Centaurea-0.7.0-win-x64.exe"]);
    expect(progressEvents[progressEvents.length - 1]).toBe(100);
  });

  it("deletes all temp files and throws when every source serves tampered bytes", async () => {
    const destDir = makeTempDir("ns-dl-all-tampered-");
    const validPayload = Buffer.from("authentic-installer-bytes");
    const tamperedPayload = Buffer.from("corrupted-installer-bytes");

    const fetchMock = vi.fn(async () =>
      makeStreamResponse([tamperedPayload])
    ) as unknown as typeof fetch;

    await expect(
      downloadVerifiedAsset({
        candidates: [
          { url: "https://mirror-1.example.com/app.exe", label: "镜像一" },
          { url: "https://mirror-2.example.com/app.exe", label: "镜像二" }
        ],
        destDir,
        fileName: "app.exe",
        expectedSize: validPayload.byteLength,
        expectedSha512: sha512Base64(validPayload),
        fetchImpl: fetchMock
      })
    ).rejects.toThrow(/SHA-512 校验失败/);

    expect(readdirSync(destDir)).toEqual([]);
  });

  it("trips low-speed circuit breaker and switches to fast fallback candidate", async () => {
    const destDir = makeTempDir("ns-dl-slow-");
    const payload = Buffer.from("fast-installer-payload-1234567890");
    const expectedSha512 = sha512Base64(payload);

    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("slow.example.com")) {
        const signal = init?.signal;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(Buffer.from("12")));
            signal?.addEventListener("abort", () => {
              try {
                controller.error(signal.reason ?? new Error("aborted"));
              } catch {
                // ignore
              }
            });
          }
        });
        return {
          ok: true,
          status: 200,
          url: u,
          headers: new Headers({ "content-length": String(payload.byteLength) }),
          body: stream
        } as unknown as Response;
      }
      return makeStreamResponse([payload]);
    }) as unknown as typeof fetch;

    const result = await downloadVerifiedAsset({
      candidates: [
        { url: "https://slow.example.com/app.exe", label: "慢速镜像" },
        { url: "https://fast.example.com/app.exe", label: "高速镜像" }
      ],
      destDir,
      fileName: "app.exe",
      expectedSize: payload.byteLength,
      expectedSha512,
      fetchImpl: fetchMock,
      lowSpeedWindowMs: 120,
      minBytesPerSecond: 10 * 1024
    });

    expect(result.sourceLabel).toBe("高速镜像");
    expect(readFileSync(result.filePath)).toEqual(payload);
  });
});

describe("AppUpdaterService tiered workflow & security invariants", () => {
  it("uses 2500ms default startup check delay", () => {
    expect(DEFAULT_STARTUP_CHECK_DELAY_MS).toBe(2500);
  });

  it("parses electron-builder latest*.yml into manifest structure", () => {
    const sampleHash = sha512Base64(Buffer.from("sample-installer-payload"));
    const parsed = parseLatestYamlToManifest(
      [
        "version: 0.7.0",
        "files:",
        "  - url: Centaurea-0.7.0-win-x64.exe",
        `    sha512: ${sampleHash}`,
        "    size: 123456",
        "path: Centaurea-0.7.0-win-x64.exe",
        `sha512: ${sampleHash}`,
        "releaseDate: '2026-12-04T00:00:00.000Z'"
      ].join("\n")
    );
    expect(parsed?.version).toBe("0.7.0");
    expect(parsed?.assets["win32-x64-nsis"]).toEqual({
      file: "Centaurea-0.7.0-win-x64.exe",
      size: 123456,
      sha512: sampleHash
    });
  });

  it("anchors SHA-512 on authoritative GitHub metadata -> verified download via custom CDN -> prepareForInstallQuit -> launchVerifiedInstaller", async () => {
    const userDataDir = makeTempDir("ns-updater-user-");
    const binary = Buffer.from("fake-nsis-installer-content-for-v0.7.0");
    const hash512 = sha512Base64(binary);
    const installedPaths: string[] = [];
    const sequence: string[] = [];

    const manifest = {
      version: "0.7.0",
      tag: "v0.7.0",
      publishedAt: "2026-12-04T00:00:00.000Z",
      releaseNotes: "## 新特性\n- 支持国内三级加速更新",
      assets: {
        "win32-x64-nsis": {
          file: "Centaurea-0.7.0-win-x64.exe",
          size: binary.byteLength,
          sha512: hash512
        }
      }
    };

    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u === `${APP_LATEST_RELEASE_DOWNLOAD_BASE_URL}/release-meta.json`) {
        return new Response(JSON.stringify(manifest), { status: 200 });
      }
      if (u === "https://dl.centaurea.example.com/releases/Centaurea-0.7.0-win-x64.exe") {
        return makeStreamResponse([binary]);
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const service = new AppUpdaterService({
      currentVersion: "0.6.0",
      isPackaged: true,
      platform: "win32",
      arch: "x64",
      hasAppUpdateConfig: true,
      userDataDir,
      getSourcePreferences: () => ({
        updateChannelMode: "auto",
        customUpdateBaseUrl: "https://dl.centaurea.example.com/releases"
      }),
      fetchImpl: fetchMock,
      prepareForInstallQuit: async () => {
        sequence.push("prepare");
        return true;
      },
      launchVerifiedInstaller: async (filePath) => {
        sequence.push("launch");
        installedPaths.push(filePath);
      }
    });

    const checked = await service.checkForUpdates();
    expect(checked.status).toBe("available");
    expect(checked.trustLevel).toBe("authoritative");
    expect(checked.activeSourceLabel).toBe("GitHub 官方源");
    expect(checked.availableVersion).toBe("0.7.0");

    const downloaded = await service.downloadUpdate();
    expect(downloaded.status).toBe("downloaded");
    expect(downloaded.activeSourceLabel).toBe("官网主源");

    const installRes = await service.installUpdate();
    expect(installRes.started).toBe(true);
    expect(sequence).toEqual(["prepare", "launch"]);
    expect(installedPaths[0]).toBe(join(userDataDir, "pending-updates", "Centaurea-0.7.0-win-x64.exe"));
    expect(existsSync(installedPaths[0])).toBe(true);
  });

  it("blocks in-app silent download and install when update is only mirror-unverified", async () => {
    const userDataDir = makeTempDir("ns-updater-unverified-");
    const opened: string[] = [];

    const mirrorManifest = {
      version: "0.7.0",
      tag: "v0.7.0",
      publishedAt: "2026-12-04T00:00:00.000Z",
      releaseNotes: "- 镜像提示版本",
      assets: {
        "win32-x64-nsis": {
          file: "Centaurea-0.7.0-win-x64.exe",
          size: 1024,
          sha512: sha512Base64(Buffer.alloc(1024, 1))
        }
      }
    };

    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.startsWith("https://ghfast.top/")) {
        return new Response(JSON.stringify(mirrorManifest), { status: 200 });
      }
      throw new Error("ETIMEDOUT direct GitHub connection timed out");
    }) as unknown as typeof fetch;

    const service = new AppUpdaterService({
      currentVersion: "0.6.0",
      isPackaged: true,
      platform: "win32",
      arch: "x64",
      hasAppUpdateConfig: true,
      userDataDir,
      getSourcePreferences: () => ({ updateChannelMode: "auto" }),
      fetchImpl: fetchMock,
      openExternalUrl: async (url) => {
        opened.push(url);
      }
    });

    const checked = await service.checkForUpdates();
    expect(checked.status).toBe("available");
    expect(checked.trustLevel).toBe("mirror-unverified");

    await expect(service.downloadUpdate()).rejects.toThrow(/禁止应用内静默/);
    await expect(service.installUpdate()).rejects.toThrow(/禁止应用内静默安装/);

    const openRes = await service.openDownloadUrl();
    expect(openRes.url).toBe(APP_RELEASES_URL);
    expect(opened).toEqual([APP_RELEASES_URL]);
  });

  it("skips domestic mirrors in github-direct mode and updates channelMode via updateSourcePreferences", async () => {
    const requestedUrls: string[] = [];
    const binary = Buffer.from("github-direct-appimage");
    const manifest = {
      version: "0.7.0",
      tag: "v0.7.0",
      publishedAt: "2026-12-04T00:00:00.000Z",
      assets: {
        "linux-x64-appimage": {
          file: "Centaurea-0.7.0-linux-x64.AppImage",
          size: binary.byteLength,
          sha512: sha512Base64(binary)
        }
      }
    };

    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      requestedUrls.push(u);
      if (u === `${APP_LATEST_RELEASE_DOWNLOAD_BASE_URL}/release-meta.json`) {
        return new Response(JSON.stringify(manifest), { status: 200 });
      }
      if (u === `${APP_RELEASES_URL}/download/v0.7.0/Centaurea-0.7.0-linux-x64.AppImage`) {
        return makeStreamResponse([binary]);
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const service = new AppUpdaterService({
      currentVersion: "0.6.0",
      isPackaged: true,
      platform: "linux",
      arch: "x64",
      env: { APPIMAGE: "/tmp/Centaurea.AppImage" },
      hasAppUpdateConfig: true,
      userDataDir: makeTempDir("ns-updater-ghdirect-"),
      getSourcePreferences: () => ({ updateChannelMode: "github-direct" }),
      fetchImpl: fetchMock
    });

    await service.checkForUpdates();
    await service.downloadUpdate();

    expect(requestedUrls.some((u) => u.includes("ghfast.top") || u.includes("gh-proxy.com"))).toBe(
      false
    );
    expect(service.getState().status).toBe("downloaded");

    const updated = service.updateSourcePreferences({ updateChannelMode: "auto" });
    expect(updated.channelMode).toBe("auto");
  });
});

describe("AppSettingsStore updater source persistence & validation", () => {
  it("persists valid update channel preferences and rejects SSRF URLs", () => {
    const dir = makeTempDir("ns-settings-upd-");
    const settingsPath = join(dir, "settings.json");
    const store = new AppSettingsStore({ settingsPath });

    expect(store.load().updateChannelMode).toBe("auto");

    const saved = store.update({
      updateChannelMode: "official-custom",
      customUpdateBaseUrl: "https://dl.example.com/releases/",
      customMirrorPrefix: "https://mirror.example.com"
    });
    expect(saved.updateChannelMode).toBe("official-custom");
    expect(saved.customUpdateBaseUrl).toBe("https://dl.example.com/releases");
    expect(saved.customMirrorPrefix).toBe("https://mirror.example.com/");

    expect(() =>
      store.update({ customUpdateBaseUrl: "http://127.0.0.1:8080/releases" })
    ).toThrow(/https/);
    expect(() =>
      store.update({ customMirrorPrefix: "https://192.168.1.1/proxy" })
    ).toThrow(/内网/);

    // Corrupted/unsafe file on disk is safely sanitized on load
    const raw = JSON.parse(readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
    raw.customUpdateBaseUrl = "http://localhost/evil";
    writeFileSync(settingsPath, JSON.stringify(raw), "utf8");
    const reloaded = store.load();
    expect(reloaded.customUpdateBaseUrl).toBeUndefined();
  });
});

describe("scripts/generate-release-meta.mjs", () => {
  it("computes size, sha512, sha256 for multi-platform artifacts and embeds release notes", async () => {
    const rootDir = makeTempDir("ns-relmeta-");
    const artifactsDir = join(rootDir, "dist-artifacts");
    mkdirSync(artifactsDir, { recursive: true });
    writeFileSync(join(rootDir, "package.json"), JSON.stringify({ version: "0.7.0" }), "utf8");

    const notesPath = join(rootDir, "v0.7.0.md");
    writeFileSync(notesPath, "# Centaurea v0.7.0\n\n- Tiered updater ready", "utf8");

    const winExe = Buffer.from("win-nsis-exe");
    const linuxAppImage = Buffer.from("linux-appimage");
    const linuxDeb = Buffer.from("linux-deb");
    const macArm = Buffer.from("mac-arm64-dmg");
    const macX64 = Buffer.from("mac-x64-dmg");

    writeFileSync(join(artifactsDir, "Centaurea-0.7.0-win-x64.exe"), winExe);
    writeFileSync(join(artifactsDir, "Centaurea-0.7.0-win-x64.exe.blockmap"), "ignored-blockmap");
    writeFileSync(join(artifactsDir, "latest.yml"), "version: 0.7.0\n", "utf8");
    writeFileSync(join(artifactsDir, "Centaurea-0.7.0-linux-x64.AppImage"), linuxAppImage);
    writeFileSync(join(artifactsDir, "Centaurea-0.7.0-linux-x64.deb"), linuxDeb);
    writeFileSync(join(artifactsDir, "Centaurea-0.7.0-mac-arm64.dmg"), macArm);
    writeFileSync(join(artifactsDir, "Centaurea-0.7.0-mac-x64.dmg"), macX64);

    const outPath = join(artifactsDir, "release-meta.json");
    const manifest = await generateReleaseMeta({
      projectRoot: rootDir,
      dir: artifactsDir,
      outPath,
      notesPath
    });

    expect(manifest.version).toBe("0.7.0");
    expect(manifest.tag).toBe("v0.7.0");
    expect(manifest.releaseNotes).toContain("Tiered updater ready");
    expect(Object.keys(manifest.assets).sort()).toEqual([
      "darwin-arm64-dmg",
      "darwin-x64-dmg",
      "linux-x64-appimage",
      "linux-x64-deb",
      "win32-x64-nsis"
    ]);
    const winBlockmapBuf = Buffer.from("ignored-blockmap");
    expect(manifest.assets["win32-x64-nsis"]).toEqual({
      file: "Centaurea-0.7.0-win-x64.exe",
      size: winExe.byteLength,
      sha512: sha512Base64(winExe),
      sha256: createHash("sha256").update(winExe).digest("hex"),
      blockmap: {
        file: "Centaurea-0.7.0-win-x64.exe.blockmap",
        size: winBlockmapBuf.byteLength,
        sha256: createHash("sha256").update(winBlockmapBuf).digest("hex")
      }
    });
    expect(existsSync(outPath)).toBe(true);
    const written = JSON.parse(readFileSync(outPath, "utf8"));
    expect(written.assets["linux-x64-appimage"].sha512).toBe(sha512Base64(linuxAppImage));

    // Dry run should not create file
    const dryOut = join(artifactsDir, "dry-only.json");
    await generateReleaseMeta({
      projectRoot: rootDir,
      dir: artifactsDir,
      outPath: dryOut,
      dryRun: true
    });
    expect(existsSync(dryOut)).toBe(false);
  });
});

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  APP_DEFAULT_OFFICIAL_UPDATE_BASE_URL,
  APP_RELEASES_URL
} from "../src/shared/brand";
import { AppUpdaterService } from "../src/main/updater/app-updater";
import {
  resolveDifferentialFeedCandidate,
  runDifferentialWithFallbackFlow
} from "../src/main/updater/differential-updater";
import { buildMetadataCheckPlan } from "../src/main/updater/update-source-resolver";
import { generateReleaseMeta } from "../scripts/generate-release-meta.mjs";

function makeCompressedBlockMap(blocks: readonly Buffer[]): Buffer {
  const json = {
    version: "2",
    files: [
      {
        name: "file",
        offset: 0,
        checksums: blocks.map((b) => createHash("sha256").update(b).digest("base64")),
        sizes: blocks.map((b) => b.byteLength)
      }
    ]
  };
  return gzipSync(Buffer.from(JSON.stringify(json), "utf8"));
}

function makeRangeResponse(fullPayload: Buffer, rangeHeader: string | null): Response {
  if (!rangeHeader) return makeStreamResponse(fullPayload);
  const m = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader.trim());
  if (!m) return new Response("bad range", { status: 416 });
  const start = Number(m[1]);
  const end = Number(m[2]);
  const slice = fullPayload.subarray(start, end + 1);
  return {
    ok: true,
    status: 206,
    url: "",
    headers: new Headers({
      "content-length": String(slice.byteLength),
      "content-range": `bytes ${start}-${end}/${fullPayload.byteLength}`
    }),
    body: new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array(slice));
        c.close();
      }
    })
  } as unknown as Response;
}

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function sha512Base64(buf: Buffer): string {
  return createHash("sha512").update(buf).digest("base64");
}

function sha256Hex(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

function makeStreamResponse(buf: Buffer): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(buf));
      controller.close();
    }
  });
  return {
    ok: true,
    status: 200,
    url: "",
    headers: new Headers({ "content-length": String(buf.byteLength) }),
    body: stream
  } as unknown as Response;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("v0.9.0 huanzhi.me official source & differential feed resolution", () => {
  it("activates https://huanzhi.me/releases/latest as authoritative #1 metadata source", () => {
    expect(APP_DEFAULT_OFFICIAL_UPDATE_BASE_URL).toBe("https://huanzhi.me/releases/latest");

    const plan = buildMetadataCheckPlan({ updateChannelMode: "auto" }, "win32");
    expect(plan.authoritative[0]).toMatchObject({
      url: "https://huanzhi.me/releases/latest/release-meta.json",
      label: "官网主源",
      kind: "official-custom",
      trustLevel: "authoritative",
      format: "release-meta"
    });
    expect(plan.authoritative[1]).toMatchObject({
      url: "https://huanzhi.me/releases/latest/latest.yml",
      label: "官网主源",
      kind: "official-custom",
      trustLevel: "authoritative",
      format: "latest-yml"
    });
  });

  it("allows official-custom check without user customUpdateBaseUrl when built-in huanzhi.me is configured", async () => {
    const payload = Buffer.from("official-v090-installer");
    const manifest = {
      version: "0.9.0",
      tag: "v0.9.0",
      publishedAt: "2026-12-05T00:00:00.000Z",
      assets: {
        "win32-x64-nsis": {
          file: "Centaurea-0.9.0-win-x64.exe",
          size: payload.byteLength,
          sha512: sha512Base64(payload)
        }
      }
    };

    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      if (String(url) === "https://huanzhi.me/releases/latest/release-meta.json") {
        return new Response(JSON.stringify(manifest), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const svc = new AppUpdaterService({
      currentVersion: "0.8.0",
      isPackaged: true,
      platform: "win32",
      arch: "x64",
      hasAppUpdateConfig: true,
      getSourcePreferences: () => ({ updateChannelMode: "official-custom" }),
      fetchImpl: fetchMock
    });

    const state = await svc.checkForUpdates();
    expect(state.status).toBe("available");
    expect(state.availableVersion).toBe("0.9.0");
    expect(state.trustLevel).toBe("authoritative");
    expect(state.activeSourceLabel).toBe("官网主源");
    expect(state.downloadUrl).toBe("https://huanzhi.me/releases/latest/Centaurea-0.9.0-win-x64.exe");
  });

  it("resolves authoritative differential feed URLs by channelMode", () => {
    expect(resolveDifferentialFeedCandidate({ updateChannelMode: "auto" }, "0.9.0")).toEqual({
      url: "https://huanzhi.me/releases/latest",
      label: "官网主源"
    });
    expect(
      resolveDifferentialFeedCandidate(
        {
          updateChannelMode: "official-custom",
          customUpdateBaseUrl: "https://unverified-user.example.com/releases"
        },
        "0.9.0"
      )
    ).toEqual({
      url: "https://huanzhi.me/releases/latest",
      label: "官网主源"
    });
    expect(
      resolveDifferentialFeedCandidate({ updateChannelMode: "github-direct" }, "v0.9.0")
    ).toEqual({
      url: `${APP_RELEASES_URL}/download/v0.9.0`,
      label: "GitHub 官方源"
    });
  });
});

describe("v0.9.0 .blockmap differential download & verified fallback", () => {
  it("downloads changed blocks via HTTP 206 Range, reuses local unchanged blocks, verifies SHA-512, and installs verified artifact", async () => {
    const userDataDir = makeTempDir("ns-diff-ok-");
    const pendingDir = join(userDataDir, "pending-updates");
    mkdirSync(pendingDir, { recursive: true });

    const sharedA = Buffer.alloc(1024, 0x41);
    const oldMid = Buffer.alloc(512, 0x42);
    const newMid = Buffer.alloc(512, 0x5a);
    const sharedB = Buffer.alloc(1024, 0x43);

    const oldPayload = Buffer.concat([sharedA, oldMid, sharedB]);
    const newPayload = Buffer.concat([sharedA, newMid, sharedB]);
    const oldBm = makeCompressedBlockMap([sharedA, oldMid, sharedB]);
    const newBm = makeCompressedBlockMap([sharedA, newMid, sharedB]);

    writeFileSync(join(pendingDir, "current-installer.bin"), oldPayload);
    writeFileSync(join(pendingDir, "current.blockmap"), oldBm);

    const manifest = {
      version: "0.9.0",
      tag: "v0.9.0",
      publishedAt: "2026-12-05T00:00:00.000Z",
      assets: {
        "win32-x64-nsis": {
          file: "Centaurea-0.9.0-win-x64.exe",
          size: newPayload.byteLength,
          sha512: sha512Base64(newPayload),
          blockmap: {
            file: "Centaurea-0.9.0-win-x64.exe.blockmap",
            size: newBm.byteLength,
            sha256: sha256Hex(newBm)
          }
        }
      }
    };

    const rangeRequests: string[] = [];
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u === "https://huanzhi.me/releases/latest/release-meta.json") {
        return new Response(JSON.stringify(manifest), { status: 200 });
      }
      if (u === "https://huanzhi.me/releases/latest/Centaurea-0.9.0-win-x64.exe.blockmap") {
        return makeStreamResponse(newBm);
      }
      if (u === "https://huanzhi.me/releases/latest/Centaurea-0.9.0-win-x64.exe") {
        const hdr = new Headers(init?.headers).get("range");
        if (hdr) rangeRequests.push(hdr);
        return makeRangeResponse(newPayload, hdr);
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const order: string[] = [];
    const launched: string[] = [];
    const svc = new AppUpdaterService({
      currentVersion: "0.8.0",
      isPackaged: true,
      platform: "win32",
      arch: "x64",
      hasAppUpdateConfig: true,
      userDataDir,
      fetchImpl: fetchMock,
      prepareForInstallQuit: async () => {
        order.push("prepare");
        return true;
      },
      launchVerifiedInstaller: async (filePath) => {
        order.push("launch");
        launched.push(filePath);
      }
    });

    const checked = await svc.checkForUpdates();
    expect(checked.status).toBe("available");

    const downloaded = await svc.downloadUpdate();
    expect(downloaded.status).toBe("downloaded");
    expect(downloaded.activeSourceLabel).toBe("官网主源（增量更新）");
    expect(downloaded.downloadProgress?.percent).toBe(100);
    // Only the changed middle block [1024..1535] was fetched over the network!
    expect(rangeRequests).toEqual(["bytes=1024-1535"]);

    const finalInstaller = join(pendingDir, "Centaurea-0.9.0-win-x64.exe");
    expect(readFileSync(finalInstaller).equals(newPayload)).toBe(true);

    const installRes = await svc.installUpdate();
    expect(installRes.started).toBe(true);
    expect(order).toEqual(["prepare", "launch"]);
    expect(launched).toEqual([finalInstaller]);
  });

  it("falls back cleanly to full verified download when HTTP 206 is unsupported or blockmap/range payload mismatches SHA-512", async () => {
    const shared = Buffer.alloc(512, 0x31);
    const oldTail = Buffer.alloc(256, 0x32);
    const newTail = Buffer.alloc(256, 0x33);
    const oldPayload = Buffer.concat([shared, oldTail]);
    const newPayload = Buffer.concat([shared, newTail]);
    const oldBm = makeCompressedBlockMap([shared, oldTail]);
    const newBm = makeCompressedBlockMap([shared, newTail]);

    const manifest = {
      version: "0.9.0",
      tag: "v0.9.0",
      publishedAt: "2026-12-05T00:00:00.000Z",
      assets: {
        "win32-x64-nsis": {
          file: "Centaurea-0.9.0-win-x64.exe",
          size: newPayload.byteLength,
          sha512: sha512Base64(newPayload),
          blockmap: {
            file: "Centaurea-0.9.0-win-x64.exe.blockmap",
            size: newBm.byteLength,
            sha256: sha256Hex(newBm)
          }
        }
      }
    };

    // Case 1: server responds 200 instead of 206 for Range request -> falls back to full verified download
    const userDataDir1 = makeTempDir("ns-diff-fb1-");
    mkdirSync(join(userDataDir1, "pending-updates"), { recursive: true });
    writeFileSync(join(userDataDir1, "pending-updates", "current-installer.bin"), oldPayload);
    writeFileSync(join(userDataDir1, "pending-updates", "current.blockmap"), oldBm);

    const fetchNoRange = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith("/release-meta.json")) return new Response(JSON.stringify(manifest), { status: 200 });
      if (u.endsWith(".blockmap")) return makeStreamResponse(newBm);
      if (u.endsWith(".exe")) return makeStreamResponse(newPayload);
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const launched: string[] = [];
    const svc1 = new AppUpdaterService({
      currentVersion: "0.8.0",
      isPackaged: true,
      platform: "win32",
      arch: "x64",
      hasAppUpdateConfig: true,
      userDataDir: userDataDir1,
      fetchImpl: fetchNoRange,
      launchVerifiedInstaller: async (p) => { launched.push(p); }
    });

    await svc1.checkForUpdates();
    const dl1 = await svc1.downloadUpdate();
    expect(dl1.status).toBe("downloaded");
    expect(dl1.activeSourceLabel).toBe("官网主源");
    await svc1.installUpdate();
    expect(launched).toEqual([join(userDataDir1, "pending-updates", "Centaurea-0.9.0-win-x64.exe")]);

    // Case 2: differential Range returns tampered bytes -> deletes .part & falls back to full verified download
    const userDataDir2 = makeTempDir("ns-diff-fb2-");
    mkdirSync(join(userDataDir2, "pending-updates"), { recursive: true });
    writeFileSync(join(userDataDir2, "pending-updates", "current-installer.bin"), oldPayload);
    writeFileSync(join(userDataDir2, "pending-updates", "current.blockmap"), oldBm);

    const fetchTamperedRange = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/release-meta.json")) return new Response(JSON.stringify(manifest), { status: 200 });
      if (u.endsWith(".blockmap")) return makeStreamResponse(newBm);
      if (u.endsWith(".exe")) {
        const hdr = new Headers(init?.headers).get("range");
        if (hdr) {
          const corrupted = Buffer.alloc(newPayload.byteLength, 0x99);
          return makeRangeResponse(corrupted, hdr);
        }
        return makeStreamResponse(newPayload);
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const svc2 = new AppUpdaterService({
      currentVersion: "0.8.0",
      isPackaged: true,
      platform: "win32",
      arch: "x64",
      hasAppUpdateConfig: true,
      userDataDir: userDataDir2,
      fetchImpl: fetchTamperedRange
    });

    await svc2.checkForUpdates();
    const dl2 = await svc2.downloadUpdate();
    expect(dl2.status).toBe("downloaded");
    expect(dl2.activeSourceLabel).toBe("官网主源");
    expect(existsSync(join(userDataDir2, "pending-updates", "Centaurea-0.9.0-win-x64.exe"))).toBe(true);
  });

  it("does not fall back to full download when user cancels differential update", async () => {
    const userDataDir = makeTempDir("ns-diff-cancel-");
    mkdirSync(join(userDataDir, "pending-updates"), { recursive: true });
    const payload = Buffer.alloc(512, 0x44);
    const bm = makeCompressedBlockMap([payload]);
    writeFileSync(join(userDataDir, "pending-updates", "current-installer.bin"), payload);
    writeFileSync(join(userDataDir, "pending-updates", "current.blockmap"), bm);

    const manifest = {
      version: "0.9.0",
      tag: "v0.9.0",
      publishedAt: "2026-12-05T00:00:00.000Z",
      assets: {
        "win32-x64-nsis": {
          file: "Centaurea-0.9.0-win-x64.exe",
          size: payload.byteLength,
          sha512: sha512Base64(payload),
          blockmap: {
            file: "Centaurea-0.9.0-win-x64.exe.blockmap",
            size: bm.byteLength,
            sha256: sha256Hex(bm)
          }
        }
      }
    };

    const fullDownloadSpy = vi.fn();
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith("/release-meta.json")) {
        return new Response(JSON.stringify(manifest), { status: 200 });
      }
      if (u.endsWith(".blockmap")) {
        const cancelErr = new Error("User cancelled update");
        cancelErr.name = "CancellationError";
        throw cancelErr;
      }
      fullDownloadSpy(u);
      return makeStreamResponse(payload);
    }) as unknown as typeof fetch;

    const svc = new AppUpdaterService({
      currentVersion: "0.8.0",
      isPackaged: true,
      platform: "win32",
      arch: "x64",
      hasAppUpdateConfig: true,
      userDataDir,
      fetchImpl: fetchMock
    });

    await svc.checkForUpdates();
    const dl = await svc.downloadUpdate();
    expect(dl.status).toBe("error");
    expect(dl.errorMessage).toContain("取消");
    expect(fullDownloadSpy).not.toHaveBeenCalled();
  });

  it("rejects non-HTTPS user customUpdateBaseUrl and only uses authoritative HTTPS endpoints", async () => {
    const userDataDir = makeTempDir("ns-diff-http-");
    const payload = Buffer.from("v090-https-enforced");
    const requestedUrls: string[] = [];
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      requestedUrls.push(String(url));
      return makeStreamResponse(payload);
    }) as unknown as typeof fetch;

    let state: ReturnType<AppUpdaterService["getState"]> = {
      status: "available",
      currentVersion: "0.8.0",
      supportMode: "native",
      availableVersion: "0.9.0",
      releaseUrl: APP_RELEASES_URL,
      trustLevel: "authoritative",
      channelMode: "official-custom"
    };

    const res = await runDifferentialWithFallbackFlow({
      supportMode: "native",
      platform: "win32",
      env: {},
      verifiedAsset: {
        version: "0.9.0",
        file: "Centaurea-0.9.0-win-x64.exe",
        size: payload.byteLength,
        sha512: sha512Base64(payload),
        sourceKind: "official-custom"
      },
      prefs: {
        updateChannelMode: "official-custom",
        customUpdateBaseUrl: "http://127.0.0.1/releases"
      },
      channelMode: "official-custom",
      userDataDir,
      fetchImpl: fetchMock,
      verifyDns: false,
      isStale: () => false,
      getState: () => state,
      emitState: (patch) => {
        state = { ...state, ...patch };
        return state;
      },
      setActiveController: () => {},
      setVerifiedInstallerPath: () => {},
      getLastProgressEmitMs: () => 0,
      setLastProgressEmitMs: () => {}
    });

    expect(res.status).toBe("downloaded");
    expect(requestedUrls.every((u) => u.startsWith("https://huanzhi.me/"))).toBe(true);
  });
});

describe("v0.9.0 release-meta.json blockmap metadata & --strict enforcement", () => {
  it("attaches blockmap metadata when sibling .blockmap exists and enforces win32 .blockmap in --strict mode", async () => {
    const rootDir = makeTempDir("ns-v090-meta-");
    const distDir = join(rootDir, "dist-artifacts");
    mkdirSync(distDir, { recursive: true });
    writeFileSync(join(rootDir, "package.json"), JSON.stringify({ version: "0.9.0" }), "utf8");

    const winExe = Buffer.from("win-exe-v0.9.0");
    const winBlockmap = Buffer.from("win-blockmap-v0.9.0");
    const appImg = Buffer.from("linux-appimage-v0.9.0");
    const deb = Buffer.from("linux-deb-v0.9.0");
    const macArm = Buffer.from("mac-arm64-v0.9.0");
    const macArmBlockmap = Buffer.from("mac-arm64-blockmap-v0.9.0");
    const macX64 = Buffer.from("mac-x64-v0.9.0");

    writeFileSync(join(distDir, "Centaurea-0.9.0-win-x64.exe"), winExe);
    writeFileSync(join(distDir, "Centaurea-0.9.0-linux-x64.AppImage"), appImg);
    writeFileSync(join(distDir, "Centaurea-0.9.0-linux-x64.deb"), deb);
    writeFileSync(join(distDir, "Centaurea-0.9.0-mac-arm64.dmg"), macArm);
    writeFileSync(join(distDir, "Centaurea-0.9.0-mac-x64.dmg"), macX64);
    writeFileSync(
      join(distDir, "latest.yml"),
      [
        "version: 0.9.0",
        "files:",
        "  - url: Centaurea-0.9.0-win-x64.exe",
        `    sha512: ${sha512Base64(winExe)}`,
        `    size: ${winExe.byteLength}`
      ].join("\n"),
      "utf8"
    );
    writeFileSync(
      join(distDir, "latest-linux.yml"),
      [
        "version: 0.9.0",
        "files:",
        "  - url: Centaurea-0.9.0-linux-x64.AppImage",
        `    sha512: ${sha512Base64(appImg)}`,
        `    size: ${appImg.byteLength}`
      ].join("\n"),
      "utf8"
    );

    // Missing win32 .blockmap -> --strict rejects
    await expect(
      generateReleaseMeta({ projectRoot: rootDir, dir: distDir, strict: true })
    ).rejects.toThrow(/\.blockmap/);

    // Add blockmaps -> --strict succeeds and embeds blockmap metadata
    writeFileSync(join(distDir, "Centaurea-0.9.0-win-x64.exe.blockmap"), winBlockmap);
    writeFileSync(join(distDir, "Centaurea-0.9.0-mac-arm64.dmg.blockmap"), macArmBlockmap);

    const manifest = await generateReleaseMeta({ projectRoot: rootDir, dir: distDir, strict: true });
    expect(manifest.assets["win32-x64-nsis"].blockmap).toEqual({
      file: "Centaurea-0.9.0-win-x64.exe.blockmap",
      size: winBlockmap.byteLength,
      sha256: sha256Hex(winBlockmap)
    });
    expect(manifest.assets["darwin-arm64-dmg"].blockmap).toEqual({
      file: "Centaurea-0.9.0-mac-arm64.dmg.blockmap",
      size: macArmBlockmap.byteLength,
      sha256: sha256Hex(macArmBlockmap)
    });
    expect(manifest.assets["linux-x64-appimage"].blockmap).toBeUndefined();
  });
});

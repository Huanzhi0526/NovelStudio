import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  APP_DEFAULT_OFFICIAL_UPDATE_BASE_URL,
  APP_LATEST_RELEASE_DOWNLOAD_BASE_URL,
  APP_RELEASES_URL,
  APP_WEBSITE_URL
} from "../src/shared/brand";
import { AppUpdaterService, compareSemver } from "../src/main/updater/app-updater";
import { resolveDifferentialFeedCandidate } from "../src/main/updater/differential-updater";
import {
  buildAssetDownloadCandidates,
  buildMetadataCheckPlan,
  resolveAuthoritativeOfficialBaseUrl,
  resolveEffectiveOfficialBaseUrl
} from "../src/main/updater/update-source-resolver";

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
  if (!rangeHeader) {
    return new Response(new Uint8Array(fullPayload), {
      status: 200,
      headers: { "content-length": String(fullPayload.byteLength) }
    });
  }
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

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("v1.0.0 official website update source & short-circuit", () => {
  it("isolates official-custom mode from GitHub (0 GitHub requests) and skips redundant latest*.yml on same source", async () => {
    const plan = buildMetadataCheckPlan({ updateChannelMode: "official-custom" }, "win32");
    expect(plan.mirrors).toEqual([]);
    expect(plan.authoritative.every((c) => c.kind === "official-custom")).toBe(true);
    expect(plan.authoritative.some((c) => c.kind === "github-direct")).toBe(false);

    const payload = Buffer.from("centaurea-v100-official");
    const upToDateManifest = {
      version: "1.0.0",
      tag: "v1.0.0",
      publishedAt: "2026-12-09T00:00:00.000Z",
      assets: {
        "win32-x64-nsis": {
          file: "Centaurea-1.0.0-win-x64.exe",
          size: payload.byteLength,
          sha512: sha512Base64(payload)
        }
      }
    };

    const requestedUrls: string[] = [];
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      requestedUrls.push(u);
      if (u === `${APP_DEFAULT_OFFICIAL_UPDATE_BASE_URL}/release-meta.json`) {
        return new Response(JSON.stringify(upToDateManifest), { status: 200 });
      }
      return new Response("unexpected", { status: 500 });
    }) as unknown as typeof fetch;

    const svc = new AppUpdaterService({
      currentVersion: "1.0.0",
      isPackaged: true,
      platform: "win32",
      arch: "x64",
      hasAppUpdateConfig: true,
      getSourcePreferences: () => ({ updateChannelMode: "official-custom" }),
      fetchImpl: fetchMock
    });

    const state = await svc.checkForUpdates();
    expect(state.status).toBe("not-available");
    expect(state.activeSourceLabel).toBe("官网主源");
    expect(state.trustLevel).toBe("authoritative");
    // Only 1 request made: release-meta.json on huanzhi.me; skipped latest.yml and all GitHub URLs
    expect(requestedUrls).toEqual([`${APP_DEFAULT_OFFICIAL_UPDATE_BASE_URL}/release-meta.json`]);
  });

  it("caps GitHub supersede probe to 1 short-timeout release-meta request when huanzhi.me already reports latest in auto mode", async () => {
    const payload = Buffer.from("centaurea-v100-auto");
    const upToDateManifest = {
      version: "1.0.0",
      tag: "v1.0.0",
      publishedAt: "2026-12-09T00:00:00.000Z",
      assets: {
        "win32-x64-nsis": {
          file: "Centaurea-1.0.0-win-x64.exe",
          size: payload.byteLength,
          sha512: sha512Base64(payload)
        }
      }
    };

    const requestedUrls: string[] = [];
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      requestedUrls.push(u);
      if (u === `${APP_DEFAULT_OFFICIAL_UPDATE_BASE_URL}/release-meta.json`) {
        return new Response(JSON.stringify(upToDateManifest), { status: 200 });
      }
      if (u.includes("github.com")) {
        // Simulate blocked/blackholed GitHub endpoint in mainland China
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(new Error("aborted on quick supersede timeout")),
            { once: true }
          );
        });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const svc = new AppUpdaterService({
      currentVersion: "1.0.0",
      isPackaged: true,
      platform: "win32",
      arch: "x64",
      hasAppUpdateConfig: true,
      getSourcePreferences: () => ({ updateChannelMode: "auto" }),
      fetchImpl: fetchMock
    });

    const t0 = Date.now();
    const state = await svc.checkForUpdates();
    const elapsedMs = Date.now() - t0;

    expect(state.status).toBe("not-available");
    expect(state.activeSourceLabel).toBe("官网主源");
    expect(state.trustLevel).toBe("authoritative");
    // Should finish right after the single 2.5s GitHub release-meta probe, NOT wait 24s for 3 endpoints!
    expect(elapsedMs).toBeLessThan(3_200);
    expect(requestedUrls).toEqual([
      `${APP_DEFAULT_OFFICIAL_UPDATE_BASE_URL}/release-meta.json`,
      `${APP_LATEST_RELEASE_DOWNLOAD_BASE_URL}/release-meta.json`
    ]);
  }, 6_000);

  it("discovers newer 1.0.0 on GitHub in auto mode when huanzhi.me lags at 0.9.0", async () => {
    const payload = Buffer.from("centaurea-v100-github-new");
    const laggingOfficial = {
      version: "0.9.0",
      tag: "v0.9.0",
      publishedAt: "2026-12-05T00:00:00.000Z",
      assets: {}
    };
    const newerGithub = {
      version: "1.0.0",
      tag: "v1.0.0",
      publishedAt: "2026-12-09T00:00:00.000Z",
      releaseNotes: "v1.0.0 正式版发布",
      assets: {
        "win32-x64-nsis": {
          file: "Centaurea-1.0.0-win-x64.exe",
          size: payload.byteLength,
          sha512: sha512Base64(payload)
        }
      }
    };

    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u === `${APP_DEFAULT_OFFICIAL_UPDATE_BASE_URL}/release-meta.json`) {
        return new Response(JSON.stringify(laggingOfficial), { status: 200 });
      }
      if (u === `${APP_LATEST_RELEASE_DOWNLOAD_BASE_URL}/release-meta.json`) {
        return new Response(JSON.stringify(newerGithub), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const svc = new AppUpdaterService({
      currentVersion: "0.9.0",
      isPackaged: true,
      platform: "win32",
      arch: "x64",
      hasAppUpdateConfig: true,
      getSourcePreferences: () => ({ updateChannelMode: "auto" }),
      fetchImpl: fetchMock
    });

    const state = await svc.checkForUpdates();
    expect(state.status).toBe("available");
    expect(state.availableVersion).toBe("1.0.0");
    expect(state.trustLevel).toBe("authoritative");
    expect(state.activeSourceLabel).toBe("GitHub 官方源");
  });

  it("handles 0.9.0 -> 1.0.0 cross-major semver, official differential .blockmap assembly, and effective base resolution", async () => {
    expect(compareSemver("1.0.0", "0.9.0")).toBeGreaterThan(0);
    expect(compareSemver("0.9.0", "1.0.0")).toBeLessThan(0);

    expect(resolveEffectiveOfficialBaseUrl({})).toBe(APP_DEFAULT_OFFICIAL_UPDATE_BASE_URL);
    expect(
      resolveEffectiveOfficialBaseUrl({ customUpdateBaseUrl: "https://huanzhi.me/releases/v1/" })
    ).toBe("https://huanzhi.me/releases/v1");

    // Authoritative huanzhi.me subpath is allowed for differential feed; third-party host falls back to built-in official
    expect(
      resolveDifferentialFeedCandidate({
        updateChannelMode: "official-custom",
        customUpdateBaseUrl: "https://huanzhi.me/releases/v1/"
      })
    ).toEqual({ url: "https://huanzhi.me/releases/v1", label: "官网主源" });
    expect(
      resolveDifferentialFeedCandidate({
        updateChannelMode: "official-custom",
        customUpdateBaseUrl: "https://third-party.example.com/releases"
      })
    ).toEqual({ url: APP_DEFAULT_OFFICIAL_UPDATE_BASE_URL, label: "官网主源" });

    const userDataDir = makeTempDir("ns-v100-diff-");
    const pendingDir = join(userDataDir, "pending-updates");
    mkdirSync(pendingDir, { recursive: true });

    const sharedA = Buffer.alloc(1024, 0x11);
    const oldMid = Buffer.alloc(512, 0x22);
    const newMid = Buffer.alloc(512, 0x99);
    const sharedB = Buffer.alloc(1024, 0x33);
    const oldPayload = Buffer.concat([sharedA, oldMid, sharedB]);
    const newPayload = Buffer.concat([sharedA, newMid, sharedB]);
    const oldBm = makeCompressedBlockMap([sharedA, oldMid, sharedB]);
    const newBm = makeCompressedBlockMap([sharedA, newMid, sharedB]);

    writeFileSync(join(pendingDir, "current-installer.bin"), oldPayload);
    writeFileSync(join(pendingDir, "current.blockmap"), oldBm);

    const manifest = {
      version: "1.0.0",
      tag: "v1.0.0",
      publishedAt: "2026-12-09T00:00:00.000Z",
      assets: {
        "win32-x64-nsis": {
          file: "Centaurea-1.0.0-win-x64.exe",
          size: newPayload.byteLength,
          sha512: sha512Base64(newPayload),
          blockmap: {
            file: "Centaurea-1.0.0-win-x64.exe.blockmap",
            size: newBm.byteLength,
            sha256: sha256Hex(newBm)
          }
        }
      }
    };

    const rangeRequests: string[] = [];
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u === `${APP_DEFAULT_OFFICIAL_UPDATE_BASE_URL}/release-meta.json`) {
        return new Response(JSON.stringify(manifest), { status: 200 });
      }
      if (u === `${APP_DEFAULT_OFFICIAL_UPDATE_BASE_URL}/Centaurea-1.0.0-win-x64.exe.blockmap`) {
        return new Response(new Uint8Array(newBm), {
          status: 200,
          headers: { "content-length": String(newBm.byteLength) }
        });
      }
      if (u === `${APP_DEFAULT_OFFICIAL_UPDATE_BASE_URL}/Centaurea-1.0.0-win-x64.exe`) {
        const hdr = new Headers(init?.headers).get("range");
        if (hdr) rangeRequests.push(hdr);
        return makeRangeResponse(newPayload, hdr);
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const svc = new AppUpdaterService({
      currentVersion: "0.9.0",
      isPackaged: true,
      platform: "win32",
      arch: "x64",
      hasAppUpdateConfig: true,
      userDataDir,
      getSourcePreferences: () => ({ updateChannelMode: "official-custom" }),
      fetchImpl: fetchMock
    });

    const checked = await svc.checkForUpdates();
    expect(checked.status).toBe("available");
    expect(checked.availableVersion).toBe("1.0.0");

    const downloaded = await svc.downloadUpdate();
    expect(downloaded.status).toBe("downloaded");
    expect(downloaded.activeSourceLabel).toBe("官网主源（增量更新）");
    expect(rangeRequests).toEqual(["bytes=1024-1535"]);
    expect(
      readFileSync(join(pendingDir, "Centaurea-1.0.0-win-x64.exe")).equals(newPayload)
    ).toBe(true);
    expect(APP_RELEASES_URL).toContain("github.com");
  });

  it("opens official website https://huanzhi.me via openOfficialWebsite()", async () => {
    const opened: string[] = [];
    const svc = new AppUpdaterService({
      currentVersion: "1.0.0",
      isPackaged: false,
      openExternalUrl: async (url) => {
        opened.push(url);
      }
    });

    const res = await svc.openOfficialWebsite();
    expect(APP_WEBSITE_URL).toBe("https://huanzhi.me");
    expect(res).toEqual({ url: "https://huanzhi.me" });
    expect(opened).toEqual(["https://huanzhi.me"]);
  });

  it("treats official publisher subpath as authoritative across metadata & differential and aborts in-flight checks on source switch", async () => {
    // GPT P1-3: https://huanzhi.me/releases/v1 is authoritative, while third-party stays mirror-unverified
    const officialSubpathPlan = buildMetadataCheckPlan(
      { updateChannelMode: "official-custom", customUpdateBaseUrl: "https://huanzhi.me/releases/v1/" },
      "win32"
    );
    expect(officialSubpathPlan.authoritative[0]?.trustLevel).toBe("authoritative");
    expect(officialSubpathPlan.authoritative[0]?.url).toBe("https://huanzhi.me/releases/v1/release-meta.json");

    const thirdPartyPlan = buildMetadataCheckPlan(
      { updateChannelMode: "official-custom", customUpdateBaseUrl: "https://mirror.example.com/releases/" },
      "win32"
    );
    expect(thirdPartyPlan.authoritative[0]?.trustLevel).toBe("mirror-unverified");

    // GPT Round 2 P1-3: auto mode with third-party customUpdateBaseUrl saved MUST retain built-in huanzhi.me
    // as authoritative official publisher across metadata, asset resolution, and full-download candidates
    const autoWithThirdPartyPrefs = {
      updateChannelMode: "auto" as const,
      customUpdateBaseUrl: "https://mirror.example.com/releases/"
    };
    expect(resolveAuthoritativeOfficialBaseUrl(autoWithThirdPartyPrefs)).toBe(
      APP_DEFAULT_OFFICIAL_UPDATE_BASE_URL
    );
    const dlCandidates = buildAssetDownloadCandidates({
      prefs: autoWithThirdPartyPrefs,
      fileName: "Centaurea-1.0.0-win-x64.exe",
      version: "1.0.0",
      authoritativeSourceKind: "official-custom",
      authoritativeSourceBaseUrl: APP_DEFAULT_OFFICIAL_UPDATE_BASE_URL
    });
    expect(dlCandidates[0]).toMatchObject({
      url: `${APP_DEFAULT_OFFICIAL_UPDATE_BASE_URL}/Centaurea-1.0.0-win-x64.exe`,
      trustLevel: "authoritative",
      label: "官网主源"
    });
    const thirdPartyCandidate = dlCandidates.find((c) => c.url.includes("mirror.example.com"));
    expect(thirdPartyCandidate?.trustLevel).toBe("mirror-unverified");

    // GPT P2-2: 404/503 cancels unread response bodies and switching source aborts in-flight check
    let cancelled404Body = false;
    let abortedInFlight = false;
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/release-meta.json")) {
        return {
          ok: false,
          status: 404,
          headers: new Headers(),
          body: {
            cancel: async () => {
              cancelled404Body = true;
            }
          }
        } as unknown as Response;
      }
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => {
            abortedInFlight = true;
            reject(new Error("aborted"));
          },
          { once: true }
        );
      });
    }) as unknown as typeof fetch;

    const svc = new AppUpdaterService({
      currentVersion: "0.9.0",
      isPackaged: true,
      platform: "win32",
      arch: "x64",
      hasAppUpdateConfig: true,
      getSourcePreferences: () => ({ updateChannelMode: "official-custom" }),
      fetchImpl: fetchMock
    });

    const pendingCheck = svc.checkForUpdates();
    await new Promise((r) => setTimeout(r, 40));
    svc.updateSourcePreferences({ updateChannelMode: "github-direct" });
    await pendingCheck;

    expect(cancelled404Body).toBe(true);
    expect(abortedInFlight).toBe(true);
  });
});

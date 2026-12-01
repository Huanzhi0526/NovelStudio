import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { APP_RELEASES_URL } from "../src/shared/brand";
import {
  AppUpdaterService,
  compareSemver,
  detectUpdateSupportMode,
  normalizeReleaseNotes,
  sanitizeReleaseUrl,
  type NativeAutoUpdaterLike
} from "../src/main/updater/app-updater";

class FakeNativeUpdater extends EventEmitter implements NativeAutoUpdaterLike {
  autoDownload = true;
  autoInstallOnAppQuit = false;
  autoRunAppAfterInstall = false;
  allowPrerelease = true;
  disableWebInstaller = false;
  logger = null;

  checkImpl: () => Promise<void> = async () => {};
  downloadImpl: () => Promise<void> = async () => {};
  quitAndInstallCalls: Array<{ isSilent?: boolean; isForceRunAfter?: boolean }> = [];

  async checkForUpdates(): Promise<unknown> {
    return this.checkImpl();
  }

  async downloadUpdate(): Promise<unknown> {
    return this.downloadImpl();
  }

  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void {
    this.quitAndInstallCalls.push({ isSilent, isForceRunAfter });
  }
}

describe("app-updater pure helpers", () => {
  it("compares semantic versions including v-prefix and prereleases", () => {
    expect(compareSemver("0.1.0", "0.1.0")).toBe(0);
    expect(compareSemver("v0.2.0", "0.1.9")).toBeGreaterThan(0);
    expect(compareSemver("0.1.10", "0.1.2")).toBeGreaterThan(0);
    expect(compareSemver("0.2.0-beta.1", "0.2.0")).toBeLessThan(0);
    expect(compareSemver("0.2.0-beta.2", "0.2.0-beta.1")).toBeGreaterThan(0);
    expect(compareSemver("0.1.0", "0.2.0")).toBeLessThan(0);
  });

  it("detects platform support modes accurately", () => {
    expect(
      detectUpdateSupportMode({ isPackaged: false, platform: "win32", hasAppUpdateConfig: true })
        .mode
    ).toBe("dev");
    expect(
      detectUpdateSupportMode({ isPackaged: true, platform: "win32", hasAppUpdateConfig: true })
        .mode
    ).toBe("native");
    expect(
      detectUpdateSupportMode({ isPackaged: true, platform: "win32", hasAppUpdateConfig: false })
        .mode
    ).toBe("manual");
    expect(
      detectUpdateSupportMode({
        isPackaged: true,
        platform: "linux",
        hasAppUpdateConfig: true,
        env: { APPIMAGE: "/tmp/Novel-Studio.AppImage" }
      }).mode
    ).toBe("native");
    expect(
      detectUpdateSupportMode({
        isPackaged: true,
        platform: "linux",
        hasAppUpdateConfig: true,
        env: {}
      }).mode
    ).toBe("manual");
    expect(
      detectUpdateSupportMode({ isPackaged: true, platform: "darwin", hasAppUpdateConfig: true })
        .mode
    ).toBe("manual");
  });

  it("restricts release URLs strictly to the official GitHub repository", () => {
    expect(sanitizeReleaseUrl("https://github.com/Huanzhi0526/NovelStudio/releases/tag/v0.2.0")).toBe(
      "https://github.com/Huanzhi0526/NovelStudio/releases/tag/v0.2.0"
    );
    expect(sanitizeReleaseUrl("https://evil.example.com/phishing")).toBe(APP_RELEASES_URL);
    expect(sanitizeReleaseUrl("javascript:alert(1)")).toBe(APP_RELEASES_URL);
    expect(sanitizeReleaseUrl("https://github.com/other/repo/releases")).toBe(APP_RELEASES_URL);
    expect(sanitizeReleaseUrl(undefined)).toBe(APP_RELEASES_URL);
  });

  it("normalizes HTML and array release notes safely", () => {
    expect(
      normalizeReleaseNotes("<p>新增功能：</p><ul><li>支持应用内更新</li><li>修复 &amp; 优化</li></ul>")
    ).toBe("新增功能：\n\n- 支持应用内更新\n- 修复 & 优化");

    expect(
      normalizeReleaseNotes([
        { version: "0.2.0", note: "新增大纲同步" },
        { version: "0.1.1", note: "修复导出空行" }
      ])
    ).toContain("### v0.2.0\n新增大纲同步");
  });
});

describe("AppUpdaterService lifecycle", () => {
  it("runs full native Windows NSIS check -> download -> prepareForInstallQuit -> quitAndInstall flow", async () => {
    const fake = new FakeNativeUpdater();
    const events: string[] = [];
    const order: string[] = [];

    fake.checkImpl = async () => {
      fake.emit("checking-for-update");
      fake.emit("update-available", {
        version: "0.2.0",
        releaseName: "Novel Studio v0.2.0",
        releaseNotes: "- 新增自动更新支持",
        releaseDate: "2026-12-05T10:00:00.000Z"
      });
    };

    fake.downloadImpl = async () => {
      fake.emit("download-progress", {
        percent: 50,
        transferred: 5_000_000,
        total: 10_000_000,
        bytesPerSecond: 2_500_000
      });
      fake.emit("update-downloaded", {
        version: "0.2.0",
        releaseName: "Novel Studio v0.2.0"
      });
    };

    const service = new AppUpdaterService({
      currentVersion: "0.1.0",
      isPackaged: true,
      platform: "win32",
      hasAppUpdateConfig: true,
      nativeUpdater: fake,
      onStateChange: (s) => events.push(s.status),
      prepareForInstallQuit: async () => {
        order.push("prepare");
      }
    });

    const origQuit = fake.quitAndInstall.bind(fake);
    fake.quitAndInstall = (s, f) => {
      order.push("quitAndInstall");
      origQuit(s, f);
    };

    const checked = await service.checkForUpdates();
    expect(checked.status).toBe("available");
    expect(checked.availableVersion).toBe("0.2.0");
    expect(fake.autoDownload).toBe(false);
    expect(fake.autoInstallOnAppQuit).toBe(true);
    expect(fake.autoRunAppAfterInstall).toBe(true);
    expect(fake.disableWebInstaller).toBe(true);

    const downloaded = await service.downloadUpdate();
    expect(downloaded.status).toBe("downloaded");
    expect(downloaded.downloadProgress?.percent).toBe(100);

    const installed = await service.installUpdate();
    expect(installed.started).toBe(true);
    expect(order).toEqual(["prepare", "quitAndInstall"]);
    expect(fake.quitAndInstallCalls).toEqual([{ isSilent: false, isForceRunAfter: true }]);
    expect(events).toContain("checking");
    expect(events).toContain("available");
    expect(events).toContain("downloading");
    expect(events).toContain("downloaded");
  });

  it("suppresses error banners on silent startup checks and reports errors on manual checks", async () => {
    const fake = new FakeNativeUpdater();
    fake.checkImpl = async () => {
      const err = new Error("net::ERR_INTERNET_DISCONNECTED");
      fake.emit("error", err);
      throw err;
    };

    const service = new AppUpdaterService({
      currentVersion: "0.1.0",
      isPackaged: true,
      platform: "win32",
      hasAppUpdateConfig: true,
      nativeUpdater: fake
    });

    const silentState = await service.checkForUpdates({ silent: true });
    expect(silentState.status).toBe("idle");
    expect(silentState.errorMessage).toBeUndefined();

    const manualState = await service.checkForUpdates({ silent: false });
    expect(manualState.status).toBe("error");
    expect(manualState.errorMessage).toContain("无法连接 GitHub");
  });

  it("checks GitHub Releases API in manual/dev mode and opens sanitized release URL", async () => {
    const openedUrls: string[] = [];
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        tag_name: "v0.3.0",
        name: "Novel Studio v0.3.0",
        body: "## 更新内容\n- 支持云端检查",
        published_at: "2026-12-10T00:00:00Z",
        html_url: "https://github.com/Huanzhi0526/NovelStudio/releases/tag/v0.3.0",
        draft: false,
        prerelease: false
      })
    })) as unknown as typeof fetch;

    const service = new AppUpdaterService({
      currentVersion: "0.1.0",
      isPackaged: true,
      platform: "darwin",
      hasAppUpdateConfig: true,
      fetchImpl: fetchMock,
      openExternalUrl: async (url) => {
        openedUrls.push(url);
      }
    });

    const state = await service.checkForUpdates();
    expect(state.supportMode).toBe("manual");
    expect(state.status).toBe("available");
    expect(state.availableVersion).toBe("0.3.0");
    expect(state.releaseUrl).toBe("https://github.com/Huanzhi0526/NovelStudio/releases/tag/v0.3.0");

    await service.downloadUpdate();
    expect(openedUrls).toEqual(["https://github.com/Huanzhi0526/NovelStudio/releases/tag/v0.3.0"]);
  });
});

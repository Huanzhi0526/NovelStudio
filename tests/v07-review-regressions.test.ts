import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  APP_LATEST_RELEASE_API_URL,
  APP_LATEST_RELEASE_DOWNLOAD_BASE_URL,
  APP_RELEASES_URL
} from "../src/shared/brand";
import { getChannelSafetyBadge } from "../src/shared/safety-tier";
import {
  AcpGenericDriver,
  resolveAcpAuthHint
} from "../src/main/agent/cli-drivers/acp-generic-driver";
import { CliRegistry } from "../src/main/agent/cli-drivers/cli-registry";
import { HarnessRegistry } from "../src/main/agent/harness-registry";
import {
  exportBookCardToMarkdown,
  MAX_DIRECT_EXPORT_MD_CHARS
} from "../src/main/book/card-store";
import { VaultBookAdapter } from "../src/main/book/vault-book-adapter";
import { scaffoldBookFolder } from "../src/main/book/workspace-scope";
import { stripConnectorOverviewBookScopesForPopout } from "../src/main/ipc/kb-connector-ipc";
import {
  resolveAuthorizedKbBookKey,
  stripKbOverviewBookScopesForPopout
} from "../src/main/ipc/kb-ipc";
import { KbConnectorStore } from "../src/main/reference/kb-connector-store";
import { KnowledgeBaseStore } from "../src/main/reference/kb-mount-manager";
import { AppUpdaterService } from "../src/main/updater/app-updater";
import { fetchWithSafeRedirects } from "../src/main/updater/update-source-resolver";
import { downloadVerifiedAsset } from "../src/main/updater/verified-asset-downloader";
import { AppSettingsStore } from "../src/main/workspace/app-settings-store";
import {
  createBookshelfBook,
  deleteBook,
  importLocalBookFolder,
  setPrimaryVaultFolder
} from "../src/main/workspace/bookshelf-catalog";
import { generateReleaseMeta } from "../scripts/generate-release-meta.mjs";

const tempDirs: string[] = [];

function makeTempDir(prefix = "ns-v07-reg-"): string {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), prefix));
  tempDirs.push(dir);
  return dir;
}

function sha512Base64(buf: Buffer): string {
  return createHash("sha512").update(buf).digest("base64");
}

function makeStreamResponse(chunks: Buffer[], status = 200): Response {
  const totalLen = chunks.reduce((sum, item) => sum + item.byteLength, 0);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(new Uint8Array(chunk));
      }
      controller.close();
    }
  });
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(totalLen > 0 ? { "content-length": String(totalLen) } : {}),
    body: stream
  } as unknown as Response;
}

function makeNodeCliBinary(binDir: string, name: string, jsBody: string): string {
  const isWin = process.platform === "win32";
  const scriptPath = join(binDir, `${name}.mjs`);
  writeFileSync(scriptPath, jsBody, "utf8");
  if (isWin) {
    const cmdPath = join(binDir, `${name}.cmd`);
    writeFileSync(
      cmdPath,
      `@echo off\r\nset "dp0=%~dp0"\r\n"${process.execPath}" "%dp0%\\${name}.mjs" %*\r\n`,
      "utf8"
    );
    return cmdPath;
  }
  const shPath = join(binDir, name);
  writeFileSync(shPath, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, "utf8");
  chmodSync(shPath, 0o755);
  return shPath;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("v0.7.0 Stage 2 Review Regressions", () => {
  describe("M1: Updater trust root, redirect SSRF/DNS & strict release-meta", () => {
    it("treats user customUpdateBaseUrl as mirror-unverified when authoritative GitHub fails and invalidates cached candidates on source change", async () => {
      const userDataDir = makeTempDir("ns-reg-m1-");
      const binary = Buffer.from("authentic-installer-v0.7.0");
      const hash512 = sha512Base64(binary);
      const manifest = {
        version: "0.7.0",
        tag: "v0.7.0",
        publishedAt: "2026-12-04T00:00:00.000Z",
        assets: {
          "win32-x64-nsis": {
            file: "Centaurea-0.7.0-win-x64.exe",
            size: binary.byteLength,
            sha512: hash512
          }
        }
      };

      // Case A: GitHub unreachable, only user custom URL responds -> mirror-unverified, blocks silent install
      const customOnlyFetch = vi.fn(async (url: string | URL | Request) => {
        const u = String(url);
        if (u === "https://custom.example.com/releases/release-meta.json") {
          return new Response(JSON.stringify(manifest), { status: 200 });
        }
        throw new Error("ETIMEDOUT github unreachable");
      }) as unknown as typeof fetch;

      const openedUrls: string[] = [];
      const customOnlySvc = new AppUpdaterService({
        currentVersion: "0.6.0",
        isPackaged: true,
        platform: "win32",
        arch: "x64",
        hasAppUpdateConfig: true,
        userDataDir,
        getSourcePreferences: () => ({
          updateChannelMode: "official-custom",
          customUpdateBaseUrl: "https://custom.example.com/releases"
        }),
        fetchImpl: customOnlyFetch,
        openExternalUrl: async (u) => {
          openedUrls.push(u);
        }
      });

      const checked = await customOnlySvc.checkForUpdates();
      expect(checked.status).toBe("available");
      expect(checked.trustLevel).toBe("mirror-unverified");
      expect(checked.releaseUrl).toBe(APP_RELEASES_URL);
      expect(checked.downloadUrl).toBe(APP_RELEASES_URL);
      await expect(customOnlySvc.downloadUpdate()).rejects.toThrow(/禁止应用内静默/);
      await expect(customOnlySvc.installUpdate()).rejects.toThrow(/禁止应用内静默安装/);
      const ext = await customOnlySvc.openDownloadUrl();
      expect(ext.url).toBe(APP_RELEASES_URL);
      expect(openedUrls).toEqual([APP_RELEASES_URL]);

      // Case B: Switching source preferences invalidates downloaded candidate & deletes stale file
      const authFetch = vi.fn(async (url: string | URL | Request) => {
        const u = String(url);
        if (u === `${APP_LATEST_RELEASE_DOWNLOAD_BASE_URL}/release-meta.json`) {
          return new Response(JSON.stringify(manifest), { status: 200 });
        }
        if (u.endsWith("/Centaurea-0.7.0-win-x64.exe")) {
          return makeStreamResponse([binary]);
        }
        return new Response("not found", { status: 404 });
      }) as unknown as typeof fetch;

      const svc = new AppUpdaterService({
        currentVersion: "0.6.0",
        isPackaged: true,
        platform: "win32",
        arch: "x64",
        hasAppUpdateConfig: true,
        userDataDir,
        getSourcePreferences: () => ({ updateChannelMode: "github-direct" }),
        fetchImpl: authFetch
      });

      await svc.checkForUpdates();
      await svc.downloadUpdate();
      const pendingPath = join(userDataDir, "pending-updates", "Centaurea-0.7.0-win-x64.exe");
      expect(existsSync(pendingPath)).toBe(true);

      const reset = svc.updateSourcePreferences({ updateChannelMode: "auto" });
      expect(reset.status).toBe("idle");
      expect(reset.availableVersion).toBeUndefined();
      expect(existsSync(pendingPath)).toBe(false);
      await expect(svc.installUpdate()).rejects.toThrow(/尚未下载完成/);
    });

    it("follows safe GitHub 302 redirects with signed query strings and blocks SSRF/private DNS redirects", async () => {
      const destDir = makeTempDir("ns-reg-redir-");
      const binary = Buffer.from("signed-github-redirect-installer-bytes");
      const hash512 = sha512Base64(binary);

      // 1. Valid 302 from github.com -> release-assets.githubusercontent.com with signed query params
      const safeRedirectFetch = vi.fn(async (url: string | URL | Request) => {
        const u = String(url);
        if (u.startsWith("https://github.com/")) {
          return {
            ok: false,
            status: 302,
            headers: new Headers({
              location:
                "https://release-assets.githubusercontent.com/github-production-release-asset/123/Centaurea.exe?X-Amz-Signature=deadbeef"
            }),
            body: null
          } as unknown as Response;
        }
        if (u.startsWith("https://release-assets.githubusercontent.com/")) {
          return makeStreamResponse([binary]);
        }
        return new Response("not found", { status: 404 });
      }) as unknown as typeof fetch;

      const dl = await downloadVerifiedAsset({
        candidates: [
          {
            url: `${APP_RELEASES_URL}/download/v0.7.0/Centaurea-0.7.0-win-x64.exe`,
            label: "GitHub 官方源"
          }
        ],
        destDir,
        fileName: "Centaurea-0.7.0-win-x64.exe",
        expectedSize: binary.byteLength,
        expectedSha512: hash512,
        fetchImpl: safeRedirectFetch,
        verifyDns: true,
        lookupImpl: async () => [{ address: "140.82.113.4", family: 4 }]
      });
      expect(dl.size).toBe(binary.byteLength);

      // 2. Blocks 302 redirect to loopback/metadata IP
      const ssrfRedirectFetch = vi.fn(async () => ({
        ok: false,
        status: 302,
        headers: new Headers({ location: "https://169.254.169.254/latest/meta-data" }),
        body: null
      })) as unknown as typeof fetch;

      await expect(
        fetchWithSafeRedirects("https://mirror.example.com/release-meta.json", {
          fetchImpl: ssrfRedirectFetch,
          allowQueryOnRedirect: true
        })
      ).rejects.toThrow(/内网|局域网|回环/);

      // 3. Blocks authoritative request redirecting to non-official host
      const evilHostRedirectFetch = vi.fn(async () => ({
        ok: false,
        status: 302,
        headers: new Headers({ location: "https://evil.example.com/release-meta.json" }),
        body: null
      })) as unknown as typeof fetch;

      await expect(
        fetchWithSafeRedirects(`${APP_LATEST_RELEASE_DOWNLOAD_BASE_URL}/release-meta.json`, {
          fetchImpl: evilHostRedirectFetch,
          authoritativeOnly: true,
          allowQueryOnRedirect: true
        })
      ).rejects.toThrow(/非官方主机/);

      // 4. Blocks DNS rebinding resolving public hostname to private IP
      await expect(
        fetchWithSafeRedirects("https://rebind.example.com/release-meta.json", {
          fetchImpl: safeRedirectFetch,
          verifyDns: true,
          lookupImpl: async () => [{ address: "10.0.0.8", family: 4 }]
        })
      ).rejects.toThrow(/私网或保留地址/);
    });

    it("continues scanning authoritative latest.yml when release-meta lacks platform asset and never invokes uninitialized native updater", async () => {
      const userDataDir = makeTempDir("ns-reg-fallback-");
      const binary = Buffer.from("win-latest-yml-installer");
      const hash512 = sha512Base64(binary);

      // release-meta has no win32 asset, but latest.yml has valid win32 SHA-512
      const partialMetaFetch = vi.fn(async (url: string | URL | Request) => {
        const u = String(url);
        if (u === `${APP_LATEST_RELEASE_DOWNLOAD_BASE_URL}/release-meta.json`) {
          return new Response(
            JSON.stringify({
              version: "0.7.0",
              tag: "v0.7.0",
              releaseNotes: "## Release notes from meta",
              assets: {}
            }),
            { status: 200 }
          );
        }
        if (u === `${APP_LATEST_RELEASE_DOWNLOAD_BASE_URL}/latest.yml`) {
          return new Response(
            [
              "version: 0.7.0",
              "files:",
              "  - url: Centaurea-0.7.0-win-x64.exe",
              `    sha512: ${hash512}`,
              `    size: ${binary.byteLength}`
            ].join("\n"),
            { status: 200 }
          );
        }
        if (u.endsWith("/Centaurea-0.7.0-win-x64.exe")) {
          return makeStreamResponse([binary]);
        }
        return new Response("not found", { status: 404 });
      }) as unknown as typeof fetch;

      const svc1 = new AppUpdaterService({
        currentVersion: "0.6.0",
        isPackaged: true,
        platform: "win32",
        arch: "x64",
        hasAppUpdateConfig: true,
        userDataDir,
        getSourcePreferences: () => ({ updateChannelMode: "github-direct" }),
        fetchImpl: partialMetaFetch
      });

      const checked1 = await svc1.checkForUpdates();
      expect(checked1.status).toBe("available");
      expect(checked1.releaseNotes).toContain("Release notes from meta");
      const dl1 = await svc1.downloadUpdate();
      expect(dl1.status).toBe("downloaded");

      // Only GitHub Releases API responds (no SHA-512) -> refuses doomed electron-updater.downloadUpdate()
      const nativeDownloadSpy = vi.fn(async () => {});
      const apiOnlyFetch = vi.fn(async (url: string | URL | Request) => {
        if (String(url) === APP_LATEST_RELEASE_API_URL) {
          return new Response(
            JSON.stringify({ tag_name: "v0.7.0", name: "v0.7.0", body: "notes" }),
            { status: 200 }
          );
        }
        return new Response("not found", { status: 404 });
      }) as unknown as typeof fetch;

      const svc2 = new AppUpdaterService({
        currentVersion: "0.6.0",
        isPackaged: true,
        platform: "win32",
        arch: "x64",
        hasAppUpdateConfig: true,
        userDataDir,
        getSourcePreferences: () => ({ updateChannelMode: "github-direct" }),
        fetchImpl: apiOnlyFetch,
        nativeUpdater: {
          autoDownload: false,
          autoInstallOnAppQuit: true,
          on: () => {},
          checkForUpdates: async () => {},
          downloadUpdate: nativeDownloadSpy,
          quitAndInstall: () => {}
        }
      });

      const checked2 = await svc2.checkForUpdates();
      expect(checked2.status).toBe("available");
      const dl2 = await svc2.downloadUpdate();
      expect(dl2.status).toBe("error");
      expect(dl2.errorMessage).toMatch(/SHA-512/);
      expect(nativeDownloadSpy).not.toHaveBeenCalled();
    });

    it("enforces all 5 artifacts and latest*.yml cross-checks in generate-release-meta --strict", async () => {
      const rootDir = makeTempDir("ns-reg-strict-");
      const distDir = join(rootDir, "dist-artifacts");
      mkdirSync(distDir, { recursive: true });
      writeFileSync(join(rootDir, "package.json"), JSON.stringify({ version: "0.7.0" }), "utf8");

      const winBuf = Buffer.from("win-exe");
      const appImgBuf = Buffer.from("linux-appimage");
      const debBuf = Buffer.from("linux-deb");
      const macArmBuf = Buffer.from("mac-arm64");
      const macX64Buf = Buffer.from("mac-x64");

      writeFileSync(join(distDir, "Centaurea-0.7.0-win-x64.exe"), winBuf);
      writeFileSync(join(distDir, "Centaurea-0.7.0-win-x64.exe.blockmap"), Buffer.from("win-blockmap"));
      writeFileSync(join(distDir, "Centaurea-0.7.0-linux-x64.AppImage"), appImgBuf);
      writeFileSync(join(distDir, "Centaurea-0.7.0-linux-x64.deb"), debBuf);
      writeFileSync(join(distDir, "Centaurea-0.7.0-mac-arm64.dmg"), macArmBuf);

      // Missing darwin-x64-dmg -> strict fails
      await expect(
        generateReleaseMeta({ projectRoot: rootDir, dir: distDir, strict: true })
      ).rejects.toThrow(/darwin-x64-dmg/);

      writeFileSync(join(distDir, "Centaurea-0.7.0-mac-x64.dmg"), macX64Buf);

      // Missing latest.yml -> strict fails
      await expect(
        generateReleaseMeta({ projectRoot: rootDir, dir: distDir, strict: true })
      ).rejects.toThrow(/latest\.yml/);

      writeFileSync(
        join(distDir, "latest.yml"),
        [
          "version: 0.7.0",
          "files:",
          "  - url: Centaurea-0.7.0-win-x64.exe",
          `    sha512: ${sha512Base64(Buffer.from("wrong-hash"))}`,
          `    size: ${winBuf.byteLength}`
        ].join("\n"),
        "utf8"
      );
      writeFileSync(
        join(distDir, "latest-linux.yml"),
        [
          "version: 0.7.0",
          "files:",
          "  - url: Centaurea-0.7.0-linux-x64.AppImage",
          `    sha512: ${sha512Base64(appImgBuf)}`,
          `    size: ${appImgBuf.byteLength}`
        ].join("\n"),
        "utf8"
      );

      // Mismatched sha512 in latest.yml -> strict fails
      await expect(
        generateReleaseMeta({ projectRoot: rootDir, dir: distDir, strict: true })
      ).rejects.toThrow(/sha512 mismatch/);

      // Fix latest.yml -> strict passes
      writeFileSync(
        join(distDir, "latest.yml"),
        [
          "version: 0.7.0",
          "files:",
          "  - url: Centaurea-0.7.0-win-x64.exe",
          `    sha512: ${sha512Base64(winBuf)}`,
          `    size: ${winBuf.byteLength}`
        ].join("\n"),
        "utf8"
      );

      const meta = await generateReleaseMeta({ projectRoot: rootDir, dir: distDir, strict: true });
      expect(Object.keys(meta.assets).sort()).toEqual([
        "darwin-arm64-dmg",
        "darwin-x64-dmg",
        "linux-x64-appimage",
        "linux-x64-deb",
        "win32-x64-nsis"
      ]);
    });
  });

  describe("M2: Exclusive card export, origin-only rebind & full direct export budget", () => {
    it("exports >100k multi-card markdown without silent truncation, rejects >500k explicitly, uses wx conflict suffixing, and preserves concurrent edits on bindOrigin", () => {
      const root = makeTempDir("ns-reg-m2-");
      const bookRoot = join(root, "测试书");
      scaffoldBookFolder(bookRoot, "测试书");
      const adapter = new VaultBookAdapter({ bookRoot });

      // 1. Direct multi-card export >100k chars is NOT silently truncated
      const longBody = "剧情".repeat(75_000); // 150,000 chars
      const longRes = exportBookCardToMarkdown(adapter, {
        title: "第一卷全览",
        content: longBody,
        targetDir: "大纲"
      });
      const exportedText = readFileSync(join(bookRoot, longRes.relPath), "utf8");
      expect(exportedText).toContain(longBody);

      // 2. Exceeding MAX_DIRECT_EXPORT_MD_CHARS throws explicit error instead of truncating
      expect(() =>
        exportBookCardToMarkdown(adapter, {
          title: "超大导出",
          content: "字".repeat(MAX_DIRECT_EXPORT_MD_CHARS + 10),
          targetDir: "大纲"
        })
      ).toThrow(/超过/);

      // 3. Exclusive creation never overwrites existing file (creates "(2).md")
      const dupRes = exportBookCardToMarkdown(adapter, {
        title: "第一卷全览",
        content: "第二份内容",
        targetDir: "大纲"
      });
      expect(dupRes.relPath).toBe("大纲/第一卷全览 (2).md");

      // 4. bindOrigin updates ONLY origin, preserving newer title/content stored in cards.json
      const created = adapter.upsertCard({
        title: "最新精修标题",
        content: "最新精修正文内容",
        color: "blue",
        tags: ["主线"]
      });
      const boundRes = exportBookCardToMarkdown(adapter, {
        cardId: created.card.id,
        title: "旧草稿标题",
        content: "旧草稿正文",
        targetDir: "设定",
        bindOrigin: true
      });
      expect(boundRes.relPath).toBe("设定/旧草稿标题.md");
      expect(boundRes.card?.origin).toEqual({ kind: "doc-whole", relPath: "设定/旧草稿标题.md" });
      expect(boundRes.card?.title).toBe("最新精修标题");
      expect(boundRes.card?.content).toBe("最新精修正文内容");
    });
  });

  describe("M3: Bookshelf delete title guard, protected dirs & popout KB isolation", () => {
    it("enforces main-process title confirmation for non-empty books and blocks protected ancestor directories", async () => {
      const root = makeTempDir("ns-reg-m3-");
      const userDataDir = join(root, "user-data");
      const vaultDir = join(root, "主书库");
      mkdirSync(userDataDir, { recursive: true });
      mkdirSync(vaultDir, { recursive: true });

      const settingsStore = new AppSettingsStore({
        settingsPath: join(userDataDir, "settings.json")
      });
      setPrimaryVaultFolder(settingsStore, vaultDir);
      const book = createBookshelfBook(settingsStore, { title: "星海远征" });
      writeFileSync(join(book.bookRoot, "正文", "第01章.md"), "这是已有正文内容的章节。", "utf8");

      const trashed: string[] = [];
      const mockTrash = async (p: string) => {
        trashed.push(p);
        rmSync(p, { recursive: true, force: true });
      };

      // Omitting or mismatching expectedTitle fails when requireTitleConfirmation is true
      await expect(
        deleteBook(settingsStore, book.bookRoot, mockTrash, { requireTitleConfirmation: true })
      ).rejects.toThrow(/TITLE_CONFIRMATION_MISMATCH|必须输入完整书名/);
      await expect(
        deleteBook(settingsStore, book.bookRoot, mockTrash, {
          requireTitleConfirmation: true,
          expectedTitle: "错误书名"
        })
      ).rejects.toThrow(/TITLE_CONFIRMATION_MISMATCH|必须输入完整书名/);
      expect(trashed).toEqual([]);

      // Matching expectedTitle succeeds
      const okRes = await deleteBook(settingsStore, book.bookRoot, mockTrash, {
        requireTitleConfirmation: true,
        expectedTitle: "星海远征"
      });
      expect(okRes.deleted).toBe(true);
      expect(trashed).toEqual([book.bookRoot]);

      // Protected directory check: standalone book that is ancestor of settingsPath is rejected
      const badBook = join(root, "ancestor-book");
      const nestedSettingsDir = join(badBook, "app-data");
      mkdirSync(join(badBook, "正文"), { recursive: true });
      mkdirSync(nestedSettingsDir, { recursive: true });
      const nestedStore = new AppSettingsStore({
        settingsPath: join(nestedSettingsDir, "settings.json")
      });
      importLocalBookFolder(nestedStore, badBook);
      await expect(deleteBook(nestedStore, badBook, mockTrash)).rejects.toThrow(
        /FORBIDDEN_BOOK_DELETE|应用配置数据目录/
      );
    });

    it("locks popout KB requests to boundBookRoot and strips bookScopes from non-main overview", async () => {
      const root = makeTempDir("ns-reg-kb-popout-");
      const vault = join(root, "vault");
      const bookA = join(vault, "书A");
      const bookB = join(vault, "书B");
      const kbDir = join(root, "kb-dir");
      mkdirSync(join(bookA, "正文"), { recursive: true });
      mkdirSync(join(bookB, "正文"), { recursive: true });
      mkdirSync(kbDir, { recursive: true });
      writeFileSync(join(kbDir, "lore.md"), "# 设定\n内容", "utf8");

      const canonicalBookA = realpathSync(bookA);

      // Bound popout defaults null/"__global__" to bookA and rejects sibling bookB
      expect(
        resolveAuthorizedKbBookKey(() => vault, null, { boundBookRoot: bookA })
      ).toBe(canonicalBookA);
      expect(
        resolveAuthorizedKbBookKey(() => vault, "__global__", { boundBookRoot: bookA })
      ).toBe(canonicalBookA);
      expect(() =>
        resolveAuthorizedKbBookKey(() => vault, bookB, { boundBookRoot: bookA })
      ).toThrow(/副窗口仅允许访问所属作品/);

      const kbStore = new KnowledgeBaseStore({
        dbPath: join(root, "kb.sqlite"),
        enableWatch: false
      });
      const connStore = new KbConnectorStore({ userDataDir: join(root, "ud") });
      try {
        const m = await kbStore.addMount({ rootPath: kbDir, name: "设定库" });
        kbStore.updateMountScope({ mountId: m.id, bookKey: bookA, bookEnabled: true });
        kbStore.updateMountScope({ mountId: m.id, bookKey: bookB, bookEnabled: false });

        const rawOverview = kbStore.getOverview(bookA);
        expect(Object.keys(rawOverview.mounts[0].bookScopes).length).toBeGreaterThanOrEqual(2);
        const stripped = stripKbOverviewBookScopesForPopout(rawOverview);
        expect(stripped.mounts[0].bookScopes).toEqual({});
        expect(stripped.mounts[0].effectiveEnabled).toBe(true);
        expect(stripped.mounts[0].currentBookOverride).toBe(true);

        const c = connStore.addConnector({
          name: "本地连接",
          kind: "local-data",
          rootPath: kbDir
        });
        connStore.updateConnectorScope({ id: c.id, bookKey: bookA, bookEnabled: true });
        const rawConnOverview = connStore.getOverview(bookA);
        const strippedConn = stripConnectorOverviewBookScopesForPopout(rawConnOverview);
        expect(strippedConn.connectors[0].bookScopes).toEqual({});
        expect(strippedConn.connectors[0].effectiveEnabled).toBe(true);
      } finally {
        await kbStore.dispose();
      }
    });
  });

  describe("M4: CodeBuddy/Qoder safety tier, strict env overrides & expansion permission rejection", () => {
    it("classifies codebuddy & qoder as external-cli, enforces strict env override without fallback, and formats qoder auth hint by detected binary", () => {
      expect(getChannelSafetyBadge({ kind: "external-cli", cliInstanceId: "codebuddy" }).tier).toBe(
        "external-cli"
      );
      expect(getChannelSafetyBadge({ kind: "external-cli", cliInstanceId: "qoder" }).tier).toBe(
        "external-cli"
      );

      expect(resolveAcpAuthHint("qoder", "fallback", "/usr/local/bin/qoder")).toContain("qoder 登录");
      expect(resolveAcpAuthHint("qoder", "fallback", "/usr/local/bin/qodercli")).toContain(
        "qodercli 登录"
      );

      const dir = makeTempDir("ns-reg-m4-override-");
      const binDir = join(dir, "bin");
      mkdirSync(binDir, { recursive: true });
      makeNodeCliBinary(binDir, "codebuddy", "process.exit(0);");
      makeNodeCliBinary(binDir, "qodercli", "process.exit(0);");

      const store = new AppSettingsStore({ settingsPath: join(dir, "settings.json") });
      const badEnv = {
        PATH: binDir,
        HOME: dir,
        NOVEL_STUDIO_CODEBUDDY_BIN: join(dir, "nonexistent-cb"),
        NOVEL_STUDIO_QODER_BIN: join(dir, "nonexistent-qd")
      };

      const cliRegistry = new CliRegistry({ settingsStore: store, env: badEnv });
      const cb = cliRegistry.getInstance("codebuddy", true);
      const qd = cliRegistry.getInstance("qoder", true);
      expect(cb?.available).toBe(false);
      expect(cb?.commandPath).toBeNull();
      expect(cb?.probe.message).toContain("NOVEL_STUDIO_CODEBUDDY_BIN");
      expect(qd?.available).toBe(false);
      expect(qd?.commandPath).toBeNull();
      expect(qd?.probe.message).toContain("NOVEL_STUDIO_QODER_BIN");

      const harnessRegistry = new HarnessRegistry({ userDataDir: join(dir, "ud"), env: badEnv });
      const detected = harnessRegistry.detectAll(true);
      expect(detected.find((h) => h.id === "codebuddy")?.available).toBe(false);
      expect(detected.find((h) => h.id === "qoder")?.available).toBe(false);
    });

    it("rejects all permission requests during AcpGenericDriver.runExpansion via reject_always/reject_once", async () => {
      const dir = makeTempDir("ns-reg-m4-exp-");
      const binDir = join(dir, "bin");
      mkdirSync(binDir, { recursive: true });

      const permProbeScript = `
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
let pendingPromptId = null;
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === "session/new") {
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s-exp" } });
  } else if (msg.method === "session/prompt") {
    pendingPromptId = msg.id;
    send({
      jsonrpc: "2.0",
      id: "perm-1",
      method: "session/request_permission",
      params: {
        sessionId: "s-exp",
        toolCall: { toolCallId: "tc-1", kind: "write", title: "Write chapter" },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "deny", name: "Deny", kind: "reject_once" }
        ]
      }
    });
  } else if (msg.id === "perm-1" && pendingPromptId !== null) {
    const decision = msg.result?.outcome?.optionId || msg.result?.outcome?.outcome || "unknown";
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "s-exp",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "PERM_DECISION=" + decision }
        }
      }
    });
    send({ jsonrpc: "2.0", id: pendingPromptId, result: { stopReason: "end_turn" } });
  }
});
`;
      makeNodeCliBinary(binDir, "codebuddy", permProbeScript);

      const store = new AppSettingsStore({ settingsPath: join(dir, "settings.json") });
      const registry = new CliRegistry({ settingsStore: store, env: { PATH: binDir, HOME: dir } });
      const inst = registry.getInstance("codebuddy", true)!;
      const driver = registry.getDriverForInstance("codebuddy") as AcpGenericDriver;

      const res = await driver.runExpansion({
        instance: inst,
        modelId: "__cli_default__",
        systemPrompt: "sys",
        userPayloadJson: "{}",
        scratchCwd: join(dir, "scratch"),
        signal: new AbortController().signal,
        onChunk: () => {}
      });
      expect(res.text).toBe("PERM_DECISION=deny");
    });
  });
});

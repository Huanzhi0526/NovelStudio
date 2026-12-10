import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync, gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isManuscriptWriteChannelIsolated } from "../src/main/agent/assistant-cli-turn";
import { AssistantModeStore } from "../src/main/agent/assistant-mode-store";
import { parseWindowsCmdShimTarget } from "../src/main/agent/cli-drivers/binary-discovery";
import { readCodeBuddyCustomModels } from "../src/main/agent/cli-drivers/codebuddy-driver";
import * as sessionRecordHelpers from "../src/main/agent/session-record-helpers";
import { loadVerifiedCheckpointsFile, writeSignedCheckpointsFile } from "../src/main/agent/session-record-helpers";
import { AssistantSessionStore } from "../src/main/agent/session-store";
import { SkillsManager } from "../src/main/agent/skills-manager";
import {
  reconcilePendingCheckpointsOnDisk,
  recoverInterruptedUndoJournal,
  writeSealedUndoJournal
} from "../src/main/agent/undo-journal";
import { VaultBookAdapter } from "../src/main/book/vault-book-adapter";
import { AppUpdaterService, type NativeAutoUpdaterLike } from "../src/main/updater/app-updater";
import { runDifferentialWithFallbackFlow } from "../src/main/updater/differential-updater";
import { generateReleaseMeta } from "../scripts/generate-release-meta.mjs";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), prefix));
  tempDirs.push(dir);
  return dir;
}

function sha512Base64(buf: Buffer): string {
  return createHash("sha512").update(buf).digest("base64");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("v0.9.0 GPT Sol security review regressions (P0 / P1 / P2)", () => {
  it("P0-1: keeps CodeBuddy out of isolated manuscript-write channels", () => {
    expect(isManuscriptWriteChannelIsolated({ kind: "external-cli", cliInstanceId: "codebuddy", modelId: "default" })).toBe(false);
    expect(isManuscriptWriteChannelIsolated({ kind: "builtin-pi", providerId: "openai", modelId: "gpt-4o" })).toBe(true);
    expect(isManuscriptWriteChannelIsolated({ kind: "external-cli", cliInstanceId: "claude", modelId: "default" })).toBe(true);
    expect(isManuscriptWriteChannelIsolated({ kind: "external-cli", cliInstanceId: "codex", modelId: "default" })).toBe(true);
  });

  it("P0-2: gates stale native update-downloaded events across source changes and reverifies artifact after quit approval", async () => {
    class StaleNativeUpdater extends EventEmitter implements NativeAutoUpdaterLike {
      autoDownload = false;
      autoInstallOnAppQuit = false;
      logger = null;
      quitCalled = false;
      async checkForUpdates() {
        this.emit("update-available", { version: "0.9.0" });
        return { updateInfo: { version: "0.9.0" } };
      }
      async downloadUpdate() {
        return [];
      }
      quitAndInstall() {
        this.quitCalled = true;
      }
    }

    const fakeNative = new StaleNativeUpdater();
    const svc = new AppUpdaterService({
      currentVersion: "0.8.0",
      isPackaged: true,
      platform: "win32",
      arch: "x64",
      hasAppUpdateConfig: true,
      nativeUpdater: fakeNative
    });

    await svc.checkForUpdates();
    expect(svc.getState().status).toBe("available");

    // Switching source invalidates activeNativeOpEpoch; stray native update-downloaded must be ignored!
    svc.updateSourcePreferences({ updateChannelMode: "github-direct" });
    fakeNative.emit("update-downloaded", { version: "0.9.0" });
    expect(svc.getState().status).toBe("idle");

    // Post-quit-approval TOCTOU check: tampering installer during prepareForInstallQuit must abort install!
    const userDataDir = makeTempDir("ns-toctou-");
    const payload = Buffer.from("authentic-installer-bytes");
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
      if (String(url).endsWith("/release-meta.json")) {
        return new Response(JSON.stringify(manifest), { status: 200 });
      }
      return new Response(payload, { status: 200, headers: { "content-length": String(payload.byteLength) } });
    }) as unknown as typeof fetch;

    const launchSpy = vi.fn();
    const svc2 = new AppUpdaterService({
      currentVersion: "0.8.0",
      isPackaged: true,
      platform: "win32",
      arch: "x64",
      hasAppUpdateConfig: true,
      userDataDir,
      fetchImpl: fetchMock,
      prepareForInstallQuit: async () => {
        // Tamper installer on disk while quit dialog is open
        writeFileSync(join(userDataDir, "pending-updates", "Centaurea-0.9.0-win-x64.exe"), "tampered-installer-bytes!");
        return true;
      },
      launchVerifiedInstaller: launchSpy
    });
    await svc2.checkForUpdates();
    await svc2.downloadUpdate();
    await expect(svc2.installUpdate()).rejects.toThrow(/SHA-512/);
    expect(launchSpy).not.toHaveBeenCalled();
  });

  it("P1-1 & P1-2: aborts rename before mutating disk if board.json is corrupt, and prevents material symlink redirection into 正文/", () => {
    const bookRoot = makeTempDir("ns-rename-sec-");
    mkdirSync(join(bookRoot, "人物"), { recursive: true });
    mkdirSync(join(bookRoot, "设定"), { recursive: true });
    mkdirSync(join(bookRoot, "正文"), { recursive: true });
    mkdirSync(join(bookRoot, ".novel-studio"), { recursive: true });
    writeFileSync(join(bookRoot, "人物", "主角.md"), "# 主角\n", "utf8");
    writeFileSync(join(bookRoot, ".novel-studio", "board.json"), "{ invalid json", "utf8");

    const adapter = new VaultBookAdapter({ bookRoot });
    // Corrupt board.json must throw in Phase 1 BEFORE primary file is renamed
    expect(() => adapter.renameBookFile("人物/主角.md", "林渊")).toThrow();
    expect(existsSync(join(bookRoot, "人物", "主角.md"))).toBe(true);
    expect(existsSync(join(bookRoot, "人物", "林渊.md"))).toBe(false);

    // Fix board.json and test symlink inside 设定/ pointing to 正文/01.md
    rmSync(join(bookRoot, ".novel-studio", "board.json"));
    writeFileSync(join(bookRoot, "正文", "01.md"), "引用 [[主角]]\n", "utf8");
    symlinkSync(join(bookRoot, "正文", "01.md"), join(bookRoot, "设定", "leak.md"));
    const snap = adapter.renameBookFile("人物/主角.md", "林渊");
    expect(snap.relPath).toBe("人物/林渊.md");
    // 正文/01.md must stay untouched!
    expect(readFileSync(join(bookRoot, "正文", "01.md"), "utf8")).toBe("引用 [[主角]]\n");
  });

  it("P1-3 & P1-4: rejects tampered isolated ledger wholesale, excludes rename/relatedFiles from unsigned legacy migration, and includes relatedFiles in undo dependency chain", () => {
    const root = makeTempDir("ns-hmac-undo-");
    const bookRoot = join(root, "book");
    const sessionDir = join(root, "session");
    const isoDir = join(root, "isolated");
    mkdirSync(join(bookRoot, "人物"), { recursive: true });
    mkdirSync(join(bookRoot, "设定"), { recursive: true });
    mkdirSync(sessionDir, { recursive: true });
    mkdirSync(isoDir, { recursive: true });

    const key = Buffer.alloc(32, 0xab);
    const isoFile = join(isoDir, "checkpoints.json");
    writeSignedCheckpointsFile(
      isoFile,
      [
        {
          changeId: "c1",
          threadId: "t-1",
          bookRoot,
          origin: "controlled-tool",
          opKind: "rename",
          relPath: "人物/新名.md",
          renamedFrom: "人物/旧名.md",
          existedBefore: true,
          beforeContent: "a",
          afterContent: "a",
          relatedFiles: [
            { relPath: "设定/世界.md", existedBefore: true, beforeContent: "[[旧名]]", afterContent: "[[新名]]" }
          ],
          addedLines: 1,
          removedLines: 1,
          diffLines: [],
          undone: false,
          summary: "rename",
          createdAt: new Date().toISOString()
        }
      ],
      bookRoot,
      key
    );

    // Tamper the isolated file HMAC -> MUST reject wholesale (0 items, not sanitized!)
    const rawJson = JSON.parse(readFileSync(isoFile, "utf8")) as Record<string, unknown>;
    rawJson.hmac = "0".repeat(64);
    writeFileSync(isoFile, JSON.stringify(rawJson), "utf8");
    const loadedTampered = loadVerifiedCheckpointsFile({
      filePath: isoFile,
      expectedBookRoot: bookRoot,
      fromIsolatedLedger: true,
      integrityKey: key,
      maxItems: 60
    });
    expect(loadedTampered.items).toEqual([]);

    // Unsigned legacy file with rename/relatedFiles must be rejected during legacy import
    const legacyFile = join(sessionDir, "checkpoints.json");
    writeFileSync(legacyFile, JSON.stringify({ version: 1, items: rawJson.items }), "utf8");
    const loadedLegacy = loadVerifiedCheckpointsFile({
      filePath: legacyFile,
      expectedBookRoot: bookRoot,
      fromIsolatedLedger: false,
      integrityKey: key,
      maxItems: 60
    });
    expect(loadedLegacy.items).toEqual([]);

    // Undo dependency chain includes later edits to relatedFiles
    writeFileSync(join(bookRoot, "人物", "旧名.md"), "# 旧名\n", "utf8");
    writeFileSync(join(bookRoot, "设定", "世界.md"), "主角是 [[旧名]]\n", "utf8");
    const adapter = new VaultBookAdapter({ bookRoot });
    const store = new AssistantSessionStore(sessionDir, { checkpointsDir: join(root, "iso2"), bookRoot, integrityKey: key });
    const renameSnap = adapter.renameBookFile("人物/旧名.md", "新名");
    const r1 = store.recordCheckpoint(renameSnap, "重命名");
    const editRelatedSnap = adapter.writeMaterialFile("设定/世界.md", "主角是 [[新名]]，补充设定\n");
    store.recordCheckpoint(editRelatedSnap, "编辑关联设定");

    expect(store.countLaterActiveChanges(r1.fileChange.changeId)).toBe(1);
    expect(() => store.undoCheckpoint(r1.fileChange.changeId, false, adapter)).toThrow(/还有 1 次修改/);
    const undone = store.undoCheckpoint(r1.fileChange.changeId, true, adapter);
    expect(undone.undoneIds).toHaveLength(2);
    expect(existsSync(join(bookRoot, "人物", "旧名.md"))).toBe(true);
    expect(readFileSync(join(bookRoot, "设定", "世界.md"), "utf8")).toBe("主角是 [[旧名]]\n");
  });

  it("P1-5: enforces uniform shimDir containment, no-symlink, and exact Node shebang across all Windows .cmd branches", () => {
    const outer = makeTempDir("ns-shim-sec-");
    const shimDir = join(outer, "bin");
    mkdirSync(join(shimDir, "pkg"), { recursive: true });
    writeFileSync(join(outer, "escaped.js"), "console.log('escape');\n", "utf8");
    writeFileSync(join(outer, "escaped.exe"), "MZ", "utf8");

    // .js escape via .. must be rejected
    const jsEscapeCmd = join(shimDir, "bad-js.cmd");
    writeFileSync(jsEscapeCmd, `"%~dp0\\..\\escaped.js" %*\r\n`, "utf8");
    expect(parseWindowsCmdShimTarget(jsEscapeCmd)).toBeNull();

    // .exe escape via .. must be rejected
    const exeEscapeCmd = join(shimDir, "bad-exe.cmd");
    writeFileSync(exeEscapeCmd, `"%~dp0\\..\\escaped.exe" %*\r\n`, "utf8");
    expect(parseWindowsCmdShimTarget(exeEscapeCmd)).toBeNull();

    // Symlink inside shimDir must be rejected even if pointing inside shimDir
    writeFileSync(join(shimDir, "pkg", "real-cli"), "#!/usr/bin/env node\nconsole.log(1);\n", "utf8");
    symlinkSync(join(shimDir, "pkg", "real-cli"), join(shimDir, "pkg", "sym-cli"));
    const symCmd = join(shimDir, "sym.cmd");
    writeFileSync(symCmd, `"%~dp0\\pkg\\sym-cli" %*\r\n`, "utf8");
    expect(parseWindowsCmdShimTarget(symCmd)).toBeNull();

    // Fake shebang `#!/bin/sh # node` must be rejected
    writeFileSync(join(shimDir, "pkg", "fake-sh"), "#!/bin/sh # node\necho hi\n", "utf8");
    const fakeShCmd = join(shimDir, "fake.cmd");
    writeFileSync(fakeShCmd, `"%~dp0\\pkg\\fake-sh" %*\r\n`, "utf8");
    expect(parseWindowsCmdShimTarget(fakeShCmd)).toBeNull();

    // Legitimate contained extensionless Node script passes and returns realpath
    const goodCmd = join(shimDir, "good.cmd");
    writeFileSync(goodCmd, `REM comment\r\n"%~dp0\\pkg\\real-cli" %*\r\n`, "utf8");
    expect(parseWindowsCmdShimTarget(goodCmd)).toBe(join(shimDir, "pkg", "real-cli"));
  });

  it("P1-7: in auto mode lets stale primary yield to newer GitHub manifest and download verified asset from GitHub", async () => {
    const userDataDir = makeTempDir("ns-off-cust-");
    const payload = Buffer.from("github-v090-installer");
    const staleManifest = {
      version: "0.8.0",
      tag: "v0.8.0",
      publishedAt: "2026-12-01T00:00:00.000Z",
      assets: {}
    };
    const newerGithubManifest = {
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
      const u = String(url);
      if (u.startsWith("https://huanzhi.me/") && u.endsWith("/release-meta.json")) {
        return new Response(JSON.stringify(staleManifest), { status: 200 });
      }
      if (u.startsWith("https://github.com/") && u.endsWith("/release-meta.json")) {
        return new Response(JSON.stringify(newerGithubManifest), { status: 200 });
      }
      if (u.startsWith("https://github.com/") && u.endsWith("/Centaurea-0.9.0-win-x64.exe")) {
        return new Response(payload, { status: 200, headers: { "content-length": String(payload.byteLength) } });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;

    const svc = new AppUpdaterService({
      currentVersion: "0.8.0",
      isPackaged: true,
      platform: "win32",
      arch: "x64",
      hasAppUpdateConfig: true,
      userDataDir,
      getSourcePreferences: () => ({ updateChannelMode: "auto" }),
      fetchImpl: fetchMock
    });

    const checked = await svc.checkForUpdates();
    expect(checked.status).toBe("available");
    expect(checked.availableVersion).toBe("0.9.0");
    expect(checked.activeSourceLabel).toBe("GitHub 官方源");

    const downloaded = await svc.downloadUpdate();
    expect(downloaded.status).toBe("downloaded");
    expect(downloaded.activeSourceLabel).toBe("GitHub 官方源");
  });

  it("P2-3, P2-4 & P2-5: rejects symlink CodeBuddy models.json, recovers interrupted skill migration & preserves post-v2 edits on corrupt config, and preserves custom modes on mode-migration write failure", () => {
    // P2-3: CodeBuddy models.json symlink rejected
    const fakeHome = makeTempDir("ns-cb-sym-");
    const externalFile = join(fakeHome, "real-models.json");
    writeFileSync(externalFile, JSON.stringify([{ id: "secret-model", name: "Secret" }]), "utf8");
    mkdirSync(join(fakeHome, ".codebuddy"), { recursive: true });
    symlinkSync(externalFile, join(fakeHome, ".codebuddy", "models.json"));
    expect(readCodeBuddyCustomModels({ HOME: fakeHome })).toEqual([]);

    // P2-4: Corrupt skills-config.json does NOT silently downgrade to v1 and overwrite post-v2 edits
    const skillsDir = makeTempDir("ns-skills-sec-");
    const mgr = new SkillsManager(skillsDir);
    mgr.seedBuiltinPresets();
    const customMarker = "\n<!-- POST-V2-USER-EDIT -->\n";
    const topicPath = join(skillsDir, "preset-topic-conception", "SKILL.md");
    writeFileSync(topicPath, readFileSync(topicPath, "utf8") + customMarker, "utf8");
    writeFileSync(join(skillsDir, "skills-config.json"), "{ corrupt json", "utf8");
    mgr.seedBuiltinPresets();
    expect(readFileSync(topicPath, "utf8")).toContain(customMarker);

    // P2-4: Interrupted migration journal recovers backup directory on startup
    const backupName = ".backup-preset-topic-conception-crash";
    const backupDir = join(skillsDir, backupName);
    rmSync(join(skillsDir, "preset-topic-conception"), { recursive: true, force: true });
    mkdirSync(backupDir, { recursive: true });
    writeFileSync(join(backupDir, "SKILL.md"), "---\nname: 恢复技能\n---\nrecovered", "utf8");
    writeFileSync(
      join(skillsDir, ".preset-migration-journal.json"),
      JSON.stringify({
        version: 1,
        entries: [
          {
            skillId: "preset-topic-conception",
            destName: "preset-topic-conception",
            stagingName: ".staging-missing",
            backupName
          }
        ]
      }),
      "utf8"
    );
    mgr.listSkills();
    expect(existsSync(join(skillsDir, "preset-topic-conception", "SKILL.md"))).toBe(true);
    expect(existsSync(join(skillsDir, ".preset-migration-journal.json"))).toBe(false);

    // P2-5: Mode store migration persistence failure surfaces error without wiping customModes
    const modesDir = makeTempDir("ns-modes-sec-");
    const modesPath = join(modesDir, "assistant-modes.json");
    writeFileSync(
      modesPath,
      JSON.stringify({
        version: 1,
        builtinOverrides: {},
        customModes: [
          {
            id: "my-custom",
            name: "我的悬疑模式",
            icon: "feather",
            description: "自定义",
            roleDirective: "保持悬疑氛围",
            boundSkillIds: [],
            starterPrompts: []
          }
        ]
      }),
      "utf8"
    );
    const modeStore = new AssistantModeStore(modesPath);
    // Inject a transient write failure independent of filesystem permission semantics.
    const writeSpy = vi.spyOn(sessionRecordHelpers, "atomicWriteJson")
      .mockImplementationOnce(() => { throw new Error("simulated modes write failure"); });
    try {
      expect(() => modeStore.listModes()).toThrow("simulated modes write failure");
    } finally {
      writeSpy.mockRestore();
    }
    modeStore.saveMode({
      id: "second-custom",
      name: "第二模式",
      icon: "book",
      description: "测试",
      roleDirective: "指令二",
      boundSkillIds: [],
      starterPrompts: []
    });
    const allIds = modeStore.listModes().map((m) => m.id);
    expect(allIds).toContain("my-custom");
    expect(allIds).toContain("second-custom");
  });

  it("Round 2 P1-B & P1-C: recovers hard-link rename crash, partial relatedFiles forward crash, and interrupted sealed undo journal on startup", () => {
    const root = makeTempDir("ns-r2-recovery-");
    const bookRoot = join(root, "book");
    const sessionDir = join(root, "session");
    const isoDir = join(root, "iso");
    mkdirSync(join(bookRoot, "人物"), { recursive: true });
    mkdirSync(join(bookRoot, "设定"), { recursive: true });
    mkdirSync(sessionDir, { recursive: true });
    mkdirSync(isoDir, { recursive: true });

    const key = Buffer.alloc(32, 0x55);
    const isoFile = join(isoDir, "checkpoints.json");

    // Case 1: hard-link crash between linkSync and unlinkSync with untouched relatedFile -> unlinks newName & drops pending
    writeFileSync(join(bookRoot, "人物", "甲.md"), "内容甲", "utf8");
    linkSync(join(bookRoot, "人物", "甲.md"), join(bookRoot, "人物", "乙.md"));
    writeFileSync(join(bookRoot, "设定", "世界.md"), "引用 [[甲]]", "utf8");
    writeSignedCheckpointsFile(
      isoFile,
      [
        {
          changeId: "hl-1",
          threadId: "t-1",
          bookRoot,
          origin: "controlled-tool",
          pending: true,
          opKind: "rename",
          relPath: "人物/乙.md",
          renamedFrom: "人物/甲.md",
          existedBefore: true,
          beforeContent: "内容甲",
          afterContent: "内容甲",
          relatedFiles: [{ relPath: "设定/世界.md", existedBefore: true, beforeContent: "引用 [[甲]]", afterContent: "引用 [[乙]]" }],
          addedLines: 1,
          removedLines: 1,
          diffLines: [],
          undone: false,
          summary: "rename",
          createdAt: new Date().toISOString()
        }
      ],
      bookRoot,
      key
    );
    const rec1 = loadVerifiedCheckpointsFile({ filePath: isoFile, expectedBookRoot: bookRoot, fromIsolatedLedger: true, integrityKey: key, maxItems: 60 });
    expect(rec1.items).toEqual([]);
    expect(existsSync(join(bookRoot, "人物", "甲.md"))).toBe(true);
    expect(existsSync(join(bookRoot, "人物", "乙.md"))).toBe(false);

    // Case 2: primary renamed, relatedFile NOT yet updated -> rolls forward relatedFile & commits checkpoint
    rmSync(join(bookRoot, "人物", "甲.md"));
    writeFileSync(join(bookRoot, "人物", "乙.md"), "内容甲", "utf8");
    const rec2 = loadVerifiedCheckpointsFile({ filePath: isoFile, expectedBookRoot: bookRoot, fromIsolatedLedger: true, integrityKey: key, maxItems: 60 });
    expect(rec2.items).toHaveLength(1);
    expect(rec2.items[0].pending).toBeUndefined();
    expect(readFileSync(join(bookRoot, "设定", "世界.md"), "utf8")).toBe("引用 [[乙]]");

    // Case 3: crash mid-undo after restoring relatedFile & stranding case-only temp file -> sealed undo-journal finishes recovery on startup
    writeSignedCheckpointsFile(isoFile, rec2.items, bookRoot, key);
    rmSync(join(bookRoot, "人物", "乙.md"));
    writeFileSync(join(bookRoot, "人物", ".__ns_undo_case_crash.tmp"), "内容甲", "utf8");
    writeFileSync(join(bookRoot, "设定", "世界.md"), "引用 [[甲]]", "utf8");
    writeSealedUndoJournal(
      join(isoDir, "undo-journal.json"),
      {
        version: 1,
        changeIds: ["hl-1"],
        allowManuscriptWrite: false,
        steps: [
          { kind: "restore", relPath: "设定/世界.md", beforeUndoExisted: true, beforeUndoContent: "引用 [[乙]]", targetExisted: true, targetContent: "引用 [[甲]]" },
          { kind: "rename", fromRel: "人物/乙.md", toRel: "人物/甲.md", tempRenamePath: "人物/.__ns_undo_case_crash.tmp", content: "内容甲" }
        ]
      },
      bookRoot,
      key
    );
    const recoveredStore = new AssistantSessionStore(sessionDir, { checkpointsDir: isoDir, bookRoot, integrityKey: key });
    expect(existsSync(join(bookRoot, "人物", "甲.md"))).toBe(true);
    expect(existsSync(join(bookRoot, "人物", ".__ns_undo_case_crash.tmp"))).toBe(false);
    expect(recoveredStore.getCheckpoints()[0]?.undone).toBe(true);
    expect(existsSync(join(isoDir, "undo-journal.json"))).toBe(false);
  });

  it("Round 2 P1-D & P1-E: bootstraps two consecutive upgrades from empty cache (Windows sidecar + Linux embedded AppImage) and falls back on stalled body deadline", async () => {
    const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");
    const makeBmJson = (blocks: Buffer[]) =>
      JSON.stringify({
        version: "2",
        files: [{ name: "file", offset: 0, checksums: blocks.map((b) => createHash("sha256").update(b).digest("base64")), sizes: blocks.map((b) => b.byteLength) }]
      });

    // 1. Two consecutive Windows upgrades from EMPTY cache: v0.8.0 -> v0.9.0 (full seeds cache) -> v0.9.0 -> v0.9.1 (differential!)
    const winUserData = makeTempDir("ns-r2-win-boot-");
    const shared = Buffer.alloc(1024, 0x61);
    const v090Tail = Buffer.alloc(512, 0x62);
    const v091Tail = Buffer.alloc(512, 0x63);
    const v090Bin = Buffer.concat([shared, v090Tail]);
    const v091Bin = Buffer.concat([shared, v091Tail]);
    const v090Bm = gzipSync(Buffer.from(makeBmJson([shared, v090Tail]), "utf8"));
    const v091Bm = gzipSync(Buffer.from(makeBmJson([shared, v091Tail]), "utf8"));

    let activeRelease: "0.9.0" | "0.9.1" = "0.9.0";
    const rangeCalls: string[] = [];
    const winFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      const bin = activeRelease === "0.9.0" ? v090Bin : v091Bin;
      const bm = activeRelease === "0.9.0" ? v090Bm : v091Bm;
      if (u.endsWith("/release-meta.json")) {
        return new Response(
          JSON.stringify({
            version: activeRelease,
            tag: `v${activeRelease}`,
            publishedAt: "2026-12-05T00:00:00.000Z",
            assets: {
              "win32-x64-nsis": {
                file: `Centaurea-${activeRelease}-win-x64.exe`,
                size: bin.byteLength,
                sha512: sha512Base64(bin),
                blockmap: { file: `Centaurea-${activeRelease}-win-x64.exe.blockmap`, size: bm.byteLength, sha256: sha256(bm) }
              }
            }
          }),
          { status: 200 }
        );
      }
      if (u.endsWith(".blockmap")) return new Response(bm, { status: 200 });
      const range = new Headers(init?.headers).get("range");
      if (range) {
        rangeCalls.push(range);
        const [, s, e] = /^bytes=(\d+)-(\d+)$/.exec(range)!;
        const slice = bin.subarray(Number(s), Number(e) + 1);
        return new Response(slice, { status: 206, headers: { "content-length": String(slice.byteLength) } });
      }
      return new Response(bin, { status: 200, headers: { "content-length": String(bin.byteLength) } });
    }) as unknown as typeof fetch;

    const svcV08 = new AppUpdaterService({ currentVersion: "0.8.0", isPackaged: true, platform: "win32", arch: "x64", hasAppUpdateConfig: true, userDataDir: winUserData, fetchImpl: winFetch });
    await svcV08.checkForUpdates();
    const dl1 = await svcV08.downloadUpdate();
    expect(dl1.status).toBe("downloaded");
    expect(dl1.activeSourceLabel).toBe("官网主源"); // Full download returns immediately; background seeds cache!
    await vi.waitFor(() => {
      expect(existsSync(join(winUserData, "pending-updates", "current.blockmap"))).toBe(true);
      expect(existsSync(join(winUserData, "pending-updates", "current-installer.bin"))).toBe(true);
    });

    activeRelease = "0.9.1";
    const svcV09 = new AppUpdaterService({ currentVersion: "0.9.0", isPackaged: true, platform: "win32", arch: "x64", hasAppUpdateConfig: true, userDataDir: winUserData, fetchImpl: winFetch });
    await svcV09.checkForUpdates();
    const dl2 = await svcV09.downloadUpdate();
    expect(dl2.status).toBe("downloaded");
    expect(dl2.activeSourceLabel).toBe("官网主源（增量更新）");
    expect(rangeCalls).toEqual(["bytes=1024-1535"]);

    // 2. Linux AppImage embedded blockmap extraction in generateReleaseMeta + differential upgrade from empty cache
    const linuxDir = makeTempDir("ns-r2-linux-appimg-");
    const makeAppImage = (blocks: Buffer[]) => {
      const rawBm = deflateRawSync(Buffer.from(makeBmJson(blocks), "utf8"));
      const lenBuf = Buffer.alloc(4);
      lenBuf.writeUInt32BE(rawBm.byteLength, 0);
      return Buffer.concat([...blocks, rawBm, lenBuf]);
    };
    const oldAppImg = makeAppImage([shared, v090Tail]);
    const newAppImg = makeAppImage([shared, v091Tail]);
    const oldAppImgPath = join(linuxDir, "Centaurea-0.8.0-linux-x64.AppImage");
    const distDir = join(linuxDir, "dist");
    mkdirSync(distDir, { recursive: true });
    writeFileSync(oldAppImgPath, oldAppImg);
    writeFileSync(join(linuxDir, "package.json"), JSON.stringify({ version: "0.9.0" }));
    writeFileSync(join(distDir, "Centaurea-0.9.0-linux-x64.AppImage"), newAppImg);
    const meta = await generateReleaseMeta({ projectRoot: linuxDir, dir: distDir, dryRun: true });
    expect(meta.assets["linux-x64-appimage"]?.blockmap?.embedded).toBe(true);

    const linuxUserData = makeTempDir("ns-r2-linux-ud-");
    const linuxRanges: string[] = [];
    const linuxFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/release-meta.json")) return new Response(JSON.stringify(meta), { status: 200 });
      const range = new Headers(init?.headers).get("range");
      if (range) {
        linuxRanges.push(range);
        const [, s, e] = /^bytes=(\d+)-(\d+)$/.exec(range)!;
        const slice = newAppImg.subarray(Number(s), Number(e) + 1);
        return new Response(slice, { status: 206, headers: { "content-length": String(slice.byteLength) } });
      }
      return new Response(newAppImg, { status: 200, headers: { "content-length": String(newAppImg.byteLength) } });
    }) as unknown as typeof fetch;

    const svcLinux = new AppUpdaterService({
      currentVersion: "0.8.0",
      isPackaged: true,
      platform: "linux",
      arch: "x64",
      env: { APPIMAGE: oldAppImgPath },
      hasAppUpdateConfig: true,
      userDataDir: linuxUserData,
      fetchImpl: linuxFetch
    });
    await svcLinux.checkForUpdates();
    const dlLinux = await svcLinux.downloadUpdate();
    expect(dlLinux.status).toBe("downloaded");
    expect(dlLinux.activeSourceLabel).toBe("官网主源（增量更新）");
    expect(linuxRanges.length).toBe(2); // 1 trailer embedded blockmap + 1 changed block range!

    // 3. Stalled differential body hits idleTimeoutMs and routes to verified full download (NOT hang or cancel)
    const stallUserData = makeTempDir("ns-r2-stall-");
    mkdirSync(join(stallUserData, "pending-updates"), { recursive: true });
    writeFileSync(join(stallUserData, "pending-updates", "current-installer.bin"), v090Bin);
    writeFileSync(join(stallUserData, "pending-updates", "current.blockmap"), v090Bm);
    let stallAttempts = 0;
    const stallFetch = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith(".blockmap")) {
        stallAttempts += 1;
        // Never emits bytes after sending headers -> must trigger idleTimeoutMs!
        const stalledBody = new ReadableStream<Uint8Array>({ start() {} });
        return { ok: true, status: 200, headers: new Headers(), body: stalledBody } as unknown as Response;
      }
      return new Response(v091Bin, { status: 200, headers: { "content-length": String(v091Bin.byteLength) } });
    }) as unknown as typeof fetch;

    let stallState: ReturnType<AppUpdaterService["getState"]> = {
      status: "available",
      currentVersion: "0.9.0",
      supportMode: "native",
      availableVersion: "0.9.1",
      releaseUrl: "https://github.com/Huanzhi0526/NovelStudio/releases",
      trustLevel: "authoritative",
      channelMode: "auto"
    };
    const fallbackReasons: string[] = [];
    const stallRes = await runDifferentialWithFallbackFlow({
      supportMode: "native",
      platform: "win32",
      env: {},
      verifiedAsset: {
        version: "0.9.1",
        file: "Centaurea-0.9.1-win-x64.exe",
        size: v091Bin.byteLength,
        sha512: sha512Base64(v091Bin),
        sourceKind: "official-custom",
        blockmap: { file: "Centaurea-0.9.1-win-x64.exe.blockmap", size: v091Bm.byteLength, sha256: sha256(v091Bm) }
      },
      prefs: { updateChannelMode: "auto" },
      channelMode: "auto",
      userDataDir: stallUserData,
      fetchImpl: stallFetch,
      verifyDns: false,
      connectTimeoutMs: 120,
      idleTimeoutMs: 60,
      isStale: () => false,
      getState: () => stallState,
      emitState: (p) => { stallState = { ...stallState, ...p }; return stallState; },
      setActiveController: () => {},
      setVerifiedInstallerPath: () => {},
      getLastProgressEmitMs: () => 0,
      setLastProgressEmitMs: () => {},
      onFallbackNotice: (reason) => fallbackReasons.push(reason)
    });
    expect(stallAttempts).toBeGreaterThanOrEqual(1);
    expect(stallRes.status).toBe("downloaded");
    expect(stallRes.activeSourceLabel).toBe("官网主源");
    expect(fallbackReasons[0]).toContain("停滞超时");
  });

  it("Round 3: recovers dependent A->B->C and repeated-write undo chains, retains journal until ledger save, guards symlink recovery, and bounds stalled DNS", async () => {
    const key = Buffer.alloc(32, 0x33);

    // 1. Dependent batch rename A -> B -> C crash before C -> B AND repeated writes X: v0 -> v1 -> v2
    const root1 = makeTempDir("ns-r3-chain-");
    mkdirSync(join(root1, "角色"), { recursive: true });
    writeFileSync(join(root1, "角色", "C.md"), "# 角色内容", "utf8");
    writeFileSync(join(root1, "角色", "X.md"), "v2", "utf8");
    const journalPath = join(root1, "undo-journal.json");
    writeSealedUndoJournal(
      journalPath,
      {
        version: 1,
        changeIds: ["cp-c", "cp-b", "cp-w2", "cp-w1"],
        allowManuscriptWrite: false,
        steps: [
          { kind: "rename", fromRel: "角色/C.md", toRel: "角色/B.md", content: "# 角色内容" },
          { kind: "rename", fromRel: "角色/B.md", toRel: "角色/A.md", content: "# 角色内容" },
          { kind: "restore", relPath: "角色/X.md", beforeUndoExisted: true, beforeUndoContent: "v2", targetExisted: true, targetContent: "v1" },
          { kind: "restore", relPath: "角色/X.md", beforeUndoExisted: true, beforeUndoContent: "v1", targetExisted: true, targetContent: "v0" }
        ]
      },
      root1,
      key
    );
    const cps = ["cp-c", "cp-b", "cp-w2", "cp-w1"].map((id) => ({
      changeId: id, threadId: "t1", relPath: "角色/X.md", existedBefore: true,
      beforeContent: "v0", afterContent: "v2", addedLines: 0, removedLines: 0, diffLines: [],
      undone: false, summary: "test", createdAt: "2026-12-05T00:00:00.000Z"
    }));
    const rec = recoverInterruptedUndoJournal({ journalPath, bookRoot: root1, integrityKey: key, checkpoints: cps });
    expect(rec.changed).toBe(true);
    expect(rec.clearJournal).toBe(true);
    // Journal MUST still exist until caller durably commits checkpoints.json!
    expect(existsSync(journalPath)).toBe(true);
    expect(existsSync(join(root1, "角色", "A.md"))).toBe(true);
    expect(existsSync(join(root1, "角色", "B.md"))).toBe(false);
    expect(existsSync(join(root1, "角色", "C.md"))).toBe(false);
    expect(readFileSync(join(root1, "角色", "X.md"), "utf8")).toBe("v0");
    expect(cps.every((c) => c.undone)).toBe(true);

    // 2. Startup hard-link recovery refuses symlinked parent directory (never unlinks outside book!)
    const bookRoot2 = makeTempDir("ns-r3-symlink-book-");
    const outsideDir = makeTempDir("ns-r3-outside-");
    writeFileSync(join(outsideDir, "old.md"), "victim", "utf8");
    linkSync(join(outsideDir, "old.md"), join(outsideDir, "new.md"));
    symlinkSync(outsideDir, join(bookRoot2, "角色"));
    const pendingCp = [{
      changeId: "cp-sym", threadId: "t1", opKind: "rename" as const, renamedFrom: "角色/old.md",
      relPath: "角色/new.md", existedBefore: true, beforeContent: "victim", afterContent: "victim",
      addedLines: 0, removedLines: 0, diffLines: [], undone: false, summary: "test",
      pending: true, createdAt: "2026-12-05T00:00:00.000Z"
    }];
    const resSym = reconcilePendingCheckpointsOnDisk(pendingCp, bookRoot2);
    expect(resSym.changed).toBe(false);
    expect(existsSync(join(outsideDir, "old.md"))).toBe(true);
    expect(existsSync(join(outsideDir, "new.md"))).toBe(true);

    // 3. Stalled DNS resolver aborts cleanly at connectTimeoutMs -> verified full download fallback,
    //    AND stalled background cache-seed blockmap NEVER delays install-ready publication!
    const dnsUserData = makeTempDir("ns-r3-dns-");
    mkdirSync(join(dnsUserData, "pending-updates"), { recursive: true });
    const bin = Buffer.alloc(1024, 0x77);
    const bmJson = JSON.stringify({
      version: "2",
      files: [{ name: "file", offset: 0, checksums: [createHash("sha256").update(bin).digest("base64")], sizes: [bin.byteLength] }]
    });
    const bm = gzipSync(Buffer.from(bmJson, "utf8"));
    writeFileSync(join(dnsUserData, "pending-updates", "current-installer.bin"), bin);
    writeFileSync(join(dnsUserData, "pending-updates", "current.blockmap"), bm);

    let lookupCalls = 0;
    const stalledOnceDns = vi.fn(async () => {
      lookupCalls += 1;
      if (lookupCalls === 1) {
        return new Promise<Array<{ address: string; family: number }>>(() => {});
      }
      return [{ address: "93.184.216.34", family: 4 }];
    });
    const fastFetch = vi.fn(async () => new Response(bin, { status: 200, headers: { "content-length": String(bin.byteLength) } })) as unknown as typeof fetch;
    let state: ReturnType<AppUpdaterService["getState"]> = {
      status: "available", currentVersion: "0.9.0", supportMode: "native", availableVersion: "0.9.1",
      releaseUrl: "https://github.com/Huanzhi0526/NovelStudio/releases", trustLevel: "authoritative", channelMode: "auto"
    };
    const notices: string[] = [];
    const t0 = Date.now();
    const resDns = await runDifferentialWithFallbackFlow({
      supportMode: "native",
      platform: "win32",
      env: {},
      verifiedAsset: {
        version: "0.9.1",
        file: "Centaurea-0.9.1-win-x64.exe",
        size: bin.byteLength,
        sha512: sha512Base64(bin),
        sourceKind: "official-custom",
        blockmap: { file: "Centaurea-0.9.1-win-x64.exe.blockmap", size: bm.byteLength, sha256: createHash("sha256").update(bm).digest("hex") }
      },
      prefs: { updateChannelMode: "auto" },
      channelMode: "auto",
      userDataDir: dnsUserData,
      fetchImpl: fastFetch,
      lookupImpl: stalledOnceDns,
      verifyDns: false,
      connectTimeoutMs: 60,
      idleTimeoutMs: 60,
      isStale: () => false,
      getState: () => state,
      emitState: (p) => { state = { ...state, ...p }; return state; },
      setActiveController: () => {},
      setVerifiedInstallerPath: () => {},
      getLastProgressEmitMs: () => 0,
      setLastProgressEmitMs: () => {},
      onFallbackNotice: (r) => notices.push(r)
    });
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(resDns.status).toBe("downloaded");
    expect(notices[0]).toContain("连接超时");
  });

  it("Round 4: recovers case-only source+temp & temp+dest hard-link crashes without stray temp links, and blocks new undo while an unresolved journal exists", () => {
    const key = Buffer.alloc(32, 0x44);

    // 1. Undo recovery: source + temp hard-link crash (crashed between link(src,tmp) & unlink(src))
    const r1 = makeTempDir("ns-r4-src-tmp-");
    mkdirSync(join(r1, "角色"), { recursive: true });
    writeFileSync(join(r1, "角色", "Hero.md"), "# Hero", "utf8");
    linkSync(join(r1, "角色", "Hero.md"), join(r1, "角色", ".__ns_undo_tmp.tmp"));
    const j1 = join(r1, "undo-journal.json");
    writeSealedUndoJournal(
      j1,
      {
        version: 1,
        changeIds: ["cp-u1"],
        allowManuscriptWrite: false,
        steps: [{ kind: "rename", fromRel: "角色/Hero.md", toRel: "角色/hero.md", tempRenamePath: "角色/.__ns_undo_tmp.tmp", content: "# Hero" }]
      },
      r1,
      key
    );
    const cp1 = [{
      changeId: "cp-u1", threadId: "t1", opKind: "rename" as const, renamedFrom: "角色/hero.md",
      relPath: "角色/Hero.md", existedBefore: true, beforeContent: "# Hero", afterContent: "# Hero",
      addedLines: 0, removedLines: 0, diffLines: [], undone: false, summary: "test", createdAt: "2026-12-05T00:00:00.000Z"
    }];
    const rec1 = recoverInterruptedUndoJournal({ journalPath: j1, bookRoot: r1, integrityKey: key, checkpoints: cp1 });
    expect(rec1.changed).toBe(true);
    expect(rec1.clearJournal).toBe(true);
    expect(readdirSync(join(r1, "角色"))).toEqual(["hero.md"]);

    // 2. Undo recovery: temp + destination hard-link crash (crashed between link(tmp,dst) & unlink(tmp))
    const r2 = makeTempDir("ns-r4-tmp-dst-");
    mkdirSync(join(r2, "角色"), { recursive: true });
    writeFileSync(join(r2, "角色", "hero.md"), "# Hero", "utf8");
    linkSync(join(r2, "角色", "hero.md"), join(r2, "角色", ".__ns_undo_tmp2.tmp"));
    const j2 = join(r2, "undo-journal.json");
    writeSealedUndoJournal(
      j2,
      {
        version: 1,
        changeIds: ["cp-u2"],
        allowManuscriptWrite: false,
        steps: [{ kind: "rename", fromRel: "角色/Hero.md", toRel: "角色/hero.md", tempRenamePath: "角色/.__ns_undo_tmp2.tmp", content: "# Hero" }]
      },
      r2,
      key
    );
    const cp2 = [{ ...cp1[0], changeId: "cp-u2", undone: false }];
    const rec2 = recoverInterruptedUndoJournal({ journalPath: j2, bookRoot: r2, integrityKey: key, checkpoints: cp2 });
    expect(rec2.changed).toBe(true);
    expect(rec2.clearJournal).toBe(true);
    expect(existsSync(join(r2, "角色", "hero.md"))).toBe(true);
    expect(existsSync(join(r2, "角色", ".__ns_undo_tmp2.tmp"))).toBe(false);

    // 3. Forward recovery: temp + destination hard-link crash removes redundant temp before committing
    const r3 = makeTempDir("ns-r4-fwd-tmp-dst-");
    mkdirSync(join(r3, "角色"), { recursive: true });
    writeFileSync(join(r3, "角色", "Hero.md"), "# Hero", "utf8");
    linkSync(join(r3, "角色", "Hero.md"), join(r3, "角色", ".__ns_case_fwd.tmp"));
    const fwdRes = reconcilePendingCheckpointsOnDisk(
      [{
        changeId: "cp-f1", threadId: "t1", opKind: "rename", renamedFrom: "角色/hero.md",
        relPath: "角色/Hero.md", tempRenamePath: "角色/.__ns_case_fwd.tmp",
        existedBefore: true, beforeContent: "# Hero", afterContent: "# Hero",
        addedLines: 0, removedLines: 0, diffLines: [], undone: false, pending: true,
        summary: "test", createdAt: "2026-12-05T00:00:00.000Z"
      }],
      r3
    );
    expect(fwdRes.changed).toBe(true);
    expect(fwdRes.items[0]?.pending).toBeUndefined();
    expect(existsSync(join(r3, "角色", "Hero.md"))).toBe(true);
    expect(existsSync(join(r3, "角色", ".__ns_case_fwd.tmp"))).toBe(false);

    // 4. Unresolved undo-journal.json blocks subsequent undoCheckpoint so it cannot be overwritten
    const book4 = makeTempDir("ns-r4-block-undo-");
    const iso4 = makeTempDir("ns-r4-iso-");
    mkdirSync(join(book4, "人物"), { recursive: true });
    writeFileSync(join(book4, "人物", "a.md"), "v2", "utf8");
    const adapter4 = new VaultBookAdapter({ bookRoot: book4 });
    const store4 = new AssistantSessionStore(join(book4, ".novel-studio", "assistant"), {
      bookRoot: book4,
      checkpointsDir: iso4,
      integrityKey: key
    });
    const r4 = store4.recordCheckpoint({
      relPath: "人物/a.md", existedBefore: true, beforeContent: "v1", afterContent: "v2",
      addedLines: 1, removedLines: 1, diffLines: []
    }, "edit");
    writeFileSync(join(iso4, "undo-journal.json"), "{\"unresolved\":true}", "utf8");
    expect(() => store4.undoCheckpoint(r4.fileChange.changeId, false, adapter4)).toThrow(/未完成恢复的撤回日志/);
    expect(readFileSync(join(iso4, "undo-journal.json"), "utf8")).toBe("{\"unresolved\":true}");

    // 5. Clean rollback of a repeated-write batch passes verifyPreUndoStateClean() and clears journal cleanly
    const book5 = makeTempDir("ns-r5-rb-clean-");
    const iso5 = makeTempDir("ns-r5-iso-");
    mkdirSync(join(book5, "人物"), { recursive: true });
    writeFileSync(join(book5, "人物", "x.md"), "v2", "utf8");
    const adapter5 = new VaultBookAdapter({ bookRoot: book5 });
    const store5 = new AssistantSessionStore(join(book5, ".novel-studio", "assistant"), {
      bookRoot: book5,
      checkpointsDir: iso5,
      integrityKey: key
    });
    const w1 = store5.recordCheckpoint({
      relPath: "人物/x.md", existedBefore: true, beforeContent: "v0", afterContent: "v1",
      addedLines: 1, removedLines: 1, diffLines: []
    }, "w1");
    store5.recordCheckpoint({
      relPath: "人物/x.md", existedBefore: true, beforeContent: "v1", afterContent: "v2",
      addedLines: 1, removedLines: 1, diffLines: []
    }, "w2");
    // Simulate mid-batch ledger save failure -> rollback restores disk to "v2", passes verifyPreUndoStateClean(), clears journal!
    const saveSpy = vi.spyOn(store5 as unknown as { saveCheckpoints: (...a: unknown[]) => void }, "saveCheckpoints")
      .mockImplementationOnce(() => { throw new Error("simulated ledger EACCES"); });
    expect(() => store5.undoCheckpoint(w1.fileChange.changeId, true, adapter5)).toThrow(/simulated ledger EACCES/);
    saveSpy.mockRestore();
    expect(readFileSync(join(book5, "人物", "x.md"), "utf8")).toBe("v2");
    expect(existsSync(join(iso5, "undo-journal.json"))).toBe(false);
    // Subsequent real undo must succeed cleanly without being blocked!
    const okUndo = store5.undoCheckpoint(w1.fileChange.changeId, true, adapter5);
    expect(okUndo.undoneIds).toHaveLength(2);
    expect(readFileSync(join(book5, "人物", "x.md"), "utf8")).toBe("v0");

    // 6. If rollback journal survives deletion failure after clean rollback, restart MUST NOT replay failed undo!
    const book6 = makeTempDir("ns-r6-rb-journal-");
    const iso6 = makeTempDir("ns-r6-iso-");
    mkdirSync(join(book6, "人物"), { recursive: true });
    writeFileSync(join(book6, "人物", "y.md"), "v1", "utf8");
    const store6 = new AssistantSessionStore(join(book6, ".novel-studio", "assistant"), {
      bookRoot: book6,
      checkpointsDir: iso6,
      integrityKey: key
    });
    const r6 = store6.recordCheckpoint({
      relPath: "人物/y.md", existedBefore: true, beforeContent: "v0", afterContent: "v1",
      addedLines: 1, removedLines: 1, diffLines: []
    }, "edit-y");
    // Simulate a surviving sealed mode:"rollback" journal after rollback restored y.md -> "v1"
    writeSealedUndoJournal(
      join(iso6, "undo-journal.json"),
      {
        version: 1,
        mode: "rollback",
        changeIds: [r6.fileChange.changeId],
        allowManuscriptWrite: false,
        steps: [{
          kind: "restore", relPath: "人物/y.md",
          beforeUndoExisted: true, beforeUndoContent: "v0",
          targetExisted: true, targetContent: "v1"
        }]
      },
      book6,
      key
    );
    const reloaded6 = new AssistantSessionStore(join(book6, ".novel-studio", "assistant"), {
      bookRoot: book6,
      checkpointsDir: iso6,
      integrityKey: key
    });
    expect(readFileSync(join(book6, "人物", "y.md"), "utf8")).toBe("v1");
    expect(reloaded6.getCheckpoints()[0]?.undone).toBe(false);
    expect(existsSync(join(iso6, "undo-journal.json"))).toBe(false);

    // 7. Partial link/unlink failure during undo seals mode:"rollback" immediately (even though immediate rollback is skipped),
    //    and restart removes the leaked hard-link cleanly back to pre-undo state without marking undone!
    const book7 = makeTempDir("ns-r7-partial-undo-");
    const iso7 = makeTempDir("ns-r7-iso-");
    mkdirSync(join(book7, "人物"), { recursive: true });
    writeFileSync(join(book7, "人物", "B.md"), "# 角色", "utf8");
    const adapter7 = new VaultBookAdapter({ bookRoot: book7 });
    const store7 = new AssistantSessionStore(join(book7, ".novel-studio", "assistant"), {
      bookRoot: book7,
      checkpointsDir: iso7,
      integrityKey: key
    });
    const r7 = store7.recordCheckpoint({
      opKind: "rename", renamedFrom: "人物/A.md", relPath: "人物/B.md",
      existedBefore: true, beforeContent: "# 角色", afterContent: "# 角色",
      addedLines: 1, removedLines: 1, diffLines: []
    }, "rename A->B");
    const partialSpy = vi.spyOn(adapter7, "restoreRenameSnapshot").mockImplementationOnce(() => {
      // Simulate linkSync(B, A) succeeded, unlinkSync(B) + cleanup unlinkSync(A) failed (partialMutation = true)
      linkSync(join(book7, "人物", "B.md"), join(book7, "人物", "A.md"));
      const e = new Error("simulated unlink EPERM") as Error & { partialMutation?: boolean };
      e.partialMutation = true;
      throw e;
    });
    expect(() => store7.undoCheckpoint(r7.fileChange.changeId, false, adapter7)).toThrow(/simulated unlink EPERM/);
    partialSpy.mockRestore();
    // Journal MUST remain sealed in mode:"rollback"!
    const j7Raw = JSON.parse(readFileSync(join(iso7, "undo-journal.json"), "utf8")) as { mode?: string };
    expect(j7Raw.mode).toBe("rollback");
    // Restart rolls back the leaked hard-link (A.md removed, B.md preserved, checkpoint still undone:false, journal cleared)
    const reloaded7 = new AssistantSessionStore(join(book7, ".novel-studio", "assistant"), {
      bookRoot: book7,
      checkpointsDir: iso7,
      integrityKey: key
    });
    expect(existsSync(join(book7, "人物", "B.md"))).toBe(true);
    expect(existsSync(join(book7, "人物", "A.md"))).toBe(false);
    expect(reloaded7.getCheckpoints()[0]?.undone).toBe(false);
    expect(existsSync(join(iso7, "undo-journal.json"))).toBe(false);
  });
});

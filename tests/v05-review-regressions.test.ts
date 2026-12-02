import { afterEach, describe, expect, it } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { clampThinkingLevel } from "@earendil-works/pi-ai";
import { AssistantService } from "../src/main/agent/assistant-service";
import { CliRegistry } from "../src/main/agent/cli-drivers/cli-registry";
import { HarnessRegistry } from "../src/main/agent/harness-registry";
import { SkillsManager } from "../src/main/agent/skills-manager";
import { syncBookBoardLinks } from "../src/main/book/board-link-sync";
import { migrateBoardV2ToV3 } from "../src/main/book/board-migration";
import {
  readBookCards,
  remapCardOriginPaths,
  syncBookCardLinks,
  writeBookCards
} from "../src/main/book/card-store";
import { VaultBookAdapter } from "../src/main/book/vault-book-adapter";
import { createPiModelFromConnection } from "../src/main/llm/pi-model-factory";
import { ProviderManager } from "../src/main/llm/provider-presets";
import { SecretVault } from "../src/main/secret-vault";
import { AppSettingsStore } from "../src/main/workspace/app-settings-store";
import {
  createBookshelfBook,
  detectCoverImageFormat,
  removeBookFromBookshelf,
  setPrimaryVaultFolder
} from "../src/main/workspace/bookshelf-catalog";
import type { BookVisualBoardV2 } from "../src/shared/types";

const tempDirs: string[] = [];
const openServers: Server[] = [];

function makeTempDir(prefix = "ns-v05-reg-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (openServers.length > 0) {
    const srv = openServers.pop()!;
    srv.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("v0.5.0 Stage 2 Cross-Model Review Regressions", () => {
  it("P0-3: blocks dot-segment ZIP skill IDs and destination symlinks without deleting parent directories", async () => {
    const root = makeTempDir();
    const sentinelFile = join(root, "precious-userdata.txt");
    writeFileSync(sentinelFile, "MUST_SURVIVE", "utf8");
    const skillsDir = join(root, "skills");
    mkdirSync(skillsDir, { recursive: true });
    const manager = new SkillsManager(skillsDir);

    // Malicious ZIP with raw "../SKILL.md" entry (patched directly in ZIP headers because JSZip normalizes on write)
    const rawZip = new JSZip();
    rawZip.file("xx/SKILL.md", "---\nname: Evil\n---\nBody");
    const rawBuf = Buffer.from(await rawZip.generateAsync({ type: "nodebuffer" }));
    const needle = Buffer.from("xx/SKILL.md", "utf8");
    const replacement = Buffer.from("../SKILL.md", "utf8");
    let offset = rawBuf.indexOf(needle);
    expect(offset).toBeGreaterThan(-1);
    while (offset !== -1) {
      replacement.copy(rawBuf, offset);
      offset = rawBuf.indexOf(needle, offset + replacement.length);
    }
    const evilZipPath = join(root, "evil.zip");
    writeFileSync(evilZipPath, rawBuf);

    await expect(manager.importZip(evilZipPath)).rejects.toThrow(/不安全的压缩包路径|未找到合法路径|不合法/);
    expect(existsSync(sentinelFile)).toBe(true);
    expect(readFileSync(sentinelFile, "utf8")).toBe("MUST_SURVIVE");

    // Also block dot-prefixed skill directory and dot-only zip basename ("...zip")
    const dotDirZip = new JSZip();
    dotDirZip.file(".hidden/SKILL.md", "---\nname: Hidden\n---\nBody");
    const dotDirZipPath = join(root, "hidden.zip");
    writeFileSync(dotDirZipPath, await dotDirZip.generateAsync({ type: "nodebuffer" }));
    await expect(manager.importZip(dotDirZipPath)).rejects.toThrow(/未找到合法路径|不合法/);

    const dotNameZip = new JSZip();
    dotNameZip.file("SKILL.md", "---\nname: Dots\n---\nBody");
    const dotNameZipPath = join(root, "...zip");
    writeFileSync(dotNameZipPath, await dotNameZip.generateAsync({ type: "nodebuffer" }));
    await expect(manager.importZip(dotNameZipPath)).rejects.toThrow(/不合法/);

    // Folder import into a symlinked destination inside skillsDir must fail without following symlink
    const outsideTarget = join(root, "outside-dir");
    mkdirSync(outsideTarget, { recursive: true });
    writeFileSync(join(outsideTarget, "victim.txt"), "ORIGINAL", "utf8");
    symlinkSync(outsideTarget, join(skillsDir, "my-skill"));

    const srcSkill = join(root, "my-skill");
    mkdirSync(srcSkill, { recursive: true });
    writeFileSync(join(srcSkill, "SKILL.md"), "---\nname: My Skill\n---\nHello", "utf8");

    expect(() => manager.importFolder(srcSkill)).toThrow(/符号链接/);
    expect(readFileSync(join(outsideTarget, "victim.txt"), "utf8")).toBe("ORIGINAL");
  });

  it("P0-4 & P2-14: blocks creating books inside 正文/ or naming a book 正文, validates cover before creating folder, and rejects unregistered shelf removal", () => {
    const root = makeTempDir();
    const settingsStore = new AppSettingsStore({ settingsPath: join(root, "settings.json") });
    const vaultDir = join(root, "主书库");
    mkdirSync(vaultDir, { recursive: true });
    setPrimaryVaultFolder(settingsStore, vaultDir);

    // Reserved book name 正文
    expect(() => createBookshelfBook(settingsStore, { title: "正文" })).toThrow(/保留|占位/);

    // Creating a book inside an existing book's 正文/第一卷 must be rejected
    const existingBook = join(vaultDir, "旧书");
    const volDir = join(existingBook, "正文", "第一卷");
    mkdirSync(volDir, { recursive: true });
    expect(() =>
      createBookshelfBook(settingsStore, { title: "非法嵌套书", parentDir: volDir })
    ).toThrow(/正文|已有作品|单部作品/);
    expect(existsSync(join(volDir, "非法嵌套书"))).toBe(false);

    // Corrupt PNG (only 8 magic bytes, missing IHDR dimensions) rejected BEFORE creating book folder
    const truncatedPng = join(root, "truncated.png");
    writeFileSync(truncatedPng, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(detectCoverImageFormat(readFileSync(truncatedPng))).toBeNull();
    expect(() =>
      createBookshelfBook(settingsStore, { title: "不应残留的新书", coverImagePath: truncatedPng })
    ).toThrow(/格式无效|损坏/);
    expect(existsSync(join(vaultDir, "不应残留的新书"))).toBe(false);

    // Unregistered book path cannot be removed from shelf
    expect(() => removeBookFromBookshelf(settingsStore, join(root, "从未注册目录"))).toThrow(
      /BOOK_NOT_FOUND|未在书架记录/
    );
  });

  it("P0-5, P0-6 & P1-7: preserves cards on legacy v2 writeBoard/restoreSnapshot, keeps long titles & group notes/edges, writes backup, and retries idempotently", () => {
    const bookRoot = makeTempDir("ns-v05-mig-");
    mkdirSync(join(bookRoot, "正文"), { recursive: true });
    const adapter = new VaultBookAdapter({ bookRoot });

    const longTitle = "超长标题".repeat(50); // 200 chars > 160
    const v2Board: BookVisualBoardV2 = {
      version: 2,
      updatedAt: "2026-12-01T00:00:00.000Z",
      activePageId: "page-main",
      pages: [
        {
          id: "page-main",
          name: "主线",
          edgeStyle: "polyline",
          showPacingGuides: false,
          presetEnabled: false,
          nodes: [
            {
              id: "g1",
              kind: "group",
              title: "第一幕",
              summary: "第一幕核心摘要不可丢失",
              linkedRelPath: "大纲/第一幕.md",
              color: "blue",
              position: { x: 40, y: 40 },
              expandedSize: { width: 460, height: 280 }
            },
            {
              id: "n1",
              kind: "card",
              title: longTitle,
              summary: "卡片正文",
              linkedRelPath: "正文/第01章.md",
              color: "yellow",
              position: { x: 20, y: 80 },
              parentId: "g1"
            }
          ],
          edges: [{ id: "e1", source: "g1", target: "n1", label: "引出" }]
        }
      ],
      scratchpad: [
        {
          id: "sc1",
          title: "暂存灵感",
          summary: "一定要保留",
          color: "pink"
        }
      ]
    };

    // 1. Legacy full writeBoard MUST persist migrated cards instead of discarding them
    adapter.writeBoard(v2Board);
    const v3AfterWrite = adapter.readBoard();
    const cardsAfterWrite = adapter.readCards();

    expect(v3AfterWrite.version).toBe(3);
    expect(v3AfterWrite.pages[0].frames).toHaveLength(1);
    // Companion card created for g1 (had summary + linkedRelPath + edge) plus n1
    expect(v3AfterWrite.pages[0].placements).toHaveLength(2);
    expect(v3AfterWrite.pages[0].edges).toHaveLength(1);
    expect(cardsAfterWrite.cards.some((c) => c.title === "暂存灵感" && c.content === "一定要保留")).toBe(true);
    const migratedLongCard = cardsAfterWrite.cards.find((c) => c.id === "n1")!;
    expect(migratedLongCard.content).toContain(longTitle);
    expect(migratedLongCard.content).toContain("卡片正文");
    const migratedGroupNote = cardsAfterWrite.cards.find((c) => c.content === "第一幕核心摘要不可丢失");
    expect(migratedGroupNote).toBeDefined();
    expect(migratedGroupNote!.origin).toEqual({ kind: "doc-whole", relPath: "大纲/第一幕.md" });

    // 2. Retry idempotency: if cards.json already has a suffixed card from a prior partial migration
    const conflictingExisting = {
      version: 1 as const,
      updatedAt: "2026-12-01T00:00:00.000Z",
      cards: [
        {
          id: "sc1",
          title: "已存在但内容不同的同名卡",
          content: "原卡内容",
          color: "gray" as const,
          tags: [],
          origin: { kind: "manual" as const },
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z"
        }
      ]
    };
    const firstAttempt = migrateBoardV2ToV3(v2Board, conflictingExisting);
    const mergedAfterPartial = {
      ...conflictingExisting,
      cards: [...conflictingExisting.cards, ...firstAttempt.migratedCards]
    };
    const retryAttempt = migrateBoardV2ToV3(v2Board, mergedAfterPartial);
    expect(retryAttempt.migratedCards).toHaveLength(0);

    // 3. Restoring a v2 board checkpoint snapshot also persists cards and saves legacy backup
    const restoreBook = makeTempDir("ns-v05-restore-");
    mkdirSync(join(restoreBook, "正文"), { recursive: true });
    const restoreAdapter = new VaultBookAdapter({ bookRoot: restoreBook });
    restoreAdapter.restoreSnapshot({
      relPath: ".novel-studio/board.json",
      existedBefore: true,
      beforeContent: JSON.stringify(v2Board)
    });
    expect(existsSync(join(restoreBook, ".novel-studio", "board.legacy-backup.json"))).toBe(true);
    expect(restoreAdapter.readCards().cards.length).toBeGreaterThanOrEqual(3);
  });

  it("P1-8 & P2-16: chapter swap normalization updates cards exactly once and remaps case-insensitively on Windows", () => {
    const bookRoot = makeTempDir("ns-v05-swap-");
    mkdirSync(join(bookRoot, "正文"), { recursive: true });
    mkdirSync(join(bookRoot, ".novel-studio"), { recursive: true });

    const legacyV2: BookVisualBoardV2 = {
      version: 2,
      updatedAt: "2026-12-01T00:00:00.000Z",
      activePageId: "page-main",
      pages: [
        {
          id: "page-main",
          name: "主线",
          edgeStyle: "polyline",
          showPacingGuides: false,
          presetEnabled: false,
          nodes: [
            { id: "c1", kind: "card", title: "章A", linkedRelPath: "正文/A.md", position: { x: 0, y: 0 } },
            { id: "c2", kind: "card", title: "章B", linkedRelPath: "正文/B.md", position: { x: 200, y: 0 } }
          ],
          edges: []
        }
      ],
      scratchpad: []
    };
    writeFileSync(join(bookRoot, ".novel-studio", "board.json"), JSON.stringify(legacyV2), "utf8");

    const swapPairs = [
      { from: "正文/A.md", to: "正文/B.md" },
      { from: "正文/B.md", to: "正文/A.md" }
    ];
    // Simulate index.ts flow: board link sync migrates without double-remapping cards, then syncBookCardLinks runs once
    syncBookBoardLinks(bookRoot, swapPairs, { syncCards: false });
    const synced = syncBookCardLinks(bookRoot, swapPairs);
    expect(synced.changed).toBe(true);
    const cards = readBookCards(bookRoot).cards;
    expect(cards.find((c) => c.id === "c1")?.origin).toEqual({ kind: "doc-whole", relPath: "正文/B.md" });
    expect(cards.find((c) => c.id === "c2")?.origin).toEqual({ kind: "doc-whole", relPath: "正文/A.md" });

    // Case-insensitive remap (Windows semantics)
    writeBookCards(bookRoot, {
      version: 1,
      updatedAt: "2026-12-01T00:00:00.000Z",
      cards: [
        {
          id: "win-1",
          title: "大小写差异",
          content: "",
          color: "blue",
          tags: [],
          origin: { kind: "doc-excerpt", relPath: "正文/Ch01.md", anchorSnippet: "测试" },
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z"
        }
      ]
    });
    const remapped = remapCardOriginPaths(
      readBookCards(bookRoot),
      [{ from: "正文/ch01.md", to: "正文/第01章.md" }],
      { caseInsensitive: true }
    );
    expect(remapped.changed).toBe(true);
    expect(remapped.collection.cards[0].origin).toEqual({
      kind: "doc-excerpt",
      relPath: "正文/第01章.md",
      anchorSnippet: "测试"
    });
  });

  it("P1-12: honors explicit off disable switch, xhigh/max thinkingLevelMap, and Claude adaptive thinking", () => {
    const deepseekOff = createPiModelFromConnection(
      {
        id: "deepseek",
        protocol: "openai",
        baseUrl: "https://api.deepseek.com/v1",
        model: "deepseek-reasoner",
        apiKey: "sk-test",
        hasApiKey: true
      },
      "off"
    );
    // Keeping reasoning=true with thinkingLevel="off" lets Pi SDK emit thinking:{type:"disabled"}
    expect(deepseekOff.model.reasoning).toBe(true);
    expect(deepseekOff.thinkingLevel).toBe("off");
    expect((deepseekOff.model.compat as { thinkingFormat?: string } | undefined)?.thinkingFormat).toBe(
      "deepseek"
    );

    const openaiXhigh = createPiModelFromConnection(
      {
        id: "openai",
        protocol: "openai",
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-5.2",
        apiKey: "sk-test",
        hasApiKey: true
      },
      "xhigh"
    );
    expect(openaiXhigh.thinkingLevel).toBe("xhigh");
    expect(clampThinkingLevel(openaiXhigh.model, "xhigh")).toBe("xhigh");

    const claudeMax = createPiModelFromConnection(
      {
        id: "anthropic",
        protocol: "anthropic",
        baseUrl: "https://api.anthropic.com",
        model: "claude-opus-4-6",
        apiKey: "sk-ant-test",
        hasApiKey: true
      },
      "max"
    );
    expect(claudeMax.thinkingLevel).toBe("max");
    expect((claudeMax.model.compat as { forceAdaptiveThinking?: boolean } | undefined)?.forceAdaptiveThinking).toBe(true);
    expect(clampThinkingLevel(claudeMax.model, "max")).toBe("max");
  });

  it("P1-13 & P2-11: failed model switch preserves previous target signature, omits false handoff divider, and exposes authoritative target signature", async () => {
    const root = makeTempDir("ns-v05-fail-handoff-");
    const bookRoot = join(root, "book");
    mkdirSync(join(bookRoot, "正文"), { recursive: true });

    let shouldFail = false;
    const server = createServer((req, res) => {
      req.resume();
      if (shouldFail) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "upstream model failure" } }));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(
        `data: ${JSON.stringify({
          id: "chatcmpl-1",
          object: "chat.completion.chunk",
          created: 1700000000,
          model: "model-a",
          choices: [{ index: 0, delta: { role: "assistant", content: "收到，已分析。" }, finish_reason: null }]
        })}\n\n`
      );
      res.write(
        `data: ${JSON.stringify({
          id: "chatcmpl-1",
          object: "chat.completion.chunk",
          created: 1700000000,
          model: "model-a",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }]
        })}\n\n`
      );
      res.write("data: [DONE]\n\n");
      res.end();
    });
    openServers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;

    const settingsStore = new AppSettingsStore({ settingsPath: join(root, "settings.json") });
    const vault = new SecretVault({ vaultPath: join(root, "secrets.json"), safeStorage: null });
    const providerManager = new ProviderManager(vault, settingsStore);
    providerManager.saveProfile({
      providerId: "deepseek",
      apiKey: "sk-test",
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: "model-a",
      setActive: true,
      applyTo: "both"
    });
    const skillsManager = new SkillsManager(join(root, "skills"));
    const harnessRegistry = new HarnessRegistry({ userDataDir: root });
    const cliRegistry = new CliRegistry({ settingsStore });
    const service = new AssistantService({
      userDataDir: root,
      settingsStore,
      providerManager,
      harnessRegistry,
      cliRegistry,
      skillsManager
    });

    const scope = { bookId: ".", bookRoot, bookTitle: "测试书" };
    try {
      // Turn 1 succeeds on model-a
      const state1 = await service.send({ ...scope, text: "帮我梳理第一章开篇冲突" });
      expect(state1.activeThread.lastTargetSignature).toBe("builtin-pi:deepseek:model-a");
      expect(state1.currentTargetSignature).toBe("builtin-pi:deepseek:model-a");

      // Switch to model-b, make upstream fail
      providerManager.saveProfile({
        providerId: "deepseek",
        model: "model-b",
        setActive: true,
        applyTo: "both"
      });
      const beforeSendState = service.getState(scope);
      expect(beforeSendState.currentTargetSignature).toBe("builtin-pi:deepseek:model-b");

      shouldFail = true;
      const failedState = await service.send({ ...scope, text: "继续展开第二幕" });
      expect(failedState.busy).toBe(false);
      // Signature MUST remain model-a and NO handoff divider committed because model-b failed!
      expect(failedState.activeThread.lastTargetSignature).toBe("builtin-pi:deepseek:model-a");
      expect(failedState.activeThread.messages.some((m) => m.kind === "handoff")).toBe(false);

      // Retry on model-b when upstream recovers -> handoff succeeds cleanly!
      shouldFail = false;
      const recoveredState = await service.send({ ...scope, text: "再次尝试第二幕" });
      expect(recoveredState.activeThread.lastTargetSignature).toBe("builtin-pi:deepseek:model-b");
      expect(recoveredState.activeThread.messages.some((m) => m.kind === "handoff")).toBe(true);
    } finally {
      await service.dispose();
    }
  });
});

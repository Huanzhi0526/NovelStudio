import { afterEach, describe, expect, it } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { buildHandoffContext, HANDOFF_TRIGGER_MIN_CHAT_MESSAGES } from "../src/main/agent/assistant-handoff";
import { AssistantService } from "../src/main/agent/assistant-service";
import { CliRegistry } from "../src/main/agent/cli-drivers/cli-registry";
import { HarnessRegistry } from "../src/main/agent/harness-registry";
import { SkillsManager } from "../src/main/agent/skills-manager";
import {
  buildDirectExpansionReasoningParams,
  DirectExpansionEngine
} from "../src/main/llm/direct-expansion";
import { createPiModelFromConnection } from "../src/main/llm/pi-model-factory";
import { ProviderManager } from "../src/main/llm/provider-presets";
import { SecretVault } from "../src/main/secret-vault";
import { AppSettingsStore } from "../src/main/workspace/app-settings-store";
import {
  clearBookCover,
  createBookshelfBook,
  importLocalBookFolder,
  listBookshelfCatalog,
  removeBookFromBookshelf,
  setBookCoverFromFile,
  setPrimaryVaultFolder
} from "../src/main/workspace/bookshelf-catalog";
import { sanitizeStandaloneBookPaths } from "../src/main/workspace/settings-migration";
import {
  DEFAULT_API_REASONING_EFFORTS,
  inferSupportedEffortsForApi
} from "../src/shared/model-normalizer";
import type { AssistantMessage } from "../src/shared/types";

const tempDirs: string[] = [];
const openServers: Server[] = [];

const VALID_PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

function makeTempDir(prefix = "ns-v05-shelf-"): string {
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

describe("v0.5.0 Bookshelf Catalog, Cover Validation, API Efforts, >=1-Turn Handoff & Skills importPath", () => {
  it("aggregates primary vault + standalone books, validates cover magic bytes/size, and safely removes from shelf without deleting disk files", () => {
    const root = makeTempDir();
    const settingsStore = new AppSettingsStore({ settingsPath: join(root, "settings.json") });
    const vaultDir = join(root, "主书库");
    const standaloneBook = join(root, "独立单书");
    mkdirSync(vaultDir, { recursive: true });
    mkdirSync(join(standaloneBook, "正文"), { recursive: true });
    writeFileSync(join(standaloneBook, "正文", "第01章.md"), "独立单书第一段，共十个汉字。\n", "utf8");

    // 1. Set primary vault & create a book inside it with a valid PNG cover
    const pngPath = join(root, "cover.png");
    writeFileSync(pngPath, VALID_PNG_1X1);

    setPrimaryVaultFolder(settingsStore, vaultDir);
    const created = createBookshelfBook(settingsStore, {
      title: "雾港长歌",
      coverImagePath: pngPath
    });
    expect(created.bookId).toBe("雾港长歌");
    const starterChapter = join(created.bookRoot, "正文", "第一卷", "第1章 新章节.md");
    expect(existsSync(starterChapter)).toBe(true);
    writeFileSync(starterChapter, "雨落码头，灯光微弱。\n", "utf8");

    // 2. Import standalone single-book & re-import vault book (deduplicated by realpath)
    importLocalBookFolder(settingsStore, standaloneBook);
    importLocalBookFolder(settingsStore, created.bookRoot);

    const catalog = listBookshelfCatalog(settingsStore);
    expect(catalog.primaryVaultPath).toBe(realpathSync(vaultDir));
    expect(catalog.primaryVaultName).toBe("主书库");
    expect(catalog.books).toHaveLength(2);

    const vaultBookEntry = catalog.books.find((b) => b.title === "雾港长歌")!;
    expect(vaultBookEntry.source).toBe("primary-vault");
    expect(vaultBookEntry.wordCount).toBeGreaterThan(0);
    expect(vaultBookEntry.chapterCount).toBe(1);
    expect(vaultBookEntry.coverDataUrl?.startsWith("data:image/png;base64,")).toBe(true);
    expect(vaultBookEntry.coverColorIndex).toBeGreaterThanOrEqual(0);
    expect(vaultBookEntry.coverColorIndex).toBeLessThanOrEqual(5);

    // 3. Reject invalid magic-byte fake image, oversized image (>5MB), and symlink cover
    const fakePng = join(root, "fake.png");
    writeFileSync(fakePng, "NOT_A_PNG_FILE");
    expect(() => setBookCoverFromFile(standaloneBook, fakePng)).toThrowError(/INVALID_IMAGE|格式无效/);

    const hugePng = join(root, "huge.png");
    const bigBuf = Buffer.alloc(5 * 1024 * 1024 + 64);
    VALID_PNG_1X1.copy(bigBuf, 0);
    writeFileSync(hugePng, bigBuf);
    expect(() => setBookCoverFromFile(standaloneBook, hugePng)).toThrowError(/FILE_TOO_LARGE|5MB/);

    const symImg = join(root, "sym.png");
    symlinkSync(pngPath, symImg);
    expect(() => setBookCoverFromFile(standaloneBook, symImg)).toThrowError(/SYMLINK_FORBIDDEN|符号链接/);

    // Valid cover set & clear on standalone book
    const setRes = setBookCoverFromFile(standaloneBook, pngPath);
    expect(setRes.coverDataUrl.startsWith("data:image/png;base64,")).toBe(true);
    expect(clearBookCover(standaloneBook).cleared).toBe(true);
    expect(listBookshelfCatalog(settingsStore).books.find((b) => b.title === "独立单书")?.coverDataUrl).toBeUndefined();

    // 4. Remove standalone book from shelf -> removed from catalog, files stay untouched on disk!
    const afterRemove = removeBookFromBookshelf(settingsStore, standaloneBook);
    expect(afterRemove.books.some((b) => b.title === "独立单书")).toBe(false);
    expect(existsSync(join(standaloneBook, "正文", "第01章.md"))).toBe(true);

    // Sanitizer deduplicates and rejects null bytes
    expect(sanitizeStandaloneBookPaths([" /tmp/a ", "/tmp/a", "bad\0path", ""])).toEqual(["/tmp/a"]);
  });

  it("exposes API reasoning efforts for arbitrary models (deepseek-flash, qwen3, claude) and passes through Pi & DirectExpansion", async () => {
    expect(DEFAULT_API_REASONING_EFFORTS).toEqual(["off", "low", "medium", "high", "xhigh"]);
    expect(inferSupportedEffortsForApi("deepseek-flash")).toEqual([
      "off",
      "low",
      "medium",
      "high",
      "xhigh"
    ]);
    expect(inferSupportedEffortsForApi("qwen3-235b-a22b")).toEqual([
      "off",
      "low",
      "medium",
      "high",
      "xhigh"
    ]);
    expect(inferSupportedEffortsForApi("claude-sonnet-4-5")).toContain("max");

    const flashHigh = createPiModelFromConnection(
      {
        id: "custom-gw",
        name: "Custom Gateway",
        protocol: "openai",
        baseUrl: "https://gateway.example.com/v1",
        model: "deepseek-flash",
        apiKey: "sk-test",
        hasApiKey: true
      },
      "high"
    );
    expect(flashHigh.thinkingLevel).toBe("high");
    expect(flashHigh.model.reasoning).toBe(true);
    expect(
      (flashHigh.model.compat as { supportsReasoningEffort?: boolean } | undefined)
        ?.supportsReasoningEffort
    ).toBe(true);

    const flashOff = createPiModelFromConnection(
      {
        id: "custom-gw",
        name: "Custom Gateway",
        protocol: "openai",
        baseUrl: "https://gateway.example.com/v1",
        model: "deepseek-flash",
        apiKey: "sk-test",
        hasApiKey: true
      },
      "off"
    );
    expect(flashOff.thinkingLevel).toBe("off");
    // Pi SDK requires model.reasoning === true to emit explicit disable parameters
    // (thinking: { type: "disabled" } / enable_thinking: false) when thinkingLevel === "off".
    expect(flashOff.model.reasoning).toBe(true);

    expect(
      buildDirectExpansionReasoningParams({
        protocol: "openai",
        baseUrl: "https://gateway.example.com/v1",
        maxTokens: 900,
        reasoningEffort: "high"
      })
    ).toEqual({ maxTokens: 4096, extraBody: { reasoning_effort: "high" } });

    expect(
      buildDirectExpansionReasoningParams({
        protocol: "anthropic",
        baseUrl: "https://api.anthropic.com",
        maxTokens: 900,
        reasoningEffort: "medium"
      })
    ).toEqual({
      maxTokens: 6144,
      extraBody: { thinking: { type: "enabled", budget_tokens: 4096 } }
    });

    // End-to-end DirectExpansionEngine sends reasoning_effort when configured on expansionTarget
    const dir = makeTempDir("ns-v05-exp-effort-");
    let capturedBody: Record<string, unknown> = {};
    const srv = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        capturedBody = JSON.parse(body) as Record<string, unknown>;
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "风声穿过长街。" } }] })}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
      });
    });
    openServers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
    const port = (srv.address() as AddressInfo).port;

    const settingsStore = new AppSettingsStore({ settingsPath: join(dir, "settings.json") });
    const vault = new SecretVault({ vaultPath: join(dir, "secrets.vault") });
    const providerManager = new ProviderManager(vault, settingsStore);
    providerManager.saveProfile({
      providerId: "openai",
      apiKey: "sk-test",
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: "deepseek-flash",
      setActive: true
    });
    settingsStore.setChannelTarget("expansion", {
      kind: "builtin-pi",
      providerId: "openai",
      modelId: "deepseek-flash",
      reasoningEffort: "high"
    });

    const engine = new DirectExpansionEngine({ providerManager, settingsStore });
    await engine.generate(
      {
        requestId: "r1",
        chapterTitle: "第01章",
        chapterText: "前文(AI: 补写)后文",
        from: 2,
        to: 10,
        prompt: "补写",
        useMaterials: false,
        cleanBefore: "前文",
        cleanAfter: "后文",
        materials: []
      },
      new AbortController().signal
    );
    expect(capturedBody.reasoning_effort).toBe("high");
  });

  it("triggers handoff on >= 1 chat message with summaryText and persists across turns in AssistantService", async () => {
    expect(HANDOFF_TRIGGER_MIN_CHAT_MESSAGES).toBe(1);

    const oneMsg: AssistantMessage[] = [
      {
        id: "m1",
        kind: "chat",
        role: "user",
        text: "帮我设计第一卷开篇冲突",
        createdAt: "2026-12-02T00:00:00.000Z"
      }
    ];
    const h1 = buildHandoffContext({
      previousTargetSignature: "builtin-pi:ds:deepseek-chat",
      previousTargetLabel: "DeepSeek (deepseek-chat)",
      nextTargetSignature: "builtin-pi:oai:gpt-5",
      nextTargetLabel: "OpenAI (gpt-5)",
      messages: oneMsg
    });
    expect(h1.triggered).toBe(true);
    expect(h1.retainedMessages).toHaveLength(1);
    expect(h1.omittedCount).toBe(0);
    expect(h1.handoffXml).toContain("帮我设计第一卷开篇冲突");
    expect(h1.summaryText).toContain("对话目标");
    expect(h1.summaryText.length).toBeLessThanOrEqual(800);

    // End-to-end AssistantService: 1 turn on model A, switch to model B -> turn 2 triggers handoff
    const dir = makeTempDir("ns-v05-handoff-");
    const srv = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-1",
            choices: [{ delta: { content: "收到，继续推进。" }, finish_reason: "stop" }]
          })}\n\n`
        );
        res.write("data: [DONE]\n\n");
        res.end();
      });
    });
    openServers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
    const port = (srv.address() as AddressInfo).port;

    const store = new AppSettingsStore({ settingsPath: join(dir, "settings.json") });
    const vault = new SecretVault({ vaultPath: join(dir, "v.vault") });
    const providerManager = new ProviderManager(vault, store);
    providerManager.saveProfile({
      providerId: "openai",
      apiKey: "sk-local-test",
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: "model-alpha",
      setActive: true,
      applyTo: "assistant"
    });

    const svc = new AssistantService({
      userDataDir: dir,
      settingsStore: store,
      providerManager,
      harnessRegistry: new HarnessRegistry({ userDataDir: dir }),
      cliRegistry: new CliRegistry({ settingsStore: store }),
      skillsManager: new SkillsManager(join(dir, "skills"))
    });

    await svc.send({ text: "第一轮设定探讨" });
    expect(svc.getState().activeThread.lastTargetSignature).toBe("builtin-pi:openai:model-alpha");

    store.setChannelTarget("assistant", {
      kind: "builtin-pi",
      providerId: "openai",
      modelId: "model-beta"
    });
    const afterSwitch = await svc.send({ text: "第二轮换模型继续" });
    const handoffMsgs = afterSwitch.activeThread.messages.filter((m) => m.kind === "handoff");
    expect(handoffMsgs).toHaveLength(1);
    expect(handoffMsgs[0].handoffMeta?.handoffSummary).toContain("第一轮设定探讨");
    expect(afterSwitch.activeThread.lastTargetSignature).toBe("builtin-pi:openai:model-beta");

    await svc.dispose();
  });

  it("imports skill folders and .zip archives via SkillsManager.importFromPath while blocking symlinks", async () => {
    const dir = makeTempDir("ns-v05-skill-");
    const manager = new SkillsManager(join(dir, "skills-store"));

    const folderSkill = join(dir, "scene-pacing");
    mkdirSync(folderSkill, { recursive: true });
    writeFileSync(
      join(folderSkill, "SKILL.md"),
      "---\nname: scene-pacing\ndescription: 场景节奏提示\n---\n",
      "utf8"
    );

    const resFolder = await manager.importFromPath(folderSkill, "book-1");
    expect(resFolder.imported.id).toBe("scene-pacing");
    expect(resFolder.overview.skills).toHaveLength(1);

    const zip = new JSZip();
    zip.file("dialog-polish/SKILL.md", "---\nname: dialog-polish\ndescription: 对话打磨\n---\n");
    const zipPath = join(dir, "dialog-polish.zip");
    writeFileSync(zipPath, await zip.generateAsync({ type: "nodebuffer" }));

    const resZip = await manager.importFromPath(zipPath, "book-1");
    expect(resZip.imported.id).toBe("dialog-polish");
    expect(resZip.overview.skills).toHaveLength(2);

    const linkPath = join(dir, "symlink-skill");
    symlinkSync(folderSkill, linkPath);
    await expect(manager.importFromPath(linkPath)).rejects.toThrowError(/符号链接/);
    await expect(manager.importFromPath(join(dir, "missing.txt"))).rejects.toThrow();
  });
});

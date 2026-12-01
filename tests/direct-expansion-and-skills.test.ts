import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import {
  isSkillReadAutoApproved,
  isSkillToolCallAutoApproved,
  SkillsManager
} from "../src/main/agent/skills-manager";
import { parseAnthropicSse } from "../src/main/llm/sse-stream";
import { readZipEntryWithBudget } from "../src/main/book/zip-budget";
import { DirectExpansionEngine } from "../src/main/llm/direct-expansion";
import { ProviderManager } from "../src/main/llm/provider-presets";
import { parseReferenceFile } from "../src/main/reference/txt-epub-importer";
import { SecretVault } from "../src/main/secret-vault";
import { AppSettingsStore } from "../src/main/workspace/app-settings-store";

const tempDirs: string[] = [];
const openServers: Server[] = [];

function makeTempDir(prefix: string): string {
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
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("DirectExpansionEngine, SkillsManager, and SSE guards", () => {
  it("streams OpenAI SSE expansion, trims repeated boundary sentences, supports AbortSignal, and falls back to ACP without API key", async () => {
    const dir = makeTempDir("ns-m3-expand-");
    const vault = new SecretVault({ vaultPath: join(dir, "secrets.vault") });
    const settingsStore = new AppSettingsStore({ settingsPath: join(dir, "settings.json") });
    const providerManager = new ProviderManager(vault, settingsStore);

    // 1. Mock SSE Server
    const sseServer = createServer((req, res) => {
      if (req.url?.endsWith("/chat/completions")) {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
          res.flushHeaders();
          const isSlow = body.includes("SLOW_EXPAND");
          const chunks = isSlow
            ? ["慢速首句。", "等待取消"]
            : [
                "暴雨夜，少年推开了破庙的木门。",
                "潮湿的霉味扑面而来，烛火在风中摇曳。",
                "他握紧了手中的残剑。"
              ];

          let i = 0;
          const timer = setInterval(() => {
            if (res.writableEnded || res.destroyed) {
              clearInterval(timer);
              return;
            }
            if (i < chunks.length) {
              res.write(
                `data: ${JSON.stringify({ choices: [{ delta: { content: chunks[i++] } }] })}\n\n`
              );
            } else if (!isSlow) {
              clearInterval(timer);
              res.write("data: [DONE]\n\n");
              res.end();
            }
          }, isSlow ? 80 : 10);
          res.on("close", () => clearInterval(timer));
        });
      }
    });
    openServers.push(sseServer);
    await new Promise<void>((resolve) => sseServer.listen(0, "127.0.0.1", () => resolve()));
    const port = (sseServer.address() as AddressInfo).port;

    // 2. Without API key -> fallback to ACP
    let fallbackCalled = false;
    const engineWithFallback = new DirectExpansionEngine({
      providerManager,
      acpFallback: async ({ onChunk }) => {
        fallbackCalled = true;
        onChunk("风声骤紧，");
        onChunk("檐角水滴滑落。");
        return { text: "风声骤紧，檐角水滴滑落。", provider: "mock-acp" };
      }
    });

    const chapterText = "暴雨夜，少年推开了破庙的木门。(AI: 描写室内氛围)他握紧了手中的残剑。";
    const from = chapterText.indexOf("(");
    const to = chapterText.indexOf(")") + 1;

    const acpRes = await engineWithFallback.generate(
      {
        requestId: "req-acp",
        chapterTitle: "第01章",
        chapterText,
        from,
        to,
        prompt: "描写室内氛围",
        useMaterials: false,
        cleanBefore: "暴雨夜，少年推开了破庙的木门。",
        cleanAfter: "他握紧了手中的残剑。",
        materials: []
      },
      new AbortController().signal
    );
    expect(fallbackCalled).toBe(true);
    expect(acpRes.text).toBe("风声骤紧，檐角水滴滑落。");
    expect(acpRes.provider).toBe("mock-acp");

    // 3. Configure local OpenAI SSE endpoint + API Key -> streaming + duplicate context trimming
    providerManager.saveProfile({
      providerId: "openai",
      apiKey: "sk-test-local-1234",
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: "gpt-test",
      setActive: true
    });
    const settingsOnDisk = readFileSync(settingsStore.settingsPath, "utf8");
    expect(settingsOnDisk).not.toContain("sk-test-local-1234");

    const streamed: string[] = [];
    const directRes = await engineWithFallback.generate(
      {
        requestId: "req-sse",
        chapterTitle: "第01章",
        chapterText,
        from,
        to,
        prompt: "描写室内氛围",
        useMaterials: false,
        cleanBefore: "暴雨夜，少年推开了破庙的木门。",
        cleanAfter: "他握紧了手中的残剑。",
        materials: []
      },
      new AbortController().signal,
      (ev) => streamed.push(ev.chunk)
    );
    expect(streamed.length).toBeGreaterThanOrEqual(2);
    expect(directRes.text).toBe("潮湿的霉味扑面而来，烛火在风中摇曳。");

    // 4. AbortSignal cancels streaming request
    const abortCtrl = new AbortController();
    setTimeout(() => abortCtrl.abort(), 40);
    await expect(
      engineWithFallback.generate(
        {
          requestId: "req-abort",
          chapterTitle: "第01章",
          chapterText: "SLOW_EXPAND (AI: 慢速)",
          from: 12,
          to: 22,
          prompt: "慢速",
          useMaterials: false,
          cleanBefore: "SLOW_EXPAND",
          cleanAfter: "",
          materials: []
        },
        abortCtrl.signal
      )
    ).rejects.toThrow();
  });

  it("imports folder & zip skills, syncs to .agents/skills, and enforces realpath read-only auto-approval", async () => {
    const dir = makeTempDir("ns-m3-skills-");
    const skillsDir = join(dir, "skills-store");
    const manager = new SkillsManager(skillsDir);

    // Import folder skill
    const srcFolder = join(dir, "my-style-skill");
    mkdirSync(join(srcFolder, "references"), { recursive: true });
    writeFileSync(
      join(srcFolder, "SKILL.md"),
      "---\nname: pace-guide\ndescription: 节奏参考容器\n---\n\n# 节奏参考\n",
      "utf8"
    );
    writeFileSync(join(srcFolder, "references", "pacing.md"), "# Pacing\n", "utf8");

    const folderSkill = manager.importFolder(srcFolder);
    expect(folderSkill.id).toBe("my-style-skill");
    expect(folderSkill.files).toContain("SKILL.md");
    expect(folderSkill.files).toContain("references/pacing.md");

    // Import zip skill
    const zip = new JSZip();
    zip.file("dialogue-craft/SKILL.md", "---\nname: dialogue-craft\ndescription: 对话打磨\n---\n");
    zip.file("dialogue-craft/references/tips.md", "# Tips\n");
    const zipPath = join(dir, "dialogue-craft.zip");
    writeFileSync(zipPath, await zip.generateAsync({ type: "nodebuffer" }));

    const zipSkill = await manager.importZip(zipPath);
    expect(zipSkill.id).toBe("dialogue-craft");

    // Sync to session cwd
    const sessionCwd = join(dir, "session-cwd");
    const enabledIds = manager.getEnabledSkillIds("book-a");
    const synced = manager.syncWorkspaceSkills(sessionCwd, enabledIds);
    expect(synced).toHaveLength(2);

    const skillRoot = join(sessionCwd, ".agents", "skills");
    const validFile = join(skillRoot, "my-style-skill", "references", "pacing.md");
    const outsideFile = join(dir, "secret.txt");
    writeFileSync(outsideFile, "top secret", "utf8");

    expect(isSkillReadAutoApproved(validFile, [skillRoot], sessionCwd)).toBe(true);
    expect(isSkillReadAutoApproved(".agents/skills/dialogue-craft/SKILL.md", [skillRoot], sessionCwd)).toBe(true);
    expect(isSkillReadAutoApproved(outsideFile, [skillRoot], sessionCwd)).toBe(false);
    expect(isSkillReadAutoApproved("../../secret.txt", [skillRoot], sessionCwd)).toBe(false);

    // Symlink escape must be blocked via realpathSync
    const symlinkEscape = join(skillRoot, "my-style-skill", "escape.md");
    symlinkSync(outsideFile, symlinkEscape);
    expect(isSkillReadAutoApproved(symlinkEscape, [skillRoot], sessionCwd)).toBe(false);

    // Write tool call must NEVER be auto-approved even inside skill directory
    expect(
      isSkillToolCallAutoApproved(sessionCwd, {
        name: "read_file",
        kind: "read",
        rawInput: { path: ".agents/skills/my-style-skill/SKILL.md" }
      })
    ).toBe(true);
    expect(
      isSkillToolCallAutoApproved(sessionCwd, {
        name: "write_file",
        kind: "edit",
        rawInput: { path: ".agents/skills/my-style-skill/SKILL.md" }
      })
    ).toBe(false);
  });

  it("rejects truncated expansion SSE streams with STREAM_TRUNCATED (M2)", async () => {
    const dir = makeTempDir("ns-m2-sse-");
    const vault = new SecretVault({ vaultPath: join(dir, "secrets.vault") });
    const settingsStore = new AppSettingsStore({ settingsPath: join(dir, "settings.json") });
    const providerManager = new ProviderManager(vault, settingsStore);

    const srv = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
        res.flushHeaders();
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "半截正文" } }] })}\n\n`);
        res.end(); // EOF without [DONE] or finish_reason
      });
    });
    openServers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
    const port = (srv.address() as AddressInfo).port;

    providerManager.saveProfile({
      providerId: "openai",
      apiKey: "sk-test",
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: "gpt-test",
      setActive: true
    });
    const engine = new DirectExpansionEngine({ providerManager });

    await expect(
      engine.generate(
        {
          requestId: "req-trunc",
          chapterTitle: "第01章",
          chapterText: "前文(AI: 扩写)后文",
          from: 2,
          to: 10,
          prompt: "扩写",
          useMaterials: false,
          cleanBefore: "前文",
          cleanAfter: "后文",
          materials: []
        },
        new AbortController().signal
      )
    ).rejects.toMatchObject({ code: "STREAM_TRUNCATED" });
  });

  it("enforces file/zip limits (M5)", async () => {
    const dir = makeTempDir("ns-m5-limits-");

    // M5: Reference importer rejects symlink and EPUB exceeding entry limit
    const targetTxt = join(dir, "real.txt");
    writeFileSync(targetTxt, "正文内容", "utf8");
    const linkTxt = join(dir, "link.txt");
    symlinkSync(targetTxt, linkTxt);
    await expect(parseReferenceFile(linkTxt)).rejects.toThrow(/符号链接/);

    const hugeEntriesZip = new JSZip();
    for (let i = 0; i < 2005; i++) {
      hugeEntriesZip.file(`item-${i}.txt`, "x");
    }
    const bigEpubPath = join(dir, "too-many.epub");
    writeFileSync(bigEpubPath, await hugeEntriesZip.generateAsync({ type: "nodebuffer" }));
    await expect(parseReferenceFile(bigEpubPath)).rejects.toThrow(/条目数超过上限/);

    // M5: SkillsManager rejects symlink zip & excessive entry count
    const manager = new SkillsManager(join(dir, "skills"));
    const realZip = join(dir, "skill.zip");
    const skillZip = new JSZip();
    skillZip.file("s/SKILL.md", "---\nname: s\n---\n");
    writeFileSync(realZip, await skillZip.generateAsync({ type: "nodebuffer" }));
    const linkZip = join(dir, "link-skill.zip");
    symlinkSync(realZip, linkZip);
    await expect(manager.importZip(linkZip)).rejects.toThrow(/符号链接/);

    const tooManySkillZip = new JSZip();
    tooManySkillZip.file("s/SKILL.md", "---\nname: s\n---\n");
    for (let i = 0; i < 505; i++) {
      tooManySkillZip.file(`s/f-${i}.md`, "hi");
    }
    const tooManySkillPath = join(dir, "too-many-skill.zip");
    writeFileSync(tooManySkillPath, await tooManySkillZip.generateAsync({ type: "nodebuffer" }));
    await expect(manager.importZip(tooManySkillPath)).rejects.toThrow(/条目数超过/);
  });

  it("enforces streaming zip/folder budgets (F9) and strict Anthropic message_stop ordering", async () => {
    const dir = makeTempDir("ns-f6-f9-");

    // F9: Streaming zip budget catches oversized entry & counts directory entries
    const manager = new SkillsManager(join(dir, "skills-budget"));
    const hugeEntryZip = new JSZip();
    hugeEntryZip.file("big/SKILL.md", "---\nname: big\n---\n");
    hugeEntryZip.file("big/huge.txt", "A".repeat(6 * 1024 * 1024));
    const hugeZipPath = join(dir, "huge-entry.zip");
    writeFileSync(
      hugeZipPath,
      await hugeEntryZip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" })
    );
    await expect(manager.importZip(hugeZipPath)).rejects.toThrow(/超过 5MB 上限/);

    const manyDirsZip = new JSZip();
    manyDirsZip.file("s/SKILL.md", "---\nname: s\n---\n");
    for (let i = 0; i < 505; i++) {
      manyDirsZip.folder(`s/empty-dir-${i}`);
    }
    const manyDirsZipPath = join(dir, "many-dirs.zip");
    writeFileSync(manyDirsZipPath, await manyDirsZip.generateAsync({ type: "nodebuffer" }));
    await expect(manager.importZip(manyDirsZipPath)).rejects.toThrow(/条目数超过/);

    // Round 3 F6: message_stop arriving BEFORE content_block_stop must be marked incomplete
    const outOfOrderBody = [
      `data: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } })}\n\n`,
      `data: ${JSON.stringify({ type: "message_stop" })}\n\n`,
      `data: ${JSON.stringify({ type: "content_block_stop", index: 0 })}\n\n`
    ].join("");
    const outOfOrderResp = new Response(outOfOrderBody, {
      headers: { "content-type": "text/event-stream" }
    });
    const outOfOrderRes = await parseAnthropicSse(outOfOrderResp, new AbortController().signal);
    expect(outOfOrderRes.completed).toBe(false);

    // Round 3 F9: readZipEntryWithBudget rejects upfront on header size or aborts internal worker on tight budget
    const bombZip = new JSZip();
    bombZip.file("payload.txt", "Z".repeat(256 * 1024));
    const bombBuf = await bombZip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
    const loadedBomb = await JSZip.loadAsync(bombBuf);
    const bombEntry = loadedBomb.file("payload.txt")!;
    await expect(
      readZipEntryWithBudget(bombEntry, {
        maxEntryBytes: 1024,
        remainingTotalBytes: 2048,
        label: "TEST"
      })
    ).rejects.toThrow(/超过/);

    // F9: importFolder rejects symlinks and excessive entry count before copying
    const symSkillFolder = join(dir, "sym-skill");
    mkdirSync(symSkillFolder, { recursive: true });
    writeFileSync(join(symSkillFolder, "SKILL.md"), "---\nname: sym\n---\n", "utf8");
    const outsideSecret = join(dir, "outside.txt");
    writeFileSync(outsideSecret, "secret", "utf8");
    symlinkSync(outsideSecret, join(symSkillFolder, "link.txt"));
    expect(() => manager.importFolder(symSkillFolder)).toThrow(/符号链接/);

    const hugeEpubZip = new JSZip();
    hugeEpubZip.file("META-INF/container.xml", '<container><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>');
    hugeEpubZip.file("content.opf", '<package><metadata><dc:title>Test</dc:title></metadata><manifest><item id="c1" href="ch1.html" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>');
    hugeEpubZip.file("ch1.html", `<p>${"B".repeat(11 * 1024 * 1024)}</p>`);
    const hugeEpubPath = join(dir, "huge-chapter.epub");
    writeFileSync(
      hugeEpubPath,
      await hugeEpubZip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" })
    );
    await expect(parseReferenceFile(hugeEpubPath)).rejects.toThrow(/超过 10MB 上限/);
  });
});

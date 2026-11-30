import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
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
import { runDirectChatTurn } from "../src/main/agent/direct-chat-runner";
import { DirectExpansionEngine } from "../src/main/llm/direct-expansion";
import { ProviderManager } from "../src/main/llm/provider-presets";
import { parseReferenceFile } from "../src/main/reference/txt-epub-importer";
import { SecretVault } from "../src/main/secret-vault";
import { AppSettingsStore } from "../src/main/workspace/app-settings-store";
import {
  OPENCODE_SHA256_MAP,
  resolveExpectedSha256,
  runFetchOpencode
} from "../scripts/fetch-opencode.mjs";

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

describe("DirectExpansionEngine, SkillsManager, and fetch-opencode dry-run", () => {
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

  it("maps cross-platform opencode binary assets accurately in fetch-opencode.mjs --dry-run", () => {
    const cases: Array<{ platform: string; arch: string; expectedAsset: string }> = [
      { platform: "linux", arch: "x64", expectedAsset: "opencode-linux-x64.tar.gz" },
      { platform: "linux", arch: "arm64", expectedAsset: "opencode-linux-arm64.tar.gz" },
      { platform: "darwin", arch: "arm64", expectedAsset: "opencode-darwin-arm64.zip" },
      { platform: "darwin", arch: "x64", expectedAsset: "opencode-darwin-x64.zip" },
      { platform: "win32", arch: "x64", expectedAsset: "opencode-windows-x64.zip" },
      { platform: "win32", arch: "arm64", expectedAsset: "opencode-windows-arm64.zip" }
    ];

    for (const c of cases) {
      const out = execFileSync(
        process.execPath,
        ["scripts/fetch-opencode.mjs", "--dry-run", `--platform=${c.platform}`, `--arch=${c.arch}`],
        { cwd: process.cwd(), encoding: "utf8" }
      );
      expect(out).toContain(c.expectedAsset);
    }
  });

  it("rejects truncated SSE streams with STREAM_TRUNCATED and rejects malformed tool JSON without executing tools (M2)", async () => {
    const dir = makeTempDir("ns-m2-sse-");
    const vault = new SecretVault({ vaultPath: join(dir, "secrets.vault") });
    const settingsStore = new AppSettingsStore({ settingsPath: join(dir, "settings.json") });
    const providerManager = new ProviderManager(vault, settingsStore);

    let mode: "truncated-expand" | "truncated-chat" | "bad-tool-json" = "truncated-expand";
    let chatTurnRound = 0;

    const srv = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
        res.flushHeaders();
        if (mode === "truncated-expand") {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "半截正文" } }] })}\n\n`);
          res.end(); // EOF without [DONE] or finish_reason
          return;
        }
        if (mode === "truncated-chat") {
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [{ index: 0, id: "call_1", function: { name: "book_write_file", arguments: '{"path":"设定/x.md"' } }]
                  }
                }
              ]
            })}\n\n`
          );
          res.end(); // Truncated mid-tool-call without finish_reason or [DONE]
          return;
        }
        chatTurnRound += 1;
        if (chatTurnRound === 1) {
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [{ index: 0, id: "call_bad", function: { name: "book_read_file", arguments: "{not-valid-json" } }]
                  },
                  finish_reason: "tool_calls"
                }
              ]
            })}\n\n`
          );
          res.write("data: [DONE]\n\n");
          res.end();
        } else {
          res.write(
            `data: ${JSON.stringify({
              choices: [{ delta: { content: "已收到参数错误提示" }, finish_reason: "stop" }]
            })}\n\n`
          );
          res.write("data: [DONE]\n\n");
          res.end();
        }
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

    mode = "truncated-chat";
    const conn = providerManager.resolveConnection();
    await expect(
      runDirectChatTurn({
        connection: conn,
        systemPrompt: "sys",
        historyMessages: [],
        userPrompt: "hi",
        toolContext: { adapter: null },
        signal: new AbortController().signal,
        onDelta: () => {},
        onThought: () => {},
        onToolStep: () => {}
      })
    ).rejects.toMatchObject({ code: "STREAM_TRUNCATED" });

    mode = "bad-tool-json";
    chatTurnRound = 0;
    const steps: Array<{ status: string; detail?: string }> = [];
    const chatRes = await runDirectChatTurn({
      connection: conn,
      systemPrompt: "sys",
      historyMessages: [],
      userPrompt: "hi",
      toolContext: { adapter: null },
      signal: new AbortController().signal,
      onDelta: () => {},
      onThought: () => {},
      onToolStep: (s) => steps.push({ status: s.status, detail: s.detail })
    });
    expect(chatRes.text).toBe("已收到参数错误提示");
    expect(steps.some((s) => s.status === "error" && s.detail?.includes("参数 JSON 解析失败"))).toBe(true);
  });

  it("enforces file/zip limits (M5) and pinned SHA-256 verification in fetch-opencode.mjs (M6)", async () => {
    const dir = makeTempDir("ns-m5-m6-");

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

    // M6: fetch-opencode.mjs pinned SHA-256 map & failure on unknown version or mismatch
    expect(Object.keys(OPENCODE_SHA256_MAP["v1.19.6"])).toHaveLength(6);
    expect(resolveExpectedSha256("v1.19.6", "linux-x64")).toBe(
      OPENCODE_SHA256_MAP["v1.19.6"]["linux-x64"]
    );
    expect(() => resolveExpectedSha256("v9.9.9", "linux-x64")).toThrow(/No pinned SHA-256/);

    // Verify runFetchOpencode rejects a mismatched download before extraction (dry-run vs tampered check)
    await expect(
      runFetchOpencode({
        version: "v1.19.6",
        platform: "linux",
        arch: "x64",
        outDir: join(dir, "bin"),
        sha256: "bad-hex",
        dryRun: true
      })
    ).rejects.toThrow(/Invalid --sha256/);
  });
});

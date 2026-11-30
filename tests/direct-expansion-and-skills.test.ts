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
import { DirectExpansionEngine } from "../src/main/llm/direct-expansion";
import { ProviderManager } from "../src/main/llm/provider-presets";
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
});

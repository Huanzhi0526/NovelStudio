import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assertSafeCliModelId } from "../src/main/agent/cli-drivers/types";
import { resolveScopedBook } from "../src/main/ipc/editor-ipc";
import { ApiConnectionManager } from "../src/main/llm/api-connection-manager";
import { fetchRemoteApiModels } from "../src/main/llm/api-connection-http";
import { isValidEndpointBaseUrl } from "../src/main/llm/provider-presets";
import { SecretVault } from "../src/main/secret-vault";
import { AppSettingsStore } from "../src/main/workspace/app-settings-store";
import {
  applyInlineColorToRange,
  computeHeadingFoldRange,
  findLineColorTagRanges,
  getLineHeadingLevel,
  stripInlineColorTags
} from "../src/shared/editor-formatting";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const d of tempDirs.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
});

describe("M4 review security & editor regressions", () => {
  it("pins Electron userData to APP_USER_DATA_DIR_NAME ('Novel Studio') and validates release tag vs package version", () => {
    const brandSrc = readFileSync(resolve("src/shared/brand.ts"), "utf8");
    expect(brandSrc).toContain('export const APP_USER_DATA_DIR_NAME = "Novel Studio"');
    const mainSrc = readFileSync(resolve("src/main/index.ts"), "utf8");
    const windowMgrSrc = readFileSync(resolve("src/main/bootstrap/window-manager.ts"), "utf8");
    const ipcWiringSrc = readFileSync(resolve("src/main/bootstrap/ipc-wiring.ts"), "utf8");
    expect(mainSrc).toContain('app.setPath("userData", join(app.getPath("appData"), APP_USER_DATA_DIR_NAME))');
    expect(windowMgrSrc).toContain("broadcastToBookWindows");
    expect(ipcWiringSrc).toContain("broadcastToBookWindows");

    const releaseYml = readFileSync(resolve(".github/workflows/release.yml"), "utf8");
    expect(releaseYml).toContain("Verify release tag matches package version");
    expect(releaseYml).toContain("GITHUB_REF_NAME !== expected");
  });

  it("rejects subdirectories, hidden dirs, mismatched bookId/bookRoot, and symlinked books in resolveScopedBook", () => {
    const vaultRoot = makeTempDir("ns-m4-scope-vault-");
    const bookDir = join(vaultRoot, "星河远征");
    const manuscriptDir = join(bookDir, "正文");
    const hiddenDir = join(vaultRoot, ".novel-studio");
    const outsideDir = makeTempDir("ns-m4-outside-");
    mkdirSync(manuscriptDir, { recursive: true });
    mkdirSync(hiddenDir, { recursive: true });

    // Legitimate top-level book succeeds
    const valid = resolveScopedBook(() => vaultRoot, {
      bookId: "星河远征",
      bookRoot: bookDir
    });
    expect(valid.bookId).toBe("星河远征");

    // Rejects 正文/ subdirectory posed as bookRoot
    expect(() =>
      resolveScopedBook(() => vaultRoot, {
        bookRoot: manuscriptDir
      })
    ).toThrow(/顶层作品目录/);

    // Rejects hidden folder posed as bookRoot
    expect(() =>
      resolveScopedBook(() => vaultRoot, {
        bookRoot: hiddenDir
      })
    ).toThrow(/顶层作品目录/);

    // Rejects mismatched bookId + bookRoot
    const book2 = join(vaultRoot, "第二部");
    mkdirSync(join(book2, "正文"), { recursive: true });
    expect(() =>
      resolveScopedBook(() => vaultRoot, {
        bookId: "星河远征",
        bookRoot: book2
      })
    ).toThrow(/不匹配/);

    // Rejects symlinked book entry pointing outside workspace
    if (process.platform !== "win32") {
      const linkBook = join(vaultRoot, "伪装符号链接");
      symlinkSync(outsideDir, linkBook, "dir");
      expect(() =>
        resolveScopedBook(() => vaultRoot, {
          bookId: "伪装符号链接"
        })
      ).toThrow();
    }

    // Single-book mode rejects 正文/ subdir as bookRoot
    expect(() =>
      resolveScopedBook(() => bookDir, {
        bookRoot: manuscriptDir
      })
    ).toThrow(/根目录/);
  });

  it("blocks stored API key exfiltration across modified URL/protocol, rejects query URLs, and cleans deleted last connection", async () => {
    expect(isValidEndpointBaseUrl("https://api.example.com/v1?token=secret")).toBe(false);
    expect(isValidEndpointBaseUrl("https://api.example.com/v1#frag")).toBe(false);
    expect(isValidEndpointBaseUrl("https://api.example.com/v1")).toBe(true);

    const dir = makeTempDir("ns-m4-api-sec-");
    const settingsStore = new AppSettingsStore({ settingsPath: join(dir, "settings.json") });
    const vault = new SecretVault({ vaultPath: join(dir, "secrets.vault") });
    const mgr = new ApiConnectionManager(vault, settingsStore);

    mgr.saveConnection({
      id: "my-openai",
      name: "My OpenAI",
      protocol: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-secret-value-123456",
      enabledModels: ["gpt-4o"],
      defaultModel: "gpt-4o",
      applyTo: "both"
    });

    // Rejects invalid connection ID without leaving orphaned vault secrets
    expect(() =>
      mgr.saveConnection({
        id: "bad id/with spaces!",
        name: "Bad",
        protocol: "openai",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-orphan-999",
        enabledModels: ["gpt-4o"],
        defaultModel: "gpt-4o"
      })
    ).toThrow(/标识格式无效/);
    expect(vault.get("api-conn:bad id/with spaces!:apiKey")).toBeNull();

    // Rejects silent key reuse when URL changes in fetchModels, testConnection, and saveConnection
    await expect(
      mgr.fetchModels({
        id: "my-openai",
        protocol: "openai",
        baseUrl: "https://evil.example.com/v1"
      })
    ).rejects.toThrow(/重新填写 API 密钥/);

    const testMismatch = await mgr.testConnection({
      id: "my-openai",
      protocol: "anthropic",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o"
    });
    expect(testMismatch.ok).toBe(false);
    expect(testMismatch.errorCode).toBe("KEY_REENTRY_REQUIRED");

    expect(() =>
      mgr.saveConnection({
        id: "my-openai",
        name: "My OpenAI",
        protocol: "openai",
        baseUrl: "https://evil.example.com/v1",
        enabledModels: ["gpt-4o"],
        defaultModel: "gpt-4o"
      })
    ).toThrow(/重新填写 API 密钥/);

    // Enforces redirect: "error" and response byte limit on fetchRemoteApiModels
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("x".repeat(3 * 1024 * 1024), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    );
    await expect(
      fetchRemoteApiModels({
        protocol: "openai",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-secret-value-123456"
      })
    ).rejects.toThrow(/响应体过大/);
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://api.openai.com/v1/models",
      expect.objectContaining({ redirect: "error" })
    );

    // Deleting the last connection clears assistantTarget/expansionTarget without reviving deepseek
    const remaining = mgr.deleteConnection("my-openai");
    expect(remaining).toEqual([]);
    const loaded = settingsStore.load();
    expect(loaded.assistantTarget?.connectionId).toBeUndefined();
    expect(loaded.assistantTarget?.providerId).toBeUndefined();
    expect(loaded.assistantTarget?.modelId).toBe("");
    expect(loaded.expansionTarget?.modelId).toBe("");
  });

  it("rejects option-like CLI model IDs", () => {
    expect(() => assertSafeCliModelId("--dangerously-skip-permissions")).toThrow(/不安全字符/);
    expect(() => assertSafeCliModelId("gpt-5\n--evil")).toThrow(/不安全字符/);
    expect(assertSafeCliModelId("gemini-4-neon")).toBe("gemini-4-neon");
  });

  it("preserves nested plain spans, skips heading prefixes/frontmatter on color mark, and ignores code-fence headings in fold", () => {
    // Nested plain <span> inside controlled color span
    const nested = '<span data-ns-color="red">前文<span class="note">内层</span>后文</span>';
    expect(stripInlineColorTags(nested)).toBe('前文<span class="note">内层</span>后文');
    const ranges = findLineColorTagRanges(nested);
    expect(ranges).toHaveLength(1);
    expect(nested.slice(ranges[0].openTo, ranges[0].closeFrom)).toBe(
      '前文<span class="note">内层</span>后文'
    );

    // 4-space indented line is not a heading
    expect(getLineHeadingLevel("    # not a heading")).toBe(0);
    expect(getLineHeadingLevel("   ## valid heading")).toBe(2);

    // Heading fold ignores `# comment` inside fenced code block
    const lines = [
      "# 第一卷",
      "正文开篇",
      "```python",
      "# 这是代码注释不是一级标题",
      "print(1)",
      "```",
      "卷尾段落",
      "# 第二卷"
    ];
    expect(computeHeadingFoldRange(lines, 0)).toEqual({ fromLine: 0, toLine: 6 });
    expect(computeHeadingFoldRange(lines, 3)).toBeNull();

    // Applying color to a heading line + frontmatter preserves heading syntax and frontmatter
    const doc = "---\ntitle: 测试\n---\n## 第一章 风起\n普通正文";
    const colored = applyInlineColorToRange(doc, 0, doc.length, "blue");
    expect(colored.doc).toBe(
      '---\ntitle: 测试\n---\n## <span data-ns-color="blue">第一章 风起</span>\n<span data-ns-color="blue">普通正文</span>'
    );
  });
});

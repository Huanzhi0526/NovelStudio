import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildWorkspaceSnapshot } from "../src/main/book/workspace-fs";
import { reorderBookDirectory, sortEntriesWithOrder } from "../src/main/book/workspace-order";
import { scaffoldBookFolder } from "../src/main/book/workspace-scope";
import { buildExpansionPayload, EXPANSION_SYSTEM_PROMPT } from "../src/main/llm/direct-expansion";
import { AppSettingsStore } from "../src/main/workspace/app-settings-store";
import { createBookshelfBook, listBookshelfCatalog } from "../src/main/workspace/bookshelf-catalog";
import {
  DEFAULT_VAULT_FOLDER_NAME,
  ensureDefaultPrimaryVault,
  resolveDefaultVaultPath,
  seedDemoBookInDefaultPrimaryVault
} from "../src/main/workspace/default-vault-path";
import { normalizeAppSettingsObject } from "../src/main/workspace/settings-normalizer";

const tempDirs: string[] = [];

function makeTempDir(prefix = "ns-v080-m4-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("v0.8.0 M4: Default Vault Lazy Init, Workspace Order & Expansion Style Prompt", () => {
  it("resolves default vault path cross-platform without touching disk and lazily initializes on first book or demo creation", () => {
    const root = makeTempDir();
    const docsDir = join(root, "CustomDocs");
    mkdirSync(docsDir, { recursive: true });

    const viaDocs = resolveDefaultVaultPath({ documentsDir: docsDir });
    expect(viaDocs).toBe(join(docsDir, DEFAULT_VAULT_FOLDER_NAME));
    expect(existsSync(viaDocs)).toBe(false);

    const homeWithoutDocs = join(root, "home-no-docs");
    mkdirSync(homeWithoutDocs, { recursive: true });
    const viaHomeFallback = resolveDefaultVaultPath({ homeDir: homeWithoutDocs });
    expect(viaHomeFallback).toBe(join(homeWithoutDocs, DEFAULT_VAULT_FOLDER_NAME));
    expect(existsSync(viaHomeFallback)).toBe(false);

    const homeWithDocs = join(root, "home-with-docs");
    mkdirSync(join(homeWithDocs, "Documents"), { recursive: true });
    const viaHomeDocs = resolveDefaultVaultPath({ homeDir: homeWithDocs });
    expect(viaHomeDocs).toBe(join(homeWithDocs, "Documents", DEFAULT_VAULT_FOLDER_NAME));
    expect(existsSync(viaHomeDocs)).toBe(false);

    const settingsStore = new AppSettingsStore({ settingsPath: join(root, "settings.json") });
    const initialCatalog = listBookshelfCatalog(settingsStore);
    expect(initialCatalog.primaryVaultPath).toBeNull();
    expect(initialCatalog.defaultVaultName).toBe(DEFAULT_VAULT_FOLDER_NAME);
    expect(initialCatalog.defaultVaultPath?.endsWith(DEFAULT_VAULT_FOLDER_NAME)).toBe(true);

    // First book creation without parentDir lazily creates & binds primaryVaultPath
    const created = createBookshelfBook(
      settingsStore,
      { title: "星海远征" },
      { defaultVaultOptions: { homeDir: homeWithDocs } }
    );
    const expectedRealVault = realpathSync(viaHomeDocs);
    expect(existsSync(expectedRealVault)).toBe(true);
    expect(created.workspaceRoot).toBe(expectedRealVault);
    expect(created.bookId).toBe("星海远征");
    expect(settingsStore.load().primaryVaultPath).toBe(expectedRealVault);
    expect(created.catalog.primaryVaultPath).toBe(expectedRealVault);
    expect(created.catalog.defaultVaultPath).toBeUndefined();
    expect(created.catalog.books.some((b) => b.title === "星海远征")).toBe(true);

    // Rejects default vault creation inside a protected book directory
    const singleBookRoot = join(root, "single-book");
    mkdirSync(join(singleBookRoot, "正文"), { recursive: true });
    const protectedSettings = new AppSettingsStore({
      settingsPath: join(root, "settings-protected.json")
    });
    expect(() =>
      ensureDefaultPrimaryVault(protectedSettings, { documentsDir: join(singleBookRoot, "正文") })
    ).toThrow(/FORBIDDEN_BOOK_PARENT|SINGLE_BOOK_MODE|正文目录/);

    // Demo vault seeding binds primaryVaultPath and produces a primary-vault demo book
    const demoHome = join(root, "demo-home");
    mkdirSync(join(demoHome, "Documents"), { recursive: true });
    const demoSettings = new AppSettingsStore({ settingsPath: join(root, "settings-demo.json") });
    const demoVault = seedDemoBookInDefaultPrimaryVault(demoSettings, { homeDir: demoHome });
    expect(demoSettings.load().primaryVaultPath).toBe(demoVault);
    const demoCatalog = listBookshelfCatalog(demoSettings);
    expect(demoCatalog.books.some((b) => b.title === "青萍风起" && b.source === "primary-vault")).toBe(
      true
    );
  });

  it("sorts book root creative folders in intuitive default order and respects manual order.json overrides", () => {
    const rawEntries = [
      { name: "设定", isDir: true },
      { name: "杂项", isDir: true },
      { name: "资料", isDir: true },
      { name: "人物", isDir: true },
      { name: "大纲", isDir: true },
      { name: "正文", isDir: true },
      { name: "README.md", isDir: false }
    ];

    const defaultSorted = sortEntriesWithOrder(rawEntries, undefined, { dirKey: "." }).map(
      (e) => e.name
    );
    expect(defaultSorted).toEqual(["正文", "大纲", "人物", "设定", "资料", "杂项", "README.md"]);

    // Without explicit dirKey: ".", heuristic priority is NOT applied (prevents false positives in nested folders)
    const noDirKeySorted = sortEntriesWithOrder(rawEntries, undefined).map((e) => e.name);
    expect(noDirKeySorted.indexOf("大纲")).toBeLessThan(noDirKeySorted.indexOf("正文"));

    // Non-root directory does not apply book root folder priority
    const subSorted = sortEntriesWithOrder(
      [
        { name: "设定", isDir: true },
        { name: "正文", isDir: true }
      ],
      undefined,
      { dirKey: "大纲" }
    ).map((e) => e.name);
    expect(subSorted).toEqual(["正文", "设定"].sort((a, b) => a.localeCompare(b, "zh-CN")));

    // Integration with scaffoldBookFolder + buildWorkspaceSnapshot + reorderBookDirectory
    const root = makeTempDir();
    const bookRoot = join(root, "测试书");
    scaffoldBookFolder(bookRoot, "测试书", { includePresetSubfolders: true });
    mkdirSync(join(bookRoot, "资料"), { recursive: true });
    writeFileSync(join(bookRoot, "资料", "笔记.md"), "笔记\n", "utf8");

    const snapDefault = buildWorkspaceSnapshot(bookRoot);
    expect(snapDefault.tree.filter((n) => n.kind === "folder").map((n) => n.name)).toEqual([
      "正文",
      "大纲",
      "人物",
      "设定",
      "资料"
    ]);

    reorderBookDirectory(bookRoot, bookRoot, ".", ["设定", "人物", "大纲", "正文", "资料"]);
    const snapCustom = buildWorkspaceSnapshot(bookRoot);
    expect(snapCustom.tree.filter((n) => n.kind === "folder").map((n) => n.name)).toEqual([
      "设定",
      "人物",
      "大纲",
      "正文",
      "资料"
    ]);
  });

  it("normalizes, injects, and bounds persistent expansion stylePrompt in settings and expansion payloads", () => {
    const longPrompt = `  ${"冷".repeat(340)}  `;
    const normalized = normalizeAppSettingsObject(
      {
        expansionPrefs: {
          syntax: "double",
          prefix: "AI",
          quickMode: true,
          defaultLength: "short",
          autoIncludeMaterials: true,
          stylePrompt: longPrompt
        }
      },
      false
    );
    expect(normalized.expansionPrefs?.stylePrompt).toBe("冷".repeat(300));

    const cleared = normalizeAppSettingsObject(
      {
        expansionPrefs: {
          syntax: "double",
          prefix: "AI",
          quickMode: true,
          defaultLength: "default",
          autoIncludeMaterials: true,
          stylePrompt: "   "
        }
      },
      false
    );
    expect(cleared.expansionPrefs?.stylePrompt).toBeUndefined();

    expect(EXPANSION_SYSTEM_PROMPT).toContain("styleRequirement");

    const payload = buildExpansionPayload({
      requestId: "req-style-1",
      chapterTitle: "第1章",
      chapterText: "夜色沉沉。（（描写雨声））他推开了门。",
      from: 5,
      to: 13,
      prompt: "描写雨声",
      stylePrompt: "  冷峻克制、多用白描微动作  ",
      useMaterials: false,
      cleanBefore: "夜色沉沉。",
      cleanAfter: "他推开了门。",
      materials: []
    });
    const parsed = JSON.parse(payload.userJson) as Record<string, unknown>;
    expect(parsed.styleRequirement).toBe("冷峻克制、多用白描微动作");

    const boundedPayload = buildExpansionPayload({
      requestId: "req-style-2",
      chapterTitle: "第1章",
      chapterText: "夜色沉沉。（（描写雨声））",
      from: 5,
      to: 13,
      prompt: "描写雨声",
      stylePrompt: "墨".repeat(350),
      useMaterials: false,
      cleanBefore: "夜色沉沉。",
      cleanAfter: "",
      materials: []
    });
    const parsedBounded = JSON.parse(boundedPayload.userJson) as Record<string, unknown>;
    expect(typeof parsedBounded.styleRequirement).toBe("string");
    expect((parsedBounded.styleRequirement as string).length).toBe(300);
  });
});

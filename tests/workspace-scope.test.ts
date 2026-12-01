import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createNewBook,
  detectWorkspaceMode,
  listWorkspaceBooks,
  scaffoldBookFolder
} from "../src/main/book/workspace-scope";
import { AppSettingsStore } from "../src/main/workspace/app-settings-store";

function makeTempDir(prefix: string): string {
  const dir = join(tmpdir(), `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function getErrorCode(err: unknown): string | undefined {
  return err && typeof err === "object" && "code" in err
    ? String((err as { code?: unknown }).code)
    : undefined;
}

describe("workspace-scope", () => {
  let rootDir: string;

  beforeEach(() => {
    rootDir = makeTempDir("ns-scope-test");
  });

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true });
  });

  it("detects vault mode and filters hidden, template, and placeholder folders", () => {
    const vaultDir = join(rootDir, "Obsidian小说库");
    mkdirSync(join(vaultDir, ".obsidian"), { recursive: true });
    mkdirSync(join(vaultDir, ".trash"), { recursive: true });
    mkdirSync(join(vaultDir, "_归档"), { recursive: true });
    mkdirSync(join(vaultDir, "模板"), { recursive: true });
    mkdirSync(join(vaultDir, "Templates"), { recursive: true });
    mkdirSync(join(vaultDir, "未命名"), { recursive: true });
    mkdirSync(join(vaultDir, "Untitled"), { recursive: true });
    mkdirSync(join(vaultDir, "第10部_星海"), { recursive: true });
    mkdirSync(join(vaultDir, "第2部_青萍"), { recursive: true });
    mkdirSync(join(vaultDir, "剑来同人"), { recursive: true });

    expect(detectWorkspaceMode(vaultDir)).toBe("vault");

    const { mode, books } = listWorkspaceBooks(vaultDir);
    expect(mode).toBe("vault");
    // Pinyin order: d ("第") < j ("剑"), numeric: 2 < 10
    expect(books.map((b) => b.title)).toEqual([
      "第2部_青萍",
      "第10部_星海",
      "剑来同人"
    ]);
  });

  it("detects single-book mode by 正文/, AGENTS.md, or .novel-studio/book.json", () => {
    const byManuscript = join(rootDir, "book-a");
    mkdirSync(join(byManuscript, "正文"), { recursive: true });
    expect(detectWorkspaceMode(byManuscript)).toBe("single-book");
    expect(listWorkspaceBooks(byManuscript).books).toHaveLength(1);
    expect(listWorkspaceBooks(byManuscript).books[0].id).toBe(".");

    const byAgents = join(rootDir, "book-b");
    mkdirSync(byAgents, { recursive: true });
    writeFileSync(join(byAgents, "AGENTS.md"), "# 记忆\n", "utf8");
    expect(detectWorkspaceMode(byAgents)).toBe("single-book");

    const byPrefs = join(rootDir, "book-c");
    mkdirSync(join(byPrefs, ".novel-studio"), { recursive: true });
    writeFileSync(join(byPrefs, ".novel-studio", "book.json"), "{}", "utf8");
    expect(detectWorkspaceMode(byPrefs)).toBe("single-book");
  });

  it("idempotently scaffolds book folder and preserves existing files", () => {
    const bookDir = join(rootDir, "风起青萍");
    const first = scaffoldBookFolder(bookDir, "风起青萍");
    expect(first.scaffolded).toBe(true);

    expect(existsSync(join(bookDir, "正文"))).toBe(true);
    expect(existsSync(join(bookDir, "大纲"))).toBe(true);
    expect(existsSync(join(bookDir, "人物"))).toBe(true);
    expect(existsSync(join(bookDir, "设定"))).toBe(true);
    expect(existsSync(join(bookDir, "AGENTS.md"))).toBe(true);
    expect(existsSync(join(bookDir, "创作日志.md"))).toBe(true);
    expect(existsSync(join(bookDir, ".novel-studio", "book.json"))).toBe(true);

    const agentsContent = readFileSync(join(bookDir, "AGENTS.md"), "utf8");
    expect(agentsContent).toContain("## 当前创作进度");

    // Modify AGENTS.md and re-run scaffold -> must NOT overwrite
    writeFileSync(join(bookDir, "AGENTS.md"), "# 自定义记忆\n\n## 当前创作进度\n- 第5章\n", "utf8");
    scaffoldBookFolder(bookDir, "风起青萍");
    expect(readFileSync(join(bookDir, "AGENTS.md"), "utf8")).toContain("自定义记忆");

    // Placeholder names should be skipped
    const placeholderDir = join(rootDir, "未命名");
    const skipped = scaffoldBookFolder(placeholderDir, "未命名");
    expect(skipped.scaffolded).toBe(false);
    expect(existsSync(join(placeholderDir, "正文"))).toBe(false);
  });

  it("creates new books safely and rejects invalid or single-book requests", () => {
    const vaultDir = join(rootDir, "my-vault");
    mkdirSync(vaultDir, { recursive: true });

    const book = createNewBook(vaultDir, "山河剑气");
    expect(book.id).toBe("山河剑气");
    expect(existsSync(join(vaultDir, "山河剑气", "正文"))).toBe(true);
    expect(existsSync(join(vaultDir, "山河剑气", "AGENTS.md"))).toBe(true);

    for (const badTitle of ["", "  ", "../evil", "a/b", "未命名", "Untitled", ".hidden", "_temp", "模板"]) {
      try {
        createNewBook(vaultDir, badTitle);
        expect.fail(`should reject invalid book title: ${badTitle}`);
      } catch (err) {
        expect(getErrorCode(err)).toBe("INVALID_BOOK_TITLE");
      }
    }

    try {
      createNewBook(vaultDir, "山河剑气");
      expect.fail("should reject duplicate book");
    } catch (err) {
      expect(getErrorCode(err)).toBe("BOOK_ALREADY_EXISTS");
    }

    try {
      createNewBook(join(vaultDir, "山河剑气"), "子书");
      expect.fail("should reject createNewBook in single-book mode");
    } catch (err) {
      expect(getErrorCode(err)).toBe("SINGLE_BOOK_MODE");
    }
  });

  it("persists recent workspaces and theme preferences atomically with cornflower and autosave defaults", () => {
    const settingsPath = join(rootDir, "userData", "settings.json");
    const store = new AppSettingsStore({ settingsPath });
    const defaults = store.load();
    expect(defaults.theme).toBe("cornflower");
    expect(defaults.autoSaveEnabled).toBe(true);

    store.setTheme("sepia");
    store.recordRecentWorkspace({ path: "/tmp/vault-a", name: "Vault A", mode: "vault" });
    store.recordRecentWorkspace({ path: "/tmp/book-b", name: "Book B", mode: "single-book" });
    store.recordRecentWorkspace({ path: "/tmp/vault-a", name: "Vault A", mode: "vault" });

    const loaded = store.load();
    expect(loaded.theme).toBe("sepia");
    expect(loaded.autoSaveEnabled).toBe(true);
    expect(loaded.lastWorkspacePath).toBe("/tmp/vault-a");
    expect(loaded.recentWorkspaces.map((r) => r.path)).toEqual(["/tmp/vault-a", "/tmp/book-b"]);
  });
});

import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildWorkspaceTree,
  createWorkspaceFile,
  createWorkspaceFolder,
  deleteWorkspaceEntry,
  normalizeChapterPrefixes,
  readWorkspaceFile,
  renameWorkspaceEntry,
  reorderBookDirectory,
  searchWorkspaceFiles,
  writeWorkspaceFile
} from "../src/main/book/workspace-fs";
import { createNewBook } from "../src/main/book/workspace-scope";
import {
  shiftOpenBuffersBatch,
  type OpenFileBuffer
} from "../src/renderer/stores/workspace-state-types";
import type { FileTreeNode } from "../src/shared/types";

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

function findNode(nodes: readonly FileTreeNode[], relPath: string): FileTreeNode | null {
  for (const node of nodes) {
    if (node.relPath === relPath) return node;
    if (node.children) {
      const found = findNode(node.children, relPath);
      if (found) return found;
    }
  }
  return null;
}

describe("workspace-fs", () => {
  let rootDir: string;
  let vaultDir: string;
  let outsideDir: string;

  beforeEach(() => {
    rootDir = makeTempDir("ns-wsfs-test");
    vaultDir = join(rootDir, "书库");
    outsideDir = join(rootDir, "outside");
    mkdirSync(vaultDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });
    writeFileSync(join(outsideDir, "secret.md"), "绝密内容", "utf8");

    createNewBook(vaultDir, "青萍剑");
    const bookRoot = join(vaultDir, "青萍剑");
    mkdirSync(join(bookRoot, ".git"), { recursive: true });
    mkdirSync(join(bookRoot, ".obsidian"), { recursive: true });
    mkdirSync(join(bookRoot, ".trash"), { recursive: true });
    writeFileSync(join(bookRoot, ".git", "HEAD"), "ref: refs/heads/main\n", "utf8");
    writeFileSync(join(bookRoot, ".obsidian", "app.json"), "{}", "utf8");

    writeFileSync(join(bookRoot, "正文", "第01章_雨夜破庙.md"), "# 第一章\n\n破庙寒雨，青霜出鞘。", "utf8");
    writeFileSync(join(bookRoot, "正文", "第02章_残剑惊鸿.md"), "# 第二章\n\n林晚剑气横空。", "utf8");
    writeFileSync(join(bookRoot, "正文", "番外_无编号.md"), "# 番外\n\n旧事重提。", "utf8");
    writeFileSync(join(bookRoot, "大纲", "卷纲1.md"), "# 卷纲1\n\n破庙初遇与青霜剑引子。", "utf8");
    writeFileSync(join(bookRoot, "人物", "林晚.md"), "# 林晚\n\n青霜剑主，性格沉静。", "utf8");
    writeFileSync(join(bookRoot, "设定", "青云宗.md"), "# 青云宗\n\n东海崖畔剑宗。", "utf8");
    mkdirSync(join(bookRoot, "白板"), { recursive: true });
    writeFileSync(join(bookRoot, "白板", "关系图.canvas"), '{"nodes":[],"edges":[]}', "utf8");
  });

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true });
  });

  it("builds filtered tree and persists drag-and-drop order in order.json without renaming files", () => {
    const treeBefore = buildWorkspaceTree(vaultDir);
    expect(findNode(treeBefore, "青萍剑/.git")).toBeNull();
    expect(findNode(treeBefore, "青萍剑/.obsidian")).toBeNull();
    expect(findNode(treeBefore, "青萍剑/.novel-studio")).toBeNull();
    expect(findNode(treeBefore, "青萍剑/白板/关系图.canvas")).not.toBeNull();

    const bookRoot = join(vaultDir, "青萍剑");
    reorderBookDirectory(vaultDir, bookRoot, "正文", [
      "番外_无编号.md",
      "第02章_残剑惊鸿.md",
      "第01章_雨夜破庙.md"
    ]);

    // Disk filenames remain completely untouched (including preset volume folders)
    const diskNames = readdirSync(join(bookRoot, "正文")).sort();
    expect(diskNames).toEqual([
      "番外_无编号.md",
      "第01章_雨夜破庙.md",
      "第02章_残剑惊鸿.md",
      "第一卷",
      "第二卷"
    ]);

    const treeAfter = buildWorkspaceTree(vaultDir);
    const manuscriptNode = findNode(treeAfter, "青萍剑/正文");
    expect(manuscriptNode?.children?.filter((c) => c.kind === "file").map((c) => c.name)).toEqual([
      "番外_无编号.md",
      "第02章_残剑惊鸿.md",
      "第01章_雨夜破庙.md"
    ]);
  });

  it("normalizes chapter prefixes following display order without filename collisions", () => {
    const bookRoot = join(vaultDir, "青萍剑");
    // Reverse order so 第02章 moves to 第01章 and 第01章 moves to 第03章
    reorderBookDirectory(vaultDir, bookRoot, "正文", [
      "第02章_残剑惊鸿.md",
      "番外_无编号.md",
      "第01章_雨夜破庙.md"
    ]);

    const res = normalizeChapterPrefixes(vaultDir, bookRoot, "正文");
    expect(res.renamed.map((r) => r.to)).toEqual([
      "第01章_残剑惊鸿.md",
      "第02章_番外_无编号.md",
      "第03章_雨夜破庙.md"
    ]);

    const tree = buildWorkspaceTree(vaultDir);
    const manuscriptNode = findNode(tree, "青萍剑/正文");
    expect(manuscriptNode?.children?.filter((c) => c.kind === "file").map((c) => c.name)).toEqual([
      "第01章_残剑惊鸿.md",
      "第02章_番外_无编号.md",
      "第03章_雨夜破庙.md"
    ]);

    expect(readFileSync(join(bookRoot, "正文", "第01章_残剑惊鸿.md"), "utf8")).toContain("林晚剑气横空");
    expect(readFileSync(join(bookRoot, "正文", "第03章_雨夜破庙.md"), "utf8")).toContain("破庙寒雨");

    try {
      normalizeChapterPrefixes(vaultDir, bookRoot, "设定");
      expect.fail("should reject normalizing non-manuscript directory");
    } catch (err) {
      expect(getErrorCode(err)).toBe("INVALID_MANUSCRIPT_DIR");
    }
  });

  it("auto-scaffolds when creating valid book folders or renaming 未命名 to a real book title", () => {
    const unnamedRes = createWorkspaceFolder(vaultDir, "未命名");
    expect(unnamedRes.scaffolded).toBe(false);
    expect(existsSync(join(vaultDir, "未命名", "正文"))).toBe(false);

    const renamed = renameWorkspaceEntry(vaultDir, "未命名", "沧海横流");
    expect(renamed.newRelPath).toBe("沧海横流");
    expect(renamed.scaffolded).toBe(true);
    expect(existsSync(join(vaultDir, "沧海横流", "正文"))).toBe(true);
    expect(existsSync(join(vaultDir, "沧海横流", "AGENTS.md"))).toBe(true);

    const directFolder = createWorkspaceFolder(vaultDir, "长安客");
    expect(directFolder.scaffolded).toBe(true);
    expect(existsSync(join(vaultDir, "长安客", "设定"))).toBe(true);
  });

  it("supports author file CRUD and updates order.json on rename and delete", () => {
    const bookRoot = join(vaultDir, "青萍剑");
    createWorkspaceFile(vaultDir, "青萍剑/正文/第03章_新章.md", "# 第三章\n\n夜色深沉。");
    reorderBookDirectory(vaultDir, bookRoot, "正文", [
      "第03章_新章.md",
      "第01章_雨夜破庙.md",
      "第02章_残剑惊鸿.md"
    ]);

    const readRes = readWorkspaceFile(vaultDir, "青萍剑/正文/第03章_新章.md");
    expect(readRes.content).toContain("夜色深沉");

    writeWorkspaceFile(vaultDir, "青萍剑/正文/第03章_新章.md", "# 第三章\n\n作者亲自保存的正文。");
    expect(readWorkspaceFile(vaultDir, "青萍剑/正文/第03章_新章.md").content).toContain("作者亲自保存");

    renameWorkspaceEntry(vaultDir, "青萍剑/正文/第03章_新章.md", "第03章_夜行.md");
    const orderAfterRename = JSON.parse(
      readFileSync(join(bookRoot, ".novel-studio", "order.json"), "utf8")
    ) as { orderByDir: Record<string, string[]> };
    expect(orderAfterRename.orderByDir["正文"][0]).toBe("第03章_夜行.md");

    deleteWorkspaceEntry(vaultDir, "青萍剑/正文/第03章_夜行.md");
    const orderAfterDelete = JSON.parse(
      readFileSync(join(bookRoot, ".novel-studio", "order.json"), "utf8")
    ) as { orderByDir: Record<string, string[]> };
    expect(orderAfterDelete.orderByDir["正文"]).not.toContain("第03章_夜行.md");
  });

  it("searches workspace markdown files grouped by category and filters by bookId", () => {
    createNewBook(vaultDir, "别卷书");
    writeFileSync(join(vaultDir, "别卷书", "正文", "第01章.md"), "这里也有青霜二字。", "utf8");

    const allHits = searchWorkspaceFiles(vaultDir, "青霜");
    expect(allHits.map((h) => h.category)).toEqual(
      expect.arrayContaining(["manuscript", "outline", "lore"])
    );
    expect(allHits.some((h) => h.bookId === "青萍剑")).toBe(true);
    expect(allHits.some((h) => h.bookId === "别卷书")).toBe(true);

    const firstHit = allHits.find((h) => h.relPath === "青萍剑/正文/第01章_雨夜破庙.md");
    expect(firstHit).toBeDefined();
    expect(firstHit?.lineText.slice(firstHit.matchStart, firstHit.matchEnd)).toBe("青霜");

    const scopedHits = searchWorkspaceFiles(vaultDir, "青霜", "青萍剑");
    expect(scopedHits.every((h) => h.bookId === "青萍剑")).toBe(true);
  });

  it("blocks path traversal, hidden directories, and symlink escapes", () => {
    const linkPath = join(vaultDir, "青萍剑", "设定", "逃逸链接.md");
    symlinkSync(join(outsideDir, "secret.md"), linkPath);

    for (const badPath of [
      "../outside/secret.md",
      "/etc/passwd",
      "青萍剑/正文/\0bad.md",
      "青萍剑/.git/HEAD",
      "青萍剑/.obsidian/app.json",
      "青萍剑/.novel-studio/book.json",
      "青萍剑/设定/逃逸链接.md"
    ]) {
      try {
        readWorkspaceFile(vaultDir, badPath);
        expect.fail(`should reject forbidden path: ${badPath}`);
      } catch (err) {
        expect(["PATH_TRAVERSAL", "INVALID_PATH", "FORBIDDEN_PATH", "INVALID_EXTENSION"]).toContain(
          getErrorCode(err)
        );
      }
    }

    // Escaping symlink must not appear in tree
    const tree = buildWorkspaceTree(vaultDir);
    expect(findNode(tree, "青萍剑/设定/逃逸链接.md")).toBeNull();
  });

  it("returns contentHash and rejects stale expectedHash writes with CONFLICT (C3)", () => {
    const readRes = readWorkspaceFile(vaultDir, "青萍剑/正文/第01章_雨夜破庙.md");
    expect(readRes.contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(readRes.workspaceRoot).toBeTruthy();

    const writeOk = writeWorkspaceFile(
      vaultDir,
      "青萍剑/正文/第01章_雨夜破庙.md",
      "# 第一章\n\n第一次更新。",
      { expectedHash: readRes.contentHash }
    );
    expect(writeOk.contentHash).not.toBe(readRes.contentHash);

    try {
      writeWorkspaceFile(
        vaultDir,
        "青萍剑/正文/第01章_雨夜破庙.md",
        "# 第一章\n\n过期窗口覆盖。",
        { expectedHash: readRes.contentHash }
      );
      expect.fail("should reject stale expectedHash");
    } catch (err) {
      expect(getErrorCode(err)).toBe("CONFLICT");
    }

    expect(readWorkspaceFile(vaultDir, "青萍剑/正文/第01章_雨夜破庙.md").content).toContain("第一次更新");
  });

  it("shifts swapped open buffers atomically without collision in shiftOpenBuffersBatch (F2)", () => {
    const ch1 = "青萍剑/正文/第01章_雨夜破庙.md";
    const ch2 = "青萍剑/正文/第02章_残剑惊鸿.md";
    const openFiles: Record<string, OpenFileBuffer> = {
      [ch1]: {
        relPath: ch1,
        name: "第01章_雨夜破庙.md",
        extension: ".md",
        content: "第一章未保存草稿",
        savedContent: "第一章原文",
        dirty: true,
        loading: false,
        saving: false
      },
      [ch2]: {
        relPath: ch2,
        name: "第02章_残剑惊鸿.md",
        extension: ".md",
        content: "第二章未保存草稿",
        savedContent: "第二章原文",
        dirty: true,
        loading: false,
        saving: false
      }
    };

    const shifted = shiftOpenBuffersBatch(openFiles, ch1, [
      { from: ch1, to: ch2 },
      { from: ch2, to: ch1 }
    ]);

    expect(shifted.activeRelPath).toBe(ch2);
    expect(shifted.openFiles[ch2]?.content).toBe("第一章未保存草稿");
    expect(shifted.openFiles[ch2]?.relPath).toBe(ch2);
    expect(shifted.openFiles[ch2]?.name).toBe("第02章_残剑惊鸿.md");
    expect(shifted.openFiles[ch1]?.content).toBe("第二章未保存草稿");
    expect(shifted.openFiles[ch1]?.relPath).toBe(ch1);
    expect(shifted.openFiles[ch1]?.name).toBe("第01章_雨夜破庙.md");
    expect(shifted.preservedDraftPaths).toEqual([]);

    // Round 3 F2 + F3: colliding unmoved dirty buffer (e.g. externally deleted chapter) is preserved, and shifted buffers clear saving=false
    const collidingOpen: Record<string, OpenFileBuffer> = {
      [ch1]: {
        relPath: ch1,
        name: "第01章_雨夜破庙.md",
        extension: ".md",
        content: "已删除章节的珍贵未保存草稿",
        savedContent: "旧稿",
        dirty: true,
        loading: false,
        saving: false
      },
      [ch2]: {
        relPath: ch2,
        name: "第02章_残剑惊鸿.md",
        extension: ".md",
        content: "第二章改名草稿",
        savedContent: "第二章原文",
        dirty: true,
        loading: false,
        saving: true
      }
    };
    const rescued = shiftOpenBuffersBatch(collidingOpen, ch2, [{ from: ch2, to: ch1 }]);
    expect(rescued.openFiles[ch1]?.content).toBe("第二章改名草稿");
    expect(rescued.openFiles[ch1]?.saving).toBe(false);
    expect(rescued.preservedDraftPaths).toHaveLength(1);
    const rescuedPath = rescued.preservedDraftPaths[0];
    expect(rescued.openFiles[rescuedPath]?.content).toBe("已删除章节的珍贵未保存草稿");
    expect(rescued.openFiles[rescuedPath]?.dirty).toBe(true);
  });

  it("allows case-only renames but rejects collisions with distinct hardlinks (F12)", () => {
    const dir = join(vaultDir, "青萍剑", "正文");
    const upper = "HardLinkTest.md";
    const lower = "hardlinktest.md";
    const source = "青萍剑/正文/" + upper;
    writeFileSync(join(dir, upper), "硬链接内容", "utf8");

    // A case-insensitive volume resolves the lowercase spelling to the existing entry.
    if (existsSync(join(dir, lower))) {
      renameWorkspaceEntry(vaultDir, source, lower);
      expect(readdirSync(dir)).toContain(lower);
      expect(readdirSync(dir)).not.toContain(upper);
      expect(readFileSync(join(dir, lower), "utf8")).toBe("硬链接内容");
    } else {
      linkSync(join(dir, upper), join(dir, lower));
      expect(() => renameWorkspaceEntry(vaultDir, source, lower)).toThrow(
        expect.objectContaining({ code: "TARGET_EXISTS" })
      );
      expect(readdirSync(dir)).toEqual(expect.arrayContaining([upper, lower]));
    }
    expect(readdirSync(dir).some((n) => n.startsWith(".__ns_case_"))).toBe(false);
  });
});

import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
  rmSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEmptyBoard, createEmptyOrder } from "../src/main/book/book-config-schema";
import { VaultBookAdapter } from "../src/main/book/vault-book-adapter";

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

describe("VaultBookAdapter", () => {
  let rootDir: string;
  let bookDir: string;
  let outsideDir: string;

  beforeEach(() => {
    rootDir = makeTempDir("ns-vault-test");
    bookDir = join(rootDir, "书库", "剑来测试");
    outsideDir = join(rootDir, "outside");
    mkdirSync(join(bookDir, "正文", "第一卷"), { recursive: true });
    mkdirSync(join(bookDir, "大纲"), { recursive: true });
    mkdirSync(join(bookDir, "人物"), { recursive: true });
    mkdirSync(join(bookDir, "设定"), { recursive: true });
    mkdirSync(join(bookDir, ".git"), { recursive: true });
    mkdirSync(join(bookDir, ".obsidian"), { recursive: true });
    mkdirSync(join(bookDir, ".trash"), { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    writeFileSync(join(bookDir, "正文", "第一卷", "第01章.md"), "# 第一章\n\n夜雨落青瓦。", "utf8");
    writeFileSync(
      join(bookDir, "人物", "林晚.md"),
      "---\naliases: [师妹, 晚儿]\nkind: character\n---\n性格坚韧，善用长剑。",
      "utf8"
    );
    writeFileSync(join(bookDir, "大纲", "总纲.md"), "第一卷：青萍末起。", "utf8");
    writeFileSync(join(bookDir, ".git", "config"), "[core]\n", "utf8");
    writeFileSync(join(bookDir, ".obsidian", "app.json"), "{}", "utf8");
    writeFileSync(join(outsideDir, "secret.md"), "机密内容", "utf8");
  });

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true });
  });

  it("reads materials, chapters, memory, and logs cleanly", () => {
    const adapter = new VaultBookAdapter({ bookRoot: bookDir, vaultDir: join(rootDir, "书库") });
    const workspace = adapter.listWorkspaceFiles();
    expect(workspace.materials.map((m) => m.path)).toHaveLength(2);
    expect(workspace.materials.map((m) => m.path)).toEqual(
      expect.arrayContaining(["人物/林晚.md", "大纲/总纲.md"])
    );
    expect(workspace.chapters.map((c) => c.path)).toEqual(["正文/第一卷/第01章.md"]);

    const mat = adapter.readMaterial("人物/林晚.md");
    expect(mat.kind).toBe("character");
    expect(mat.text).toContain("性格坚韧");

    const chapter = adapter.readBookFile("正文/第一卷/第01章.md");
    expect(chapter.kind).toBe("chapter");
    expect(chapter.content).toContain("夜雨落青瓦");

    const missingAgents = adapter.readBookFile("AGENTS.md");
    expect(missingAgents.existed).toBe(false);
    expect(missingAgents.content).toContain("当前创作进度");
  });

  it("supports controlled write, unique-match patch, log append, and snapshot restore", () => {
    const adapter = new VaultBookAdapter({ bookRoot: bookDir });

    const created = adapter.writeMaterialFile("设定/宗门.md", "# 青云宗\n\n立于东海之滨。\n");
    expect(created.existedBefore).toBe(false);
    expect(created.addedLines).toBe(3);

    const patched = adapter.patchMaterialFile("设定/宗门.md", "立于东海之滨。", "立于北海悬崖之上。");
    expect(patched.beforeContent).toContain("东海之滨");
    expect(patched.afterContent).toContain("北海悬崖之上");
    expect(readFileSync(join(bookDir, "设定", "宗门.md"), "utf8")).toContain("北海悬崖之上");

    // Ambiguous patch rejection
    adapter.writeMaterialFile("设定/重复.md", "剑气\n剑气\n");
    try {
      adapter.patchMaterialFile("设定/重复.md", "剑气", "刀意");
      expect.fail("should throw PATCH_TARGET_AMBIGUOUS");
    } catch (err) {
      expect(getErrorCode(err)).toBe("PATCH_TARGET_AMBIGUOUS");
    }

    // Restore back to previous content, then restore deletion
    adapter.restoreSnapshot(patched);
    expect(readFileSync(join(bookDir, "设定", "宗门.md"), "utf8")).toContain("东海之滨");
    adapter.restoreSnapshot(created);
    expect(existsSync(join(bookDir, "设定", "宗门.md"))).toBe(false);

    // Log append
    const logRes = adapter.appendLog({ title: "里程碑1", content: "完成人物设定", timestamp: "2026-11-30 21:00" });
    expect(logRes.entry.header).toBe("2026-11-30 21:00 · 里程碑1");
    expect(adapter.readLog().totalEntries).toBe(1);
  });

  it("strictly forbids writes, patches, and snapshot restores inside 正文/", () => {
    const adapter = new VaultBookAdapter({ bookRoot: bookDir });

    for (const action of [
      () => adapter.writeMaterialFile("正文/第一卷/第01章.md", "篡改内容"),
      () => adapter.writeMaterialFile("正文/新章节.md", "新建章节"),
      () => adapter.patchMaterialFile("正文/第一卷/第01章.md", "夜雨落青瓦", "晴空万里"),
      () =>
        adapter.restoreSnapshot({
          relPath: "正文/第一卷/第01章.md",
          existedBefore: true,
          beforeContent: "篡改"
        })
    ]) {
      try {
        action();
        expect.fail("Expected FORBIDDEN_MANUSCRIPT_WRITE");
      } catch (err) {
        expect(getErrorCode(err)).toBe("FORBIDDEN_MANUSCRIPT_WRITE");
      }
    }

    expect(readFileSync(join(bookDir, "正文", "第一卷", "第01章.md"), "utf8")).toContain("夜雨落青瓦");
  });

  it("blocks path traversal, symlinks escaping bookRoot, and hidden system directories", () => {
    const adapter = new VaultBookAdapter({ bookRoot: bookDir });

    symlinkSync(join(outsideDir, "secret.md"), join(bookDir, "设定", "越界链接.md"));
    symlinkSync(outsideDir, join(bookDir, "设定", "越界目录"));

    expect(() => adapter.readBookFile("../outside/secret.md")).toThrow();
    expect(() => adapter.writeMaterialFile("设定/../outside/pwn.md", "x")).toThrow();
    expect(() => adapter.readMaterial("设定/越界链接.md")).toThrow();
    expect(() => adapter.writeMaterialFile("设定/越界目录/pwn.md", "x")).toThrow();
    expect(() => adapter.readBookFile("设定/a\0b.md")).toThrow();

    // Hidden directories (.git, .obsidian, .trash) must be rejected
    expect(() => adapter.readBookFile(".git/config")).toThrow();
    expect(() => adapter.readBookFile(".obsidian/app.json")).toThrow();
    expect(() => adapter.writeMaterialFile(".obsidian/evil.md", "x")).toThrow();
    expect(() => adapter.writeMaterialFile(".trash/evil.md", "x")).toThrow();
    expect(() => adapter.writeMaterialFile(".novel-studio/arbitrary.md", "x")).toThrow();

    // Symlinked material should also be excluded from listMaterials
    const mats = adapter.listMaterials();
    expect(mats.some((m) => m.path.includes("越界"))).toBe(false);

    // C2: Internal book directory symlink pointing to 正文/ or .novel-studio/ must be blocked 100%
    symlinkSync(join(bookDir, "正文"), join(bookDir, "设定", "link_to_ms"));
    symlinkSync(join(bookDir, ".novel-studio"), join(bookDir, "设定", "link_to_cfg"));
    const danglingTarget = join(bookDir, "正文", "待创建章.md");
    symlinkSync(danglingTarget, join(bookDir, "设定", "dangling_ms.md"));

    for (const action of [
      () => adapter.writeMaterialFile("设定/link_to_ms/第一卷/第01章.md", "篡改正文"),
      () => adapter.writeMaterialFile("设定/link_to_ms/新章节.md", "绕过新建"),
      () => adapter.patchMaterialFile("设定/link_to_ms/第一卷/第01章.md", "夜雨", "晴天"),
      () =>
        adapter.restoreSnapshot({
          relPath: "设定/link_to_ms/第一卷/第01章.md",
          existedBefore: false
        }),
      () => adapter.writeMaterialFile("设定/link_to_cfg/board.md", "绕过隐藏目录"),
      () => adapter.writeMaterialFile("设定/dangling_ms.md", "悬空符号链接写入"),
      () =>
        adapter.restoreSnapshot({
          relPath: "设定/dangling_ms.md",
          existedBefore: false
        })
    ]) {
      try {
        action();
        expect.fail("Expected SYMLINK_FORBIDDEN or FORBIDDEN_MANUSCRIPT_WRITE");
      } catch (err) {
        expect(["SYMLINK_FORBIDDEN", "FORBIDDEN_MANUSCRIPT_WRITE", "FORBIDDEN_PATH"]).toContain(
          getErrorCode(err)
        );
      }
    }
    expect(readFileSync(join(bookDir, "正文", "第一卷", "第01章.md"), "utf8")).toContain("夜雨落青瓦");
  });

  it("validates, patches, and restores .novel-studio/board.json (v3), cards.json, order.json, and book.json", () => {
    const adapter = new VaultBookAdapter({ bookRoot: bookDir });

    // Initial defaults when files do not exist yet
    expect(adapter.readBoard().version).toBe(3);
    expect(adapter.readCards().cards).toEqual([]);
    expect(adapter.readOrder().orderByDir).toEqual({});
    expect(adapter.readBookPrefs().dailyWordGoal).toBe(4000);

    // Write + patch board.json with snapshot restore
    const initialBoard = createEmptyBoard("2026-11-30T21:00:00.000Z");
    const snap1 = adapter.writeBoard(initialBoard);
    expect(snap1.relPath).toBe(".novel-studio/board.json");
    expect(snap1.existedBefore).toBe(false);

    const cardRes = adapter.upsertCard({
      id: "c1",
      title: "卷一开篇",
      content: "开篇梗概",
      color: "blue",
      origin: { kind: "doc-whole", relPath: "大纲/总纲.md" }
    });
    expect(cardRes.relPath).toBe(".novel-studio/cards.json");

    const patchRes = adapter.patchBoard([
      {
        op: "upsertPlacement",
        placement: {
          id: "p1",
          cardId: "c1",
          position: { x: 100, y: 120 }
        }
      },
      {
        op: "upsertFrame",
        frame: {
          id: "f1",
          title: "第一卷",
          position: { x: 40, y: 60 },
          size: { width: 420, height: 260 }
        }
      }
    ]);
    expect(patchRes.existedBefore).toBe(true);
    expect(adapter.readBoard().pages[0].placements).toHaveLength(1);
    expect(adapter.readBoard().pages[0].frames).toHaveLength(1);

    // Restore board snapshot back to initialBoard
    adapter.restoreSnapshot(patchRes);
    expect(adapter.readBoard().pages[0].placements).toHaveLength(0);
    expect(adapter.readBoard().pages[0].frames).toHaveLength(0);

    // Restore snap1 (which had existedBefore: false) removes board.json
    adapter.restoreSnapshot(snap1);
    expect(existsSync(join(bookDir, ".novel-studio", "board.json"))).toBe(false);

    // Restore cardRes (which had existedBefore: false) removes cards.json
    adapter.restoreSnapshot(cardRes);
    expect(existsSync(join(bookDir, ".novel-studio", "cards.json"))).toBe(false);

    // Reject invalid card origin paths & invalid board schemas
    expect(() =>
      adapter.upsertCard({
        title: "越界卡片",
        origin: { kind: "doc-whole", relPath: "../outside/secret.md" }
      })
    ).toThrow();

    expect(() =>
      adapter.writeBoard({
        ...createEmptyBoard(),
        pages: []
      })
    ).toThrow();

    expect(() =>
      adapter.upsertCard({
        title: "非法隐藏路径",
        origin: { kind: "doc-whole", relPath: ".git/HEAD.md" }
      })
    ).toThrow();

    // Order config
    const order = createEmptyOrder("2026-11-30T21:05:00.000Z");
    order.orderByDir["正文/第一卷"] = ["第01章.md", "第02章.md"];
    adapter.writeOrder(order);
    expect(adapter.readOrder().orderByDir["正文/第一卷"]).toEqual(["第01章.md", "第02章.md"]);

    expect(() =>
      adapter.writeOrder({
        version: 1,
        updatedAt: "2026-11-30T21:05:00.000Z",
        orderByDir: { "../escape": ["a.md"] }
      })
    ).toThrow();

    // Book prefs
    adapter.writeBookPrefs({
      version: 1,
      dailyWordGoal: 6000,
      firstLineIndent: false,
      entityHighlightEnabled: true,
      typewriterMode: true,
      theme: "sepia"
    });
    expect(adapter.readBookPrefs()).toMatchObject({
      dailyWordGoal: 6000,
      firstLineIndent: false,
      theme: "sepia"
    });

    expect(() =>
      adapter.writeBookPrefs({
        version: 1,
        dailyWordGoal: -10,
        firstLineIndent: true,
        entityHighlightEnabled: true,
        typewriterMode: false
      })
    ).toThrow();
  });
});

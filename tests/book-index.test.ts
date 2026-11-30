import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BOOK_CONFIG_DIR, BOOK_PREFS_FILENAME } from "../src/shared/brand";
import {
  buildBookIndex,
  listBookMaterialsList,
  resolveBookExpansionMaterials
} from "../src/main/book/book-index";
import { getBookWritingStats } from "../src/main/book/writing-stats";
import {
  cancelExpansionGeneration,
  ExpansionContractError,
  registerExpansionEngine,
  runExpansionGeneration
} from "../src/main/llm/expansion-contract";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFile(filePath: string, content: string): void {
  mkdirSync(join(filePath, ".."), { recursive: true });
  writeFileSync(filePath, content, "utf8");
}

afterEach(() => {
  registerExpansionEngine(null);
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("buildBookIndex & expansion materials", () => {
  it("builds notes, filters entity dictionary properly, and computes backlinks", () => {
    const vaultRoot = createTempDir("ns-book-idx-");
    const bookRoot = join(vaultRoot, "青萍录");

    writeFile(
      join(bookRoot, "人物/林晚.md"),
      `---\ntitle: 林晚\nkind: character\naliases: [师妹, 小晚]\n---\n清冷剑修，佩剑[[秋水剑]]。\n`
    );
    writeFile(
      join(bookRoot, "设定/秋水剑.md"),
      `---\ntitle: 秋水剑\naliases:\n  - 秋水\n---\n上古名剑，剑身如秋水澄澈。\n`
    );
    writeFile(
      join(bookRoot, "设定/云.md"),
      `---\ntitle: 云\n---\n单字词条不应进入词典。\n`
    );
    writeFile(
      join(bookRoot, "设定/人物.md"),
      `---\ntitle: 人物\n---\n泛化词不应进入词典。\n`
    );
    writeFile(
      join(bookRoot, "大纲/卷纲1.md"),
      `# 第一卷\n[[人物/林晚|林晚]] 初入青萍山，参见[[秋水]]。\n`
    );
    writeFile(
      join(bookRoot, "正文/第01章_雨夜.md"),
      `---\ntitle: 第一章 雨夜\n---\n夜雨淅沥，[[师妹]]提着[[秋水剑]]走入破庙。\n`
    );

    const index = buildBookIndex(vaultRoot, bookRoot, "vault", "青萍录");

    expect(index.bookId).toBe("青萍录");
    expect(index.notes.length).toBe(6);

    const linWanNote = index.notes.find((n) => n.bookRelPath === "人物/林晚.md");
    expect(linWanNote).toBeDefined();
    expect(linWanNote?.aliases).toEqual(["师妹", "小晚"]);
    expect(linWanNote?.kind).toBe("character");
    expect(linWanNote?.outgoingLinks).toEqual(["秋水剑"]);
    expect(linWanNote?.summary.length).toBeLessThanOrEqual(280);

    // Entity dictionary checks: excludes 大纲/, 正文/, single-char "云", generic "人物"
    const terms = index.entities.map((e) => e.term);
    expect(terms).toContain("秋水剑");
    expect(terms).toContain("林晚");
    expect(terms).toContain("师妹");
    expect(terms).toContain("小晚");
    expect(terms).toContain("秋水");
    expect(terms).not.toContain("云");
    expect(terms).not.toContain("人物");
    expect(terms).not.toContain("卷纲1");
    expect(terms).not.toContain("第01章_雨夜");

    // Descending by term length
    for (let i = 1; i < index.entities.length; i++) {
      expect(index.entities[i - 1].term.length).toBeGreaterThanOrEqual(index.entities[i].term.length);
    }

    // Backlinks resolution (via path, name, and alias)
    const linWanBacklinks = index.backlinksByTarget["青萍录/人物/林晚.md"] ?? [];
    expect(linWanBacklinks.length).toBe(2);
    expect(linWanBacklinks.map((b) => b.sourceRelPath).sort()).toEqual([
      "青萍录/大纲/卷纲1.md",
      "青萍录/正文/第01章_雨夜.md"
    ]);

    const swordBacklinks = index.backlinksByTarget["青萍录/设定/秋水剑.md"] ?? [];
    expect(swordBacklinks.length).toBe(3);
  });

  it("resolves expansion materials excluding 正文/ and lists all materials", () => {
    const bookRoot = createTempDir("ns-book-mat-");
    writeFile(join(bookRoot, "正文/第01章.md"), "正文内容，不应该被设定召回扫描到。");
    writeFile(join(bookRoot, "人物/林晚.md"), "---\ntitle: 林晚\n---\n冷峻剑修，擅长秋水剑法。");
    writeFile(join(bookRoot, "大纲/总纲.md"), "---\ntitle: 总纲\n---\n第一卷主线围绕青萍山展开。");
    writeFile(join(bookRoot, "设定/青萍山.md"), "---\ntitle: 青萍山\n---\n终年烟雨笼罩的古剑宗遗址。");

    const ranked = resolveBookExpansionMaterials(bookRoot, bookRoot, {
      prompt: "描写[[林晚]]拔剑",
      before: "夜色沉沉，青萍山巅寒风呼啸。",
      after: ""
    });

    expect(ranked.some((m) => m.path.startsWith("正文/"))).toBe(false);
    const linWan = ranked.find((m) => m.path === "人物/林晚.md");
    expect(linWan?.matchedBy).toBe("wikilink");
    expect(linWan?.selected).toBe(true);

    const all = listBookMaterialsList(bookRoot, bookRoot);
    expect(all).toHaveLength(3);
    expect(all.every((m) => !m.path.startsWith("正文/"))).toBe(true);
  });
});

describe("getBookWritingStats", () => {
  it("calculates net words, todayDelta, progressPercent, and resets across days", () => {
    const bookRoot = createTempDir("ns-stats-book-");
    const statsDir = createTempDir("ns-stats-app-");

    writeFile(
      join(bookRoot, BOOK_CONFIG_DIR, BOOK_PREFS_FILENAME),
      JSON.stringify(
        {
          version: 1,
          dailyWordGoal: 100,
          firstLineIndent: true,
          entityHighlightEnabled: true,
          typewriterMode: false
        },
        null,
        2
      )
    );
    writeFile(
      join(bookRoot, "正文/第01章.md"),
      `---\ntitle: 第一章\n---\n# 第一章\n你好世界（AI：待扩写提示不计入）\n`
    );
    // Excluded non-manuscript file
    writeFile(join(bookRoot, "设定/世界观.md"), "大量设定文字不应计入正文总字数。");

    const day1Start = getBookWritingStats({
      workspaceRoot: bookRoot,
      bookRoot,
      bookId: ".",
      statsDir,
      date: "2026-11-29"
    });
    expect(day1Start.totalManuscriptWords).toBe(7); // 第一章 + 你好世界
    expect(day1Start.todayDelta).toBe(0);
    expect(day1Start.dailyWordGoal).toBe(100);
    expect(day1Start.progressPercent).toBe(0);

    // Author writes 25 more net characters on the same day
    writeFile(
      join(bookRoot, "正文/第02章.md"),
      "一二三四五六七八九十一二三四五六七八九十一二三四五"
    );

    const day1Later = getBookWritingStats({
      workspaceRoot: bookRoot,
      bookRoot,
      bookId: ".",
      statsDir,
      date: "2026-11-29"
    });
    expect(day1Later.totalManuscriptWords).toBe(32);
    expect(day1Later.todayDelta).toBe(25);
    expect(day1Later.progressPercent).toBe(25);

    // Cross-day rollover resets todayDelta to 0
    const day2Start = getBookWritingStats({
      workspaceRoot: bookRoot,
      bookRoot,
      bookId: ".",
      statsDir,
      date: "2026-11-30"
    });
    expect(day2Start.totalManuscriptWords).toBe(32);
    expect(day2Start.todayDelta).toBe(0);
    expect(day2Start.date).toBe("2026-11-30");

    // Writing on Day 2 increments Day 2 delta only
    writeFile(join(bookRoot, "正文/第02章.md"), "一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十");
    const day2Later = getBookWritingStats({
      workspaceRoot: bookRoot,
      bookRoot,
      bookId: ".",
      statsDir,
      date: "2026-11-30"
    });
    expect(day2Later.todayDelta).toBe(5);
    expect(day2Later.progressPercent).toBe(5);
  });
});

describe("expansion-contract", () => {
  it("throws EXPAND_NOT_CONFIGURED when unconfigured and supports cancellation when configured", async () => {
    await expect(
      runExpansionGeneration({
        requestId: "req-1",
        chapterTitle: "第01章",
        chapterText: "(AI: 扩写)",
        from: 0,
        to: 8,
        prompt: "扩写",
        useMaterials: false,
        cleanBefore: "",
        cleanAfter: "",
        materials: []
      })
    ).rejects.toMatchObject({
      code: "EXPAND_NOT_CONFIGURED"
    } satisfies Partial<ExpansionContractError>);

    registerExpansionEngine(
      (req, signal) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            resolve({ requestId: req.requestId, text: "扩写结果" });
          }, 200);
          signal.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(new ExpansionContractError("CANCELLED", "cancelled"));
          });
        })
    );

    const pending = runExpansionGeneration({
      requestId: "req-cancel",
      chapterTitle: "第01章",
      chapterText: "(AI: 扩写)",
      from: 0,
      to: 8,
      prompt: "扩写",
      useMaterials: false,
      cleanBefore: "",
      cleanAfter: "",
      materials: []
    });

    const cancelRes = cancelExpansionGeneration("req-cancel");
    expect(cancelRes.cancelled).toBe(true);
    await expect(pending).rejects.toMatchObject({ code: "CANCELLED" });
  });
});

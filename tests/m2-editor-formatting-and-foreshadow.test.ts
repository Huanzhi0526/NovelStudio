import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { exportBook } from "../src/main/book/book-exporter";
import { resolveBookConfigFile } from "../src/main/book/book-sandbox-fs";
import {
  deleteBookForeshadow,
  readBookForeshadows,
  remapForeshadowPaths,
  syncBookForeshadowLinks,
  toggleBookForeshadowStatus,
  upsertBookForeshadow
} from "../src/main/book/foreshadow-store";
import {
  applyInlineColorToRange,
  computeHeadingFoldRange,
  EDITOR_MARK_COLORS,
  getLineHeadingLevel,
  isBracketedExpansionSelection,
  setLineHeadingLevel,
  stripInlineColorTags
} from "../src/shared/editor-formatting";
import {
  cleanMarkdownForPrompt,
  cleanMarkdownForPureCopy,
  countNovelNetWords
} from "../src/shared/markdown-clean";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("editor-formatting pure algorithms & export stripping", () => {
  it("normalizes 4-tier heading levels and converts lines cleanly", () => {
    expect(getLineHeadingLevel("普通正文")).toBe(0);
    expect(getLineHeadingLevel("# 大标题")).toBe(1);
    expect(getLineHeadingLevel("## 中标题")).toBe(2);
    expect(getLineHeadingLevel("### 小标题")).toBe(3);
    expect(getLineHeadingLevel("#### 四级标题")).toBe(3);
    expect(getLineHeadingLevel("###### 六级标题")).toBe(3);
    expect(getLineHeadingLevel("#没有空格不是标题")).toBe(0);

    expect(setLineHeadingLevel("普通正文", 1)).toBe("# 普通正文");
    expect(setLineHeadingLevel("# 原标题", 2)).toBe("## 原标题");
    expect(setLineHeadingLevel("#### 旧标题", 3)).toBe("### 旧标题");
    expect(setLineHeadingLevel("### 小标题", 0)).toBe("小标题");
  });

  it("computes heading fold ranges strictly by heading level priority", () => {
    const lines = [
      "# 第一卷",
      "卷首简介",
      "## 第一章",
      "正文甲",
      "### 节选",
      "正文乙",
      "## 第二章",
      "正文丙",
      "# 第二卷",
      "新卷正文"
    ];

    expect(computeHeadingFoldRange(lines, 0)).toEqual({ fromLine: 0, toLine: 7 });
    expect(computeHeadingFoldRange(lines, 2)).toEqual({ fromLine: 2, toLine: 5 });
    expect(computeHeadingFoldRange(lines, 4)).toEqual({ fromLine: 4, toLine: 5 });
    expect(computeHeadingFoldRange(lines, 6)).toEqual({ fromLine: 6, toLine: 7 });
    expect(computeHeadingFoldRange(lines, 8)).toEqual({ fromLine: 8, toLine: 9 });
    expect(computeHeadingFoldRange(lines, 1)).toBeNull();
    expect(computeHeadingFoldRange(["# A", "# B"], 0)).toBeNull();
  });

  it("applies, recolors, clears, and strips inline 6-color tags without nesting", () => {
    const base = "夜雨落在青石板上。";
    const colored = applyInlineColorToRange(base, 2, 6, "red");
    expect(colored.changed).toBe(true);
    expect(colored.doc).toBe('夜雨<span data-ns-color="red">落在青石</span>板上。');

    // Recoloring inner sub-range splits cleanly without nested spans
    const innerFrom = colored.doc.indexOf("在青");
    const recolored = applyInlineColorToRange(colored.doc, innerFrom, innerFrom + 2, "blue");
    expect(recolored.doc).toBe(
      '夜雨<span data-ns-color="red">落</span><span data-ns-color="blue">在青</span><span data-ns-color="red">石</span>板上。'
    );
    expect(stripInlineColorTags(recolored.doc)).toBe(base);

    // Clearing across boundaries merges and strips cleanly
    const cleared = applyInlineColorToRange(recolored.doc, 0, recolored.doc.length, null);
    expect(cleared.doc).toBe(base);

    // Multi-line selection applies per line without spanning across newlines
    const multi = "第一行\n\n第二行";
    const multiColored = applyInlineColorToRange(multi, 0, multi.length, "green");
    expect(multiColored.doc).toBe(
      '<span data-ns-color="green">第一行</span>\n\n<span data-ns-color="green">第二行</span>'
    );

    // Nested color tags are stripped completely in a loop
    const nested = '<span data-ns-color="red">外<span data-ns-color="purple">内</span>部</span>';
    expect(stripInlineColorTags(nested)).toBe("外内部");

    for (const c of EDITOR_MARK_COLORS) {
      expect(stripInlineColorTags(`<span data-ns-color="${c}">测试</span>`)).toBe("测试");
    }
  });

  it("detects bracketed expansion selections and strips color tags on copy & export", async () => {
    expect(isBracketedExpansionSelection("（写一段环境描写）")).toBe(true);
    expect(isBracketedExpansionSelection("  (wind blows)  ")).toBe(true);
    expect(isBracketedExpansionSelection("（（双括号提示））")).toBe(true);
    expect(isBracketedExpansionSelection("(括号（内部）嵌套)")).toBe(true);
    expect(isBracketedExpansionSelection("(半角配全角）")).toBe(false);
    expect(isBracketedExpansionSelection("（   ）")).toBe(false);
    expect(isBracketedExpansionSelection("（（））")).toBe(false);
    expect(isBracketedExpansionSelection("（甲）与（乙）")).toBe(false);

    const coloredChapter = [
      "# <span data-ns-color=\"blue\">第01章 雾起</span>",
      "",
      '她看见<span data-ns-color="red">青霜剑</span>微微一颤。'
    ].join("\n");

    expect(cleanMarkdownForPureCopy(coloredChapter)).toBe("第01章 雾起\n\n她看见青霜剑微微一颤。");
    expect(cleanMarkdownForPrompt(coloredChapter)).toBe("# 第01章 雾起\n\n她看见青霜剑微微一颤。");
    expect(countNovelNetWords(coloredChapter)).toBe(
      countNovelNetWords("# 第01章 雾起\n\n她看见青霜剑微微一颤。")
    );

    const bookRoot = makeTempDir("ns-export-color-");
    mkdirSync(join(bookRoot, "正文"), { recursive: true });
    writeFileSync(join(bookRoot, "正文", "01.md"), coloredChapter, "utf8");
    const outTxt = join(bookRoot, "out.txt");
    await exportBook({
      bookRoot,
      bookTitle: "测试书",
      format: "txt",
      outputPath: outTxt
    });
    const exported = readFileSync(outTxt, "utf8");
    expect(exported).toContain("她看见青霜剑微微一颤。");
    expect(exported).not.toContain("data-ns-color");
    expect(exported).not.toContain("<span");
  });
});

describe("foreshadow-store sandbox, zero .md pollution & rename sync", () => {
  it("persists foreshadows in .novel-studio/foreshadows.json without touching .md files and enforces sandbox", () => {
    const bookRoot = makeTempDir("ns-foreshadow-");
    const outsideDir = makeTempDir("ns-outside-");
    mkdirSync(join(bookRoot, "正文"), { recursive: true });
    const chapterPath = join(bookRoot, "正文", "第01章.md");
    const originalChapter = "# 第01章\n\n桌上放着一枚铜钥匙。\n";
    writeFileSync(chapterPath, originalChapter, "utf8");

    expect(readBookForeshadows(bookRoot).items).toEqual([]);

    const up1 = upsertBookForeshadow(bookRoot, {
      relPath: "正文/第01章.md",
      anchorText: "铜钥匙",
      contextBefore: "桌上放着一枚",
      contextAfter: "。",
      note: "第三卷开启密室"
    });
    expect(up1.item.status).toBe("open");
    expect(existsSync(join(bookRoot, ".novel-studio", "foreshadows.json"))).toBe(true);
    // .md file stays 100% untouched
    expect(readFileSync(chapterPath, "utf8")).toBe(originalChapter);

    const toggled = toggleBookForeshadowStatus(
      bookRoot,
      up1.item.id,
      "resolved",
      "正文/第10章.md"
    );
    expect(toggled.item.status).toBe("resolved");
    expect(toggled.item.resolvedRelPath).toBe("正文/第10章.md");

    const del = deleteBookForeshadow(bookRoot, up1.item.id);
    expect(del.deleted).toBe(true);
    expect(readBookForeshadows(bookRoot).items).toEqual([]);

    // Path traversal & invalid schema rejected
    expect(() =>
      upsertBookForeshadow(bookRoot, {
        relPath: "../outside/evil.md",
        anchorText: "铜钥匙"
      })
    ).toThrow();

    // Symlink escape rejected
    const symBook = makeTempDir("ns-foreshadow-sym-");
    mkdirSync(join(symBook, ".novel-studio"), { recursive: true });
    writeFileSync(join(outsideDir, "fake.json"), "{}", "utf8");
    symlinkSync(join(outsideDir, "fake.json"), join(symBook, ".novel-studio", "foreshadows.json"));
    expect(() => resolveBookConfigFile(symBook, "foreshadows.json")).toThrow();
  });

  it("syncs relPath and resolvedRelPath on chapter rename, folder rename, and A<->B swap renames", () => {
    const bookRoot = makeTempDir("ns-foreshadow-sync-");
    mkdirSync(join(bookRoot, "正文", "第一卷"), { recursive: true });

    const a = upsertBookForeshadow(bookRoot, {
      relPath: "正文/新章节.md",
      anchorText: "怀表停在了三点",
      note: "时间循环线索"
    });
    toggleBookForeshadowStatus(bookRoot, a.item.id, "resolved", "正文/第一卷/终章.md");

    const b = upsertBookForeshadow(bookRoot, {
      relPath: "正文/第一卷/终章.md",
      anchorText: "灰烬里的徽章",
      note: "第二部伏笔"
    });

    const res1 = syncBookForeshadowLinks(bookRoot, [
      { from: "正文/新章节.md", to: "正文/01 雾港来信.md" },
      { from: "正文/第一卷", to: "正文/卷一" }
    ]);
    expect(res1.changed).toBe(true);

    const after1 = readBookForeshadows(bookRoot);
    const itemA1 = after1.items.find((i) => i.id === a.item.id)!;
    const itemB1 = after1.items.find((i) => i.id === b.item.id)!;
    expect(itemA1.relPath).toBe("正文/01 雾港来信.md");
    expect(itemA1.resolvedRelPath).toBe("正文/卷一/终章.md");
    expect(itemB1.relPath).toBe("正文/卷一/终章.md");

    // Two-phase swap A <-> B
    const res2 = syncBookForeshadowLinks(bookRoot, [
      { from: "正文/01 雾港来信.md", to: "正文/卷一/终章.md" },
      { from: "正文/卷一/终章.md", to: "正文/01 雾港来信.md" }
    ]);
    expect(res2.changed).toBe(true);
    const after2 = readBookForeshadows(bookRoot);
    expect(after2.items.find((i) => i.id === a.item.id)!.relPath).toBe("正文/卷一/终章.md");
    expect(after2.items.find((i) => i.id === a.item.id)!.resolvedRelPath).toBe("正文/01 雾港来信.md");
    expect(after2.items.find((i) => i.id === b.item.id)!.relPath).toBe("正文/01 雾港来信.md");

    // Unrelated pairs yield unchanged
    const noop = remapForeshadowPaths(after2, [{ from: "正文/不存在.md", to: "正文/新.md" }]);
    expect(noop.changed).toBe(false);
  });
});

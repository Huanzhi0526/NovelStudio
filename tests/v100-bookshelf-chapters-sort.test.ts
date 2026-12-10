import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { previewBookExport } from "../src/main/book/book-exporter";
import {
  normalizeChapterPrefixes,
  reorderBookDirectory,
  sortEntriesWithOrder
} from "../src/main/book/workspace-order";
import { NEW_BOOK_STARTER_CHAPTER_REL } from "../src/main/book/workspace-scope";
import { AppSettingsStore } from "../src/main/workspace/app-settings-store";
import {
  createBookshelfBook,
  deleteBook,
  validateDeletableBookshelfBook
} from "../src/main/workspace/bookshelf-catalog";
import { suggestNextDocName, suggestNextDocStem } from "../src/shared/doc-templates";
import { compareNaturalZhNames, parseZhOrArabicNumber } from "../src/shared/natural-zh-sort";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("v1.0.0 bookshelf delete, unified chapter naming & Chinese ordinal sorting", () => {
  it("allows deleting non-empty books to trash without requiring title typing by default", async () => {
    const root = createTempDir("ns-v100-del-");
    const vault = join(root, "vault");
    mkdirSync(vault, { recursive: true });
    const settingsStore = new AppSettingsStore({ settingsPath: join(root, "settings.json") });
    settingsStore.update({ primaryVaultPath: vault });

    const created = createBookshelfBook(settingsStore, { title: "测试AAA" });
    writeFileSync(
      join(created.bookRoot, NEW_BOOK_STARTER_CHAPTER_REL),
      "# 第1章 新章节\n\n这里有三百多字的正文内容用于验证直接确认即可移入回收站。\n",
      "utf8"
    );

    const trashed: string[] = [];
    const res = await deleteBook(
      settingsStore,
      created.bookRoot,
      async (target) => {
        trashed.push(target);
        rmSync(target, { recursive: true, force: true });
      },
      { requireTitleConfirmation: false }
    );
    expect(res.deleted).toBe(true);
    expect(trashed).toEqual([created.bookRoot]);

    // GPT P1-2: TOCTOU directory replacement at same path must abort when expectedDirIdentity mismatches
    const book2 = createBookshelfBook(settingsStore, { title: "防替换测试" });
    const preCheck = validateDeletableBookshelfBook(settingsStore, book2.bookRoot, {
      requireTitleConfirmation: false
    });
    // Replace directory with a newly created directory at the exact same path
    rmSync(book2.bookRoot, { recursive: true, force: true });
    const replacementDir = join(vault, "防替换测试");
    mkdirSync(join(replacementDir, "正文"), { recursive: true });
    writeFileSync(join(replacementDir, "正文", "第1章 新书.md"), "不同内容", "utf8");
    const afterCheck = validateDeletableBookshelfBook(settingsStore, replacementDir, {
      requireTitleConfirmation: false
    });
    if (afterCheck.dirIdentity !== preCheck.dirIdentity) {
      await expect(
        deleteBook(
          settingsStore,
          replacementDir,
          async () => {},
          {
            requireTitleConfirmation: false,
            expectedRealBookRoot: preCheck.realBookRoot,
            expectedDirIdentity: preCheck.dirIdentity
          }
        )
      ).rejects.toThrow(/身份在删除前发生变化/);
    }
  });

  it("unifies new chapter naming to unpadded Arabic numerals per volume while preserving legacy styles consistently", () => {
    expect(NEW_BOOK_STARTER_CHAPTER_REL).toBe("正文/第一卷/第1章 新章节.md");
    // Empty volume starts cleanly at 第1章 新章节
    expect(suggestNextDocStem("chapter", [])).toBe("第1章 新章节");
    expect(suggestNextDocName("chapter", [])).toBe("第1章 新章节.md");
    // Sequential creation after starter chapter stays unpadded (`第2章`, never `第02章`)
    expect(suggestNextDocStem("chapter", ["第1章 新章节.md"])).toBe("第2章 新章节");
    expect(suggestNextDocStem("chapter", ["第1章 开篇.md", "第9章 破局.md"])).toBe("第10章 新章节");
    // GPT P2-1: no-separator `第1章开篇.md`, underscore legacy `第01章_开篇.md`, and >9999 chapters
    expect(suggestNextDocStem("chapter", ["第1章开篇.md"])).toBe("第2章 新章节");
    expect(suggestNextDocStem("chapter", ["第01章_开篇.md"])).toBe("第02章_新章节");
    expect(suggestNextDocStem("chapter", ["第9999章 终局.md"])).toBe("第10000章 新章节");
    // Existing imported zero-padded volume preserves its padding width
    expect(suggestNextDocStem("chapter", ["第01章 开篇.md", "第02章 遇险.md"])).toBe("第03章 新章节");
    expect(suggestNextDocStem("chapter", ["第001章 开篇.md"])).toBe("第002章 新章节");
  });

  it("normalizes unpadded chapter directories with spaces and no leading zeros", () => {
    const root = createTempDir("ns-v100-norm-");
    const bookRoot = join(root, "书稿");
    const vol1 = join(bookRoot, "正文", "第一卷");
    mkdirSync(vol1, { recursive: true });
    writeFileSync(join(vol1, "第2章 尾声.md"), "内容2", "utf8");
    writeFileSync(join(vol1, "未编号过渡.md"), "内容过渡", "utf8");
    writeFileSync(join(vol1, "第1章 开篇.md"), "内容1", "utf8");

    reorderBookDirectory(root, bookRoot, "正文/第一卷", [
      "第2章 尾声.md",
      "未编号过渡.md",
      "第1章 开篇.md"
    ]);
    const res = normalizeChapterPrefixes(root, bookRoot, "正文/第一卷");
    expect(res.renamed.map((r) => r.to)).toEqual([
      "第1章 尾声.md",
      "第2章 未编号过渡.md",
      "第3章 开篇.md"
    ]);
  });

  it("parses and sorts Chinese ordinal volume and chapter names naturally across tree and export", () => {
    expect(parseZhOrArabicNumber("一")).toBe(1);
    expect(parseZhOrArabicNumber("二")).toBe(2);
    expect(parseZhOrArabicNumber("十")).toBe(10);
    expect(parseZhOrArabicNumber("十二")).toBe(12);
    expect(parseZhOrArabicNumber("二十三")).toBe(23);
    expect(parseZhOrArabicNumber("一百零五")).toBe(105);
    expect(parseZhOrArabicNumber("一〇二")).toBe(102);

    const volumes = ["第十卷", "第二卷", "第一卷", "第三卷", "第十二卷", "第二十卷"];
    expect([...volumes].sort(compareNaturalZhNames)).toEqual([
      "第一卷",
      "第二卷",
      "第三卷",
      "第十卷",
      "第十二卷",
      "第二十卷"
    ]);

    const sortedEntries = sortEntriesWithOrder(
      [
        { name: "第二卷", isDir: true },
        { name: "第十卷", isDir: true },
        { name: "第一卷", isDir: true }
      ],
      undefined
    );
    expect(sortedEntries.map((e) => e.name)).toEqual(["第一卷", "第二卷", "第十卷"]);

    // Verify full-book export respects natural Chinese volume ordering (`第一卷` before `第二卷`)
    const root = createTempDir("ns-v100-export-order-");
    const bookRoot = join(root, "长风录");
    mkdirSync(join(bookRoot, "正文", "第二卷"), { recursive: true });
    mkdirSync(join(bookRoot, "正文", "第一卷"), { recursive: true });
    writeFileSync(join(bookRoot, "正文", "第一卷", "第1章 起步.md"), "第一卷正文。", "utf8");
    writeFileSync(join(bookRoot, "正文", "第二卷", "第1章 远行.md"), "第二卷正文。", "utf8");

    const preview = previewBookExport({ bookRoot, titleMode: "smart_dedupe" });
    expect(preview.volumeCount).toBe(2);
    expect(preview.chapters.map((c) => c.volumeTitle)).toEqual(["第一卷", "第二卷"]);

    // GPT P1-6: verify strict mathematical transitivity and antisymmetry across mixed units & plain names
    const mixedSet = [
      "序章 开端",
      "第一卷",
      "第二卷",
      "第十卷",
      "第一章",
      "第二章",
      "第1章 起步",
      "第10章 终幕",
      "人物设定",
      "番外 后续"
    ];
    for (const a of mixedSet) {
      expect(compareNaturalZhNames(a, a)).toBe(0);
      for (const b of mixedSet) {
        const ab = Math.sign(compareNaturalZhNames(a, b));
        const ba = Math.sign(compareNaturalZhNames(b, a));
        expect(ab + ba).toBe(0);
        for (const c of mixedSet) {
          const bc = Math.sign(compareNaturalZhNames(b, c));
          const ac = Math.sign(compareNaturalZhNames(a, c));
          if (ab < 0 && bc < 0) expect(ac).toBeLessThan(0);
          if (ab <= 0 && bc <= 0) expect(ac).toBeLessThanOrEqual(0);
        }
      }
    }
  });
});

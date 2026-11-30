import { describe, expect, it } from "vitest";
import {
  charDiff,
  collapseToolSteps,
  computeLineDiff,
  countLaterActiveChanges,
  formatRelativeTime,
  hashBookKey
} from "../src/shared/diff";
import {
  budgetMaterials,
  chapterContext,
  classifyMaterialKind,
  cleanContextSegment,
  excerpt,
  rankAndSelectMaterials,
  trimRepeatedContext
} from "../src/shared/materials-rank";
import type { MaterialCandidate } from "../src/shared/types";

describe("diff and helper utilities", () => {
  it("computes inline Chinese charDiff and gracefully degrades above 2000 chars", () => {
    const res = charDiff("林晚拔出青霜剑，寒光一闪。", "林晚缓缓拔出赤霄剑，寒光一闪。");
    expect(res.a.filter((s) => s.changed).map((s) => s.text)).toEqual(["青霜"]);
    expect(res.b.filter((s) => s.changed).map((s) => s.text)).toEqual(["缓缓", "赤霄"]);
    expect(res.a.map((s) => s.text).join("")).toBe("林晚拔出青霜剑，寒光一闪。");
    expect(res.b.map((s) => s.text).join("")).toBe("林晚缓缓拔出赤霄剑，寒光一闪。");

    const longA = "字".repeat(2001);
    const longB = "词".repeat(2001);
    const degraded = charDiff(longA, longB);
    expect(degraded.a).toEqual([{ text: longA, changed: true }]);
    expect(degraded.b).toEqual([{ text: longB, changed: true }]);
  });

  it("computes line-level diff hunks with context bounds", () => {
    const before = ["第一行", "第二行", "第三行", "第四行", "第五行", "第六行"].join("\n");
    const after = ["第一行", "第二行", "第三行改", "第四行", "第五行", "第六行"].join("\n");
    const diff = computeLineDiff(before, after, { contextLines: 1, maxLines: 10 });
    expect(diff.addedLines).toBe(1);
    expect(diff.removedLines).toBe(1);
    expect(diff.diffLines).toEqual([
      { type: "context", text: "第二行" },
      { type: "del", text: "第三行" },
      { type: "add", text: "第三行改" },
      { type: "context", text: "第四行" }
    ]);
  });

  it("collapses consecutive tool steps, counts later active changes, hashes keys, and formats time", () => {
    const collapsed = collapseToolSteps([
      { id: "1", tool: "read_file", label: "读取设定", targetPath: "人物/林晚.md", status: "done", durationMs: 12 },
      { id: "2", tool: "read_file", label: "读取设定", targetPath: "人物/林晚.md", status: "done", durationMs: 18 },
      { id: "3", tool: "write_file", label: "更新设定", targetPath: "设定/世界.md", status: "done", durationMs: 30 }
    ]);
    expect(collapsed).toHaveLength(2);
    expect(collapsed[0].count).toBe(2);
    expect(collapsed[0].durationMs).toBe(30);

    const later = countLaterActiveChanges(
      [
        { fileChanges: [{ changeId: "c1", relPath: "设定/A.md" }] },
        { fileChanges: [{ changeId: "c2", relPath: "设定/A.md", undone: true }] },
        { fileChanges: [{ changeId: "c3", relPath: "设定/A.md" }] }
      ],
      "c1"
    );
    expect(later).toBe(1);

    expect(hashBookKey("/books/a")).toBe(hashBookKey("/books/a"));
    expect(hashBookKey("/books/a")).not.toBe(hashBookKey("/books/b"));

    const now = Date.UTC(2026, 10, 30, 12, 0, 0);
    expect(formatRelativeTime(new Date(now - 10_000).toISOString(), now)).toBe("刚刚");
    expect(formatRelativeTime(new Date(now - 5 * 60_000).toISOString(), now)).toBe("5 分钟前");
    expect(formatRelativeTime(new Date(now - 24 * 3600_000).toISOString(), now)).toBe("昨天");
  });
});

describe("materials ranking and context trimming", () => {
  it("ranks materials by wikilinks, prompt mentions, and scene mentions with category balance", () => {
    expect(classifyMaterialKind("大纲/卷一.md")).toBe("outline");
    expect(classifyMaterialKind("人物/林晚.md")).toBe("character");
    expect(classifyMaterialKind("资料/杂记.md", "outline")).toBe("outline");

    const candidates: MaterialCandidate[] = [
      { path: "大纲/总纲.md", name: "总纲", rawContent: "主线在青云宗开启。" },
      { path: "人物/林晚.md", name: "林晚", aliases: ["师妹"], rawContent: "林晚手持青霜剑。" },
      { path: "人物/路人甲.md", name: "路人甲", rawContent: "路人甲只是看客。" },
      { path: "设定/青云宗.md", name: "青云宗", rawContent: "东海大派。" }
    ];

    const ranked = rankAndSelectMaterials(candidates, {
      prompt: "描写[[人物/林晚|师妹]]在青云宗的出剑",
      before: "夜雨中，青云宗山门寂静。",
      after: "远处传来钟声。",
      maxTotalChars: 500,
      maxNotes: 3
    });

    const selected = ranked.filter((r) => r.selected);
    expect(selected.length).toBeGreaterThanOrEqual(2);
    // All 3 categories represented first, with 林晚 (+10 wikilink + 3 mention = 13) highest
    const linWan = ranked.find((r) => r.name === "林晚");
    const qingYun = ranked.find((r) => r.name === "青云宗");
    expect(linWan?.score).toBe(13);
    expect(linWan?.matchedBy).toBe("wikilink");
    expect(qingYun?.score).toBe(4);
    expect(qingYun?.matchedBy).toBe("mention");
    expect(selected.map((s) => s.kind)).toContain("outline");
    expect(selected.map((s) => s.kind)).toContain("character");
    expect(selected.map((s) => s.kind)).toContain("setting");
  });

  it("handles surrogate-safe excerpt, chapterContext, repeated sentence trimming, and material budgeting", () => {
    const emojiStr = "𠮷野家";
    expect(excerpt(emojiStr, 1, 3)).toBe("野");

    const chapter = `${"前".repeat(4000)}（AI：扩写）${"后".repeat(2000)}`;
    const ctx = chapterContext(chapter, { from: 4000, to: 4009 });
    expect(ctx.earlierTextOmitted).toBe(true);
    expect(ctx.laterTextOmitted).toBe(true);

    const trimmed = trimRepeatedContext(
      "雨落青瓦，灯火初明。她推开木门走了进去。远处传来更鼓声。",
      {
        before: "夜色渐深。雨落青瓦，灯火初明。",
        after: "远处传来更鼓声。夜风吹灭了灯笼。"
      }
    );
    expect(trimmed).toBe("她推开木门走了进去。");

    expect(cleanContextSegment("---\na: 1\n---\n%%hide%%[[人物/林晚|师妹]]", { stripFrontmatter: true })).toBe(
      "师妹"
    );

    const budgeted = budgetMaterials([
      { kind: "character", title: "林晚", text: "人物简介内容足够长，用来测试预算裁剪逻辑是否正常工作。".repeat(3), selected: true },
      { kind: "setting", title: "跳过", text: "不应被选中", selected: false }
    ]);
    expect(budgeted).toHaveLength(1);
    expect(budgeted[0].type).toBe("角色");
  });
});

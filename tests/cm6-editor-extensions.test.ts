import { history, isolateHistory, undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import type { EntityDictionaryItem } from "../src/shared/types";
import { findEntityMatchesInText } from "../src/renderer/editor/extensions/entity-highlight";
import {
  inlinePreviewField,
  programmaticPreviewAnnotation,
  setInlinePreviewEffect
} from "../src/renderer/editor/extensions/inline-preview-field";
import { shouldIndentMarkdownLine } from "../src/renderer/editor/extensions/novel-formatting";

describe("inlinePreviewField non-destructive state & atomic undo", () => {
  it("renders preview without mutating doc, maps non-overlapping edits, clears on overlap, and undoes atomically", () => {
    const initialDoc = "前缀正文。(AI: 描写一场雨夜激战) 后缀正文。";
    const bracketFrom = initialDoc.indexOf("(AI:");
    const bracketTo = initialDoc.indexOf(")") + 1;
    const originalSlice = initialDoc.slice(bracketFrom, bracketTo);

    let state = EditorState.create({
      doc: initialDoc,
      extensions: [history(), inlinePreviewField]
    });

    // 1. Activate inline preview -> doc stays 100% untouched
    state = state.update({
      effects: setInlinePreviewEffect.of({
        from: bracketFrom,
        to: bracketTo,
        originalSlice,
        status: "ready",
        draftText: "雨水砸在青石板上，剑光一闪而逝。",
        promptPreview: "描写一场雨夜激战"
      })
    }).state;

    expect(state.doc.toString()).toBe(initialDoc);
    const preview1 = state.field(inlinePreviewField);
    expect(preview1?.from).toBe(bracketFrom);
    expect(preview1?.to).toBe(bracketTo);

    // 2. Non-overlapping edit before the bracket maps coordinates automatically
    state = state.update({
      changes: { from: 0, to: 0, insert: "新增开场。" }
    }).state;

    const preview2 = state.field(inlinePreviewField);
    expect(preview2).not.toBeNull();
    expect(preview2?.from).toBe(bracketFrom + 5);
    expect(preview2?.to).toBe(bracketTo + 5);
    expect(state.sliceDoc(preview2!.from, preview2!.to)).toBe(originalSlice);

    // 3. Apply atomic expansion with isolateHistory.of("full") -> single undo restores original bracket
    const curPreview = state.field(inlinePreviewField)!;
    const expandedText = "雨水砸在青石板上，剑光一闪而逝。";
    state = state.update({
      changes: { from: curPreview.from, to: curPreview.to, insert: expandedText },
      selection: { anchor: curPreview.from + expandedText.length },
      userEvent: "input.expand",
      effects: setInlinePreviewEffect.of(null),
      annotations: [isolateHistory.of("full"), programmaticPreviewAnnotation.of(true)]
    }).state;

    expect(state.field(inlinePreviewField)).toBeNull();
    expect(state.doc.toString()).toBe(`新增开场。前缀正文。${expandedText} 后缀正文。`);

    // Single-step undo via CM6 history
    const fakeTarget = {
      state,
      dispatch: (trSpec: Parameters<typeof state.update>[0]) => {
        state = state.update(trSpec).state;
      }
    };
    const undone = undo(fakeTarget as unknown as Parameters<typeof undo>[0]);
    expect(undone).toBe(true);
    expect(state.doc.toString()).toBe(`新增开场。${initialDoc}`);

    // 4. Overlapping edit clears preview cleanly
    const reFrom = state.doc.toString().indexOf("(AI:");
    const reTo = state.doc.toString().indexOf(")") + 1;
    state = state.update({
      effects: setInlinePreviewEffect.of({
        from: reFrom,
        to: reTo,
        originalSlice,
        status: "ready",
        draftText: "预览文本"
      })
    }).state;
    expect(state.field(inlinePreviewField)).not.toBeNull();

    state = state.update({
      changes: { from: reFrom + 2, to: reFrom + 3, insert: "X" }
    }).state;
    expect(state.field(inlinePreviewField)).toBeNull();
  });
});

describe("shouldIndentMarkdownLine", () => {
  it("indents prose paragraphs and empty prose lines while leaving structured/frontmatter/code lines untouched", () => {
    const sampleDoc = [
      "---",
      "title: 第一章",
      "---",
      "",
      "# 第一章 雨夜",
      "这是一段普通小说正文，应当获得视觉首行缩进。",
      "- 列表项不缩进",
      "1. 有序列表不缩进",
      "> 引用不缩进",
      "```ts",
      "const codeInsideFence = 1;",
      "```",
      "***",
      "| 列1 | 列2 |",
      "%% 注释 %%",
      "又一段正文。"
    ].join("\n");

    const lines = sampleDoc.split("\n");
    expect(shouldIndentMarkdownLine(lines[0])).toBe(false); // ---
    expect(shouldIndentMarkdownLine(lines[1], true, false)).toBe(false); // inside frontmatter
    expect(shouldIndentMarkdownLine(lines[3])).toBe(true); // empty prose line indents for cursor alignment
    expect(shouldIndentMarkdownLine(lines[3], true, false)).toBe(false); // empty inside frontmatter
    expect(shouldIndentMarkdownLine(lines[3], false, true)).toBe(false); // empty inside code fence
    expect(shouldIndentMarkdownLine(lines[4])).toBe(false); // heading
    expect(shouldIndentMarkdownLine(lines[5])).toBe(true); // prose
    expect(shouldIndentMarkdownLine(lines[6])).toBe(false); // ul
    expect(shouldIndentMarkdownLine(lines[7])).toBe(false); // ol
    expect(shouldIndentMarkdownLine(lines[8])).toBe(false); // quote
    expect(shouldIndentMarkdownLine(lines[9])).toBe(false); // fence open
    expect(shouldIndentMarkdownLine(lines[10], false, true)).toBe(false); // inside fence
    expect(shouldIndentMarkdownLine(lines[12])).toBe(false); // hr
    expect(shouldIndentMarkdownLine(lines[13])).toBe(false); // table
    expect(shouldIndentMarkdownLine(lines[14])).toBe(false); // comment
    expect(shouldIndentMarkdownLine(lines[15])).toBe(true); // prose

    // Original text has zero full-width spaces injected
    expect(sampleDoc.includes("\u3000")).toBe(false);
  });
});

describe("findEntityMatchesInText", () => {
  const entities: EntityDictionaryItem[] = [
    {
      term: "青云剑法",
      relPath: "书/设定/青云剑法.md",
      bookRelPath: "设定/青云剑法.md",
      title: "青云剑法",
      kind: "setting",
      summary: "宗门镇派剑诀",
      aliases: []
    },
    {
      term: "青云",
      relPath: "书/设定/青云宗.md",
      bookRelPath: "设定/青云宗.md",
      title: "青云宗",
      kind: "setting",
      summary: "修仙大派",
      aliases: []
    },
    {
      term: "林晚",
      relPath: "书/人物/林晚.md",
      bookRelPath: "人物/林晚.md",
      title: "林晚",
      kind: "character",
      summary: "女主",
      aliases: ["师妹"]
    },
    {
      term: "AI",
      relPath: "书/设定/AI.md",
      bookRelPath: "设定/AI.md",
      title: "AI",
      kind: "setting",
      summary: "人工智能",
      aliases: []
    }
  ];

  it("matches longest term first and skips frontmatter, wikilinks, and expansion brackets", () => {
    const doc = [
      "---",
      "title: 林晚的青云剑法",
      "---",
      "[[林晚]]施展青云剑法，剑气震动青云之巅。",
      "（AI：林晚此刻内心复杂）SAIL 不是 AI。"
    ].join("\n");

    const matches = findEntityMatchesInText(doc, entities, {
      expansionOptions: { syntax: "prefixed", prefix: "AI" }
    });

    const matchedTerms = matches.map((m) => m.entity.term);
    // Skipped frontmatter "林晚"/"青云剑法", skipped [[林晚]], skipped （AI：林晚...）, skipped SAIL
    expect(matchedTerms).toEqual(["青云剑法", "青云", "AI"]);
  });

  it("scans a 20,000-character chapter in milliseconds", () => {
    const manyEntities: EntityDictionaryItem[] = [
      ...entities,
      ...Array.from({ length: 60 }, (_, idx) => ({
        term: `法宝编号${idx + 10}`,
        relPath: `书/设定/法宝${idx}.md`,
        bookRelPath: `设定/法宝${idx}.md`,
        title: `法宝${idx}`,
        kind: "setting" as const,
        summary: "测试法宝",
        aliases: []
      }))
    ];

    const paragraph =
      "夜风拂过竹林，林晚手持长剑站在青云山门前，回想起青云剑法的第三式变化，心神微微一凛。";
    const chapter20k = paragraph.repeat(480); // > 20,000 chars
    expect(chapter20k.length).toBeGreaterThan(20_000);

    const start = performance.now();
    const matches = findEntityMatchesInText(chapter20k, manyEntities, {
      expansionOptions: { syntax: "prefixed", prefix: "AI" }
    });
    const elapsedMs = performance.now() - start;

    expect(matches.length).toBe(480 * 3); // 林晚 + 青云 + 青云剑法 per paragraph
    expect(elapsedMs).toBeLessThan(100);
  });
});

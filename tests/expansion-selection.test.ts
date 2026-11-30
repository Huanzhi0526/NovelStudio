import { describe, expect, it } from "vitest";
import {
  enclosingExpansionPair,
  expansionSelection,
  findAllExpansionMatches,
  findNextExpansionMatch,
  MAX_EXPANSION_PROMPT_LENGTH,
  scanLineExpansionMatches,
  stripExpansionPrompts
} from "../src/shared/expansion-selection";

describe("expansion-selection", () => {
  it("supports paren, double, and prefixed syntaxes with full/half-width brackets", () => {
    const line1 = "他推开门（描写屋内陈设和气氛）走了进去。";
    const m1 = enclosingExpansionPair(line1, 8, { syntax: "paren" });
    expect(m1).toEqual({ from: 4, to: 15, prompt: "描写屋内陈设和气氛" });

    const line2 = "他推开门((描写（屋内）陈设))走了进去。";
    const m2 = enclosingExpansionPair(line2, 10, { syntax: "double" });
    expect(m2).toEqual({ from: 4, to: 16, prompt: "描写（屋内）陈设" });

    // Single paren should NOT match in double mode
    expect(enclosingExpansionPair("（普通注释）", 2, { syntax: "double" })).toBeNull();

    const line3 = "他拔剑出鞘（AI：描写剑光与压迫感）";
    const m3 = enclosingExpansionPair(line3, 8, { syntax: "prefixed", prefix: "AI" });
    expect(m3).toEqual({ from: 5, to: 18, prompt: "描写剑光与压迫感" });

    // Custom case-insensitive prefix with ASCII colon
    const line4 = "Step forward (expand: add wind sound)";
    const m4 = enclosingExpansionPair(line4, 20, { syntax: "prefixed", prefix: "EXPAND" });
    expect(m4).toEqual({ from: 13, to: 37, prompt: "add wind sound" });
  });

  it("handles nested balanced brackets and rejects unbalanced or oversized prompts", () => {
    const nested = "这里（外层提示(包含内层说明)继续）结束";
    const matches = scanLineExpansionMatches(nested, { syntax: "paren" });
    expect(matches).toEqual([
      { from: 2, to: 18, prompt: "外层提示(包含内层说明)继续" }
    ]);

    expect(scanLineExpansionMatches("（未闭合的括号", { syntax: "paren" })).toEqual([]);
    expect(scanLineExpansionMatches("（混用括号)", { syntax: "paren" })).toEqual([]);

    const exactLimit = `（${"字".repeat(MAX_EXPANSION_PROMPT_LENGTH)}）`;
    expect(scanLineExpansionMatches(exactLimit, { syntax: "paren" })).toHaveLength(1);

    const overLimit = `（${"字".repeat(MAX_EXPANSION_PROMPT_LENGTH + 1)}）`;
    expect(scanLineExpansionMatches(overLimit, { syntax: "paren" })).toEqual([]);
  });

  it("handles selection boundaries and surrogate pairs safely", () => {
    const text = "𠮷（AI：描写动作）";
    const surrogateMidOffset = 1; // inside UTF-16 surrogate pair for 𠮷
    expect(enclosingExpansionPair(text, surrogateMidOffset, { syntax: "prefixed" })).toBeNull();

    const insideSel = expansionSelection("（描写细节）", 1, 5, { syntax: "paren" });
    expect(insideSel).toEqual({ from: 0, to: 6, prompt: "描写细节" });

    const doubleInside = expansionSelection("((描写细节))", 2, 6, { syntax: "double" });
    expect(doubleInside).toEqual({ from: 0, to: 8, prompt: "描写细节" });
  });

  it("finds all matches across lines and wraps around with findNextExpansionMatch", () => {
    const doc = [
      "第一段（AI：第一处）",
      "第二段无括号",
      "第三段（AI：第二处）和（AI：第三处）"
    ].join("\n");

    const all = findAllExpansionMatches(doc, { syntax: "prefixed" });
    expect(all.map((m) => m.prompt)).toEqual(["第一处", "第二处", "第三处"]);

    const first = findNextExpansionMatch(doc, 0, { syntax: "prefixed" });
    expect(first?.prompt).toBe("第一处");

    const second = findNextExpansionMatch(doc, first!.from, { syntax: "prefixed" });
    expect(second?.prompt).toBe("第二处");

    const wrapped = findNextExpansionMatch(doc, all[2].from, { syntax: "prefixed" });
    expect(wrapped?.prompt).toBe("第一处");
  });

  it("strips un-adopted expansion prompts cleanly without removing normal prose brackets", () => {
    const raw = [
      "他冷笑一声（心里暗想），随即拔剑。（AI：描写剑气激荡）",
      "",
      "（AI：单独占一行的扩写指令）",
      "",
      "大战一触即发。"
    ].join("\n");

    const stripped = stripExpansionPrompts(raw, { syntax: "prefixed", prefix: "AI" });
    expect(stripped).toBe("他冷笑一声（心里暗想），随即拔剑。\n\n大战一触即发。");
  });
});

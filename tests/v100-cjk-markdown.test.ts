import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import { describe, expect, it } from "vitest";
import { ASSISTANT_REMARK_PLUGINS } from "../src/renderer/assistant/assistant-markdown-plugins";
import { cjkEmphasisMarkdownExtension } from "../src/renderer/editor/extensions/cjk-emphasis-extension";
import { stabilizeStreamingMarkdown } from "../src/shared/cjk-markdown-helpers";

function renderMd(content: string): string {
  return renderToStaticMarkup(
    createElement(ReactMarkdown, { remarkPlugins: ASSISTANT_REMARK_PLUGINS }, content)
  );
}

function parseCm6Emphasis(doc: string): { strong: string[]; em: string[]; strike: string[] } {
  const state = EditorState.create({
    doc,
    extensions: [markdown({ base: markdownLanguage, extensions: [cjkEmphasisMarkdownExtension] })]
  });
  const tree = ensureSyntaxTree(state, doc.length, 500) ?? syntaxTree(state);
  const strong: string[] = [];
  const em: string[] = [];
  const strike: string[] = [];
  tree.iterate({
    enter(node) {
      if (node.name === "StrongEmphasis") strong.push(doc.slice(node.from, node.to));
      if (node.name === "Emphasis") em.push(doc.slice(node.from, node.to));
      if (node.name === "Strikethrough") strike.push(doc.slice(node.from, node.to));
    }
  });
  return { strong, em, strike };
}

describe("v1.0.0 CJK punctuation Markdown emphasis (Assistant + CM6)", () => {
  const feedbackSamples = [
    "像《还不起学贷的我只好兼职猎魔》这类**“学贷/搞钱/兼职 + 超凡日常 + 黑色幽默”**的切入点极易出圈。",
    "借鉴《公女殿下的家庭教师》的**「战斗代价的记账法」（主角和天才们打架把屋顶轰出洞、要持续赔维修费）与「可被操作的学院名次」**；",
    "借鉴《骑士＆魔法》的**「术式改写｜把魔法当作程序优化」**。"
  ];

  it("renders CJK bold adjacent to fullwidth quotes and brackets without raw **", () => {
    for (const line of feedbackSamples) {
      const html = renderMd(line);
      expect(html).toContain("<strong>");
      expect(html).not.toContain("**");
    }

    // Two adjacent CJK quoted bold runs in one paragraph must not invert bolding
    const dual = "这类**“学贷/搞钱”**的切入点，以及**「战斗代价的记账法」（测试）**。";
    const dualHtml = renderMd(dual);
    expect(dualHtml).toContain("<strong>“学贷/搞钱”</strong>");
    expect(dualHtml).toContain("<strong>「战斗代价的记账法」（测试）</strong>");
    expect(dualHtml).not.toContain("<strong>的切入点");
    expect(dualHtml).not.toContain("**");
  });

  it("preserves literal ** inside inline code and fenced code blocks", () => {
    const sample = "代码 `**“不解析”**` 保持原样。\n\n```md\n这类**“代码块原样”**的\n```";
    const html = renderMd(sample);
    expect(html).toContain("<code>**“不解析”**</code>");
    expect(html).toContain("这类**“代码块原样”**的");
  });

  it("softly closes trailing dangling ** only during streaming outside code spans", () => {
    expect(stabilizeStreamingMarkdown("这类**“学贷/搞钱")).toBe("这类**“学贷/搞钱**");
    expect(stabilizeStreamingMarkdown("这类**“学贷/搞钱”**已闭合")).toBe("这类**“学贷/搞钱”**已闭合");
    expect(stabilizeStreamingMarkdown("```\n**未闭合代码块")).toBe("```\n**未闭合代码块");
    expect(stabilizeStreamingMarkdown("行内 `**未闭合")).toBe("行内 `**未闭合");
    expect(stabilizeStreamingMarkdown("刚冒出**")).toBe("刚冒出**");
    // GPT P1-4 (incl. Round 2 tab-stop expansion): indented code lines & literal URLs must not be altered, and long whitespace is linear time
    expect(stabilizeStreamingMarkdown("    **indented code")).toBe("    **indented code");
    expect(stabilizeStreamingMarkdown(" \t**space-tab code")).toBe(" \t**space-tab code");
    expect(stabilizeStreamingMarkdown("   \t**three-spaces-tab code")).toBe("   \t**three-spaces-tab code");
    expect(stabilizeStreamingMarkdown("参考 https://example.com/**foo")).toBe(
      "参考 https://example.com/**foo"
    );
    const hugeWs = `**open${" ".repeat(50_000)}x`;
    const t0 = Date.now();
    expect(stabilizeStreamingMarkdown(hugeWs)).toBe(`${hugeWs}**`);
    expect(Date.now() - t0).toBeLessThan(150);
  });

  it("parses CJK fullwidth quote/bracket bold and strikethrough in CM6 without regressing standard nesting", () => {
    const dual = "这类**“学贷/搞钱”**的切入点，以及**「战斗代价的记账法」（测试）**。";
    const res1 = parseCm6Emphasis(dual);
    expect(res1.strong).toEqual([
      "**“学贷/搞钱”**",
      "**「战斗代价的记账法」（测试）**"
    ]);

    const mixed = "开局**“微创新”的切入点**，配*「反差」*与***「高燃」***。";
    const res2 = parseCm6Emphasis(mixed);
    expect(res2.strong).toContain("**“微创新”的切入点**");
    expect(res2.em).toContain("*「反差」*");
    expect(res2.strong.some((s) => s.includes("「高燃」"))).toBe(true);

    // GPT P1-5: standard nested emphasis (`*italic **and bold***` and `**bold *and italic***`) must remain intact
    const nested1 = parseCm6Emphasis("*italic **and bold***");
    expect(nested1.em).toEqual(["*italic **and bold***"]);
    expect(nested1.strong).toEqual(["**and bold**"]);

    const nested2 = parseCm6Emphasis("**bold *and italic***");
    expect(nested2.strong).toEqual(["**bold *and italic***"]);
    expect(nested2.em).toEqual(["*and italic*"]);

    // Opus P2-12: CJK strikethrough `的~~“删除”~~了` parses cleanly in CM6 as well
    const strikeRes = parseCm6Emphasis("这里的~~“旧设定”~~已被删除。");
    expect(strikeRes.strike).toEqual(["~~“旧设定”~~"]);
  });
});

import { describe, expect, it } from "vitest";
import {
  cleanMarkdownForPrompt,
  cleanMarkdownForPureCopy,
  countNovelNetWords,
  extractWikiLinks,
  parseFrontmatterAliases,
  parseSimpleFrontmatter
} from "../src/shared/markdown-clean";

describe("markdown-clean", () => {
  it("parses frontmatter fields and single/multi-line aliases", () => {
    const md1 = "---\ntitle: 林晚\nkind: character\naliases: [\"师妹\", 晚儿, '师妹']\n---\n正文内容";
    const parsed1 = parseSimpleFrontmatter(md1);
    expect(parsed1.frontmatter.title).toBe("林晚");
    expect(parsed1.frontmatter.kind).toBe("character");
    expect(parsed1.body).toBe("正文内容");
    expect(parseFrontmatterAliases(md1)).toEqual(["师妹", "晚儿"]);

    const md2 = [
      "---",
      "title: 青云剑",
      "aliases:",
      "  # comment",
      "  - 残剑",
      "  - \"青霜\"",
      "",
      "  - 残剑",
      "---",
      "武器介绍"
    ].join("\n");
    expect(parseSimpleFrontmatter(md2).frontmatter.aliases).toEqual(["残剑", "青霜", "残剑"]);
    expect(parseFrontmatterAliases(md2)).toEqual(["残剑", "青霜"]);
  });

  it("extracts wikilinks while skipping embeds and normalizing subpaths/headings", () => {
    const raw = "参考 ![[地图.png]] 与 [[人物/林晚#外貌|师妹]]，以及 [[设定/青云宗.md]] 和 [[人物/林晚]]。";
    expect(extractWikiLinks(raw)).toEqual(["林晚", "青云宗"]);

    const promptText = cleanMarkdownForPrompt("---\nk: v\n---\n%%隐藏%%<!--注释-->![[图.png]]\n\n[[人物/林晚|师妹]]点头。");
    expect(promptText).toBe("师妹点头。");
  });

  it("cleans Markdown into pure web-novel prose and strips un-adopted expansion brackets", () => {
    const chapter = [
      "---",
      "chapter: 1",
      "---",
      "# 第01章 雨夜破庙",
      "",
      "> 卷首题记",
      "",
      "%%草稿备注：记得伏笔%%",
      "<!-- TODO: 检查节奏 -->",
      "![[参考插图.png]]",
      "",
      "[[人物/林晚|林晚]]攥紧**青霜剑**，眼神*微冷*，划去~~犹豫~~，看了一眼`剑穗`。",
      "（AI：这里补写一段风雪声效）",
      "",
      "她低声说道（声音微颤）：“走吧。”"
    ].join("\n");

    const pure = cleanMarkdownForPureCopy(chapter, { syntax: "prefixed", prefix: "AI" });
    expect(pure).toBe(
      [
        "第01章 雨夜破庙",
        "",
        "卷首题记",
        "",
        "林晚攥紧青霜剑，眼神微冷，划去犹豫，看了一眼剑穗。",
        "",
        "她低声说道（声音微颤）：“走吧。”"
      ].join("\n")
    );
  });

  it("counts net novel words accurately excluding Markdown syntax and un-adopted expansion prompts", () => {
    const chapter = [
      "---",
      "title: 测试章",
      "---",
      "# 第10章",
      "",
      "%% 隐藏注释 %%",
      "[[人物/林晚|林晚]]看了一眼**HP-100**，说道：“Hello world!”（AI：补一段环境描写）"
    ].join("\n");

    // Cleaned:
    // "第10章\n\n林晚看了一眼HP-100，说道：“Hello world!”"
    // Tokens/chars:
    // 第(1) 10(1) 章(1) = 3
    // 林晚看了一眼(6) HP-100(1) ，说道：“(5) Hello(1) world(1) ！”(2) = 16
    // Total = 19
    expect(countNovelNetWords(chapter, { syntax: "prefixed", prefix: "AI" })).toBe(19);
    expect(countNovelNetWords("   \n\t  ")).toBe(0);
    expect(countNovelNetWords("（AI：仅提示）", { syntax: "prefixed" })).toBe(0);
    // Default options should strip prefixed AI prompts without destroying ordinary parenthetical prose
    expect(cleanMarkdownForPureCopy("她低声说道（声音微颤）（AI：补环境描写）")).toBe("她低声说道（声音微颤）");
    expect(countNovelNetWords("她低声说道（声音微颤）（AI：补环境描写）")).toBe(11);
  });
});

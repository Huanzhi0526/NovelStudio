import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { shouldIndentMarkdownLine } from "../src/renderer/editor/extensions/novel-formatting";

const ROOT = resolve(".");

describe("v0.7.0 M4: editor empty-line indent & zero-overflow inline highlights", () => {
  it("indents empty prose lines while skipping frontmatter, code fences, and structured markdown lines", () => {
    // Empty & whitespace-only prose lines should align with 2em first-line indent
    expect(shouldIndentMarkdownLine("")).toBe(true);
    expect(shouldIndentMarkdownLine("   ")).toBe(true);
    expect(shouldIndentMarkdownLine("\t")).toBe(true);

    // Empty lines inside YAML frontmatter or fenced code blocks must NOT indent
    expect(shouldIndentMarkdownLine("", true, false)).toBe(false);
    expect(shouldIndentMarkdownLine("  ", true, false)).toBe(false);
    expect(shouldIndentMarkdownLine("", false, true)).toBe(false);
    expect(shouldIndentMarkdownLine("  ", false, true)).toBe(false);

    // Normal prose line indents
    expect(shouldIndentMarkdownLine("窗外雨声淅沥，灯光昏黄。")).toBe(true);

    // Non-prose structured Markdown lines stay flush left
    expect(shouldIndentMarkdownLine("---")).toBe(false);
    expect(shouldIndentMarkdownLine("# 第一章")).toBe(false);
    expect(shouldIndentMarkdownLine("## 第一节")).toBe(false);
    expect(shouldIndentMarkdownLine("### 小节")).toBe(false);
    expect(shouldIndentMarkdownLine("- 无序列表")).toBe(false);
    expect(shouldIndentMarkdownLine("* 无序列表")).toBe(false);
    expect(shouldIndentMarkdownLine("1. 有序列表")).toBe(false);
    expect(shouldIndentMarkdownLine("2) 有序列表")).toBe(false);
    expect(shouldIndentMarkdownLine("> 引用段落")).toBe(false);
    expect(shouldIndentMarkdownLine("```ts")).toBe(false);
    expect(shouldIndentMarkdownLine("~~~")).toBe(false);
    expect(shouldIndentMarkdownLine("***")).toBe(false);
    expect(shouldIndentMarkdownLine("| 列1 | 列2 |")).toBe(false);
    expect(shouldIndentMarkdownLine("%% 注释 %%")).toBe(false);
    expect(shouldIndentMarkdownLine("<!-- 注释 -->")).toBe(false);
  });

  it("applies ns-cm-indent-empty class in novel-formatting.ts and defines zero-overflow highlights in editor.css", () => {
    const formattingSrc = readFileSync(
      resolve(ROOT, "src/renderer/editor/extensions/novel-formatting.ts"),
      "utf8"
    );
    expect(formattingSrc).toContain("ns-cm-indent-empty");
    expect(formattingSrc).toContain("line.length === 0");

    const readBundledCss = (entryPath: string): string => {
      const raw = readFileSync(entryPath, "utf8");
      const dir = dirname(entryPath);
      return raw.replace(/@import\s+["']([^"']+)["'];/g, (_m, rel) =>
        readBundledCss(resolve(dir, rel))
      );
    };
    const editorCss = readBundledCss(resolve(ROOT, "src/renderer/styles/editor.css"));
    const emptyIndentBlock = /\.ns-cm-indent-empty\s*\{[^}]*\}/m.exec(editorCss)?.[0] ?? "";
    expect(emptyIndentBlock).toContain("padding-left: 2em");
    expect(emptyIndentBlock).toContain("text-indent: 0");

    // All 6 inline highlight colors must have zero horizontal padding & box-decoration-break: clone
    for (const color of ["red", "orange", "yellow", "green", "blue", "purple"]) {
      expect(editorCss).toContain(`.ns-cm-color-${color}`);
    }
    const sharedColorBlock =
      /\.ns-cm-color-red,\s*\.ns-cm-color-orange,\s*\.ns-cm-color-yellow,\s*\.ns-cm-color-green,\s*\.ns-cm-color-blue,\s*\.ns-cm-color-purple\s*\{[^}]*\}/m.exec(
        editorCss
      )?.[0] ?? "";
    expect(sharedColorBlock).toContain("padding: 0;");
    expect(sharedColorBlock).toContain("border-radius: 2px;");
    expect(sharedColorBlock).toContain("box-decoration-break: clone;");
    expect(sharedColorBlock).toContain("-webkit-box-decoration-break: clone;");
    expect(editorCss).not.toMatch(/\.ns-cm-color-[^{]*\{[^}]*padding:\s*0\s+2px/);

    const pendingPromptBlock = /\.ns-pending-prompt\s*\{[^}]*\}/m.exec(editorCss)?.[0] ?? "";
    expect(pendingPromptBlock).toContain("padding: 0;");
    expect(pendingPromptBlock).toContain("border-radius: 2px;");
    expect(pendingPromptBlock).toContain("box-decoration-break: clone;");
    expect(pendingPromptBlock).toContain("-webkit-box-decoration-break: clone;");
    expect(pendingPromptBlock).not.toContain("padding: 1px 3px");
  });

  it("keeps settings-v07.css strictly token-based with zero hardcoded colors", () => {
    const settingsCss = readFileSync(
      resolve(ROOT, "src/renderer/styles/settings-v07.css"),
      "utf8"
    );
    expect(settingsCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(settingsCss).not.toMatch(/\brgba?\s*\(/i);
  });
});

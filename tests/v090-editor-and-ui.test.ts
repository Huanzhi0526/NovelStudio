import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  collectLivePreviewDecorations,
  livePreviewExtension
} from "../src/renderer/editor/extensions/live-preview";
import {
  MarkdownTableWidget,
  parseMarkdownTable,
  parseTableAlignments,
  splitTableRowCells,
  tableLivePreviewField
} from "../src/renderer/editor/extensions/live-preview-tables";
import { countDescendantDocuments } from "../src/renderer/layout/tree-utils";
import { isManuscriptProsePath } from "../src/shared/doc-templates";
import { THEME_MODES, type FileTreeNode } from "../src/shared/types";

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, "");
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16)
  ];
}

function srgbToLuminanceY(hex: string): number {
  const [r, g, b] = parseHexRgb(hex).map((v) => Math.pow(v / 255, 2.4));
  let y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  if (y < 0.022) y += Math.pow(0.022 - y, 1.414);
  return y;
}

function computeApcaLc(textHex: string, bgHex: string): number {
  const yTxt = srgbToLuminanceY(textHex);
  const yBg = srgbToLuminanceY(bgHex);
  if (Math.abs(yBg - yTxt) < 0.0005) return 0;
  if (yBg > yTxt) {
    const sapc = (Math.pow(yBg, 0.56) - Math.pow(yTxt, 0.57)) * 1.14;
    return sapc < 0.1 ? 0 : (sapc - 0.027) * 100;
  }
  const sapc = (Math.pow(yBg, 0.65) - Math.pow(yTxt, 0.62)) * 1.14;
  return sapc > -0.1 ? 0 : (sapc + 0.027) * 100;
}

function extractThemeBlock(css: string, theme: string): string {
  const marker = `[data-theme="${theme}"]`;
  const idx = css.indexOf(marker);
  if (idx < 0) throw new Error(`Missing theme block: ${marker}`);
  const openBrace = css.indexOf("{", idx);
  const closeBrace = css.indexOf("}", openBrace);
  return css.slice(openBrace + 1, closeBrace);
}

function extractCssVar(block: string, varName: string): string {
  const re = new RegExp(`${varName}\\s*:\\s*([^;]+);`);
  const m = re.exec(block);
  if (!m) throw new Error(`Missing CSS var ${varName}`);
  return m[1].trim();
}

describe("v0.9.0 genre-split typography, GFM table/list live preview & UI polish", () => {
  it("isManuscriptProsePath returns true only for files under 正文/ in both single-book and vault modes", () => {
    expect(isManuscriptProsePath("正文/01.md", "single-book")).toBe(true);
    expect(isManuscriptProsePath("正文/第一卷/第一章.md", "single-book")).toBe(true);
    expect(isManuscriptProsePath("正文\\01.md", "single-book")).toBe(true);

    expect(isManuscriptProsePath("大纲/总纲.md", "single-book")).toBe(false);
    expect(isManuscriptProsePath("人物/林晚.md", "single-book")).toBe(false);
    expect(isManuscriptProsePath("设定/青云宗.md", "single-book")).toBe(false);
    expect(isManuscriptProsePath("资料/参考.md", "single-book")).toBe(false);
    expect(isManuscriptProsePath("AGENTS.md", "single-book")).toBe(false);
    expect(isManuscriptProsePath("创作日志.md", "single-book")).toBe(false);
    expect(isManuscriptProsePath("大纲/正文/草稿.md", "single-book")).toBe(false);

    expect(isManuscriptProsePath("山河剑气/正文/01.md", "vault")).toBe(true);
    expect(isManuscriptProsePath("山河剑气\\正文\\第一卷\\01.md", "vault")).toBe(true);
    expect(isManuscriptProsePath("正文/01.md", "vault")).toBe(false);
    expect(isManuscriptProsePath("山河剑气/大纲/总纲.md", "vault")).toBe(false);
    expect(isManuscriptProsePath("山河剑气/人物/林晚.md", "vault")).toBe(false);
    expect(isManuscriptProsePath("山河剑气/设定/世界观.md", "vault")).toBe(false);
    expect(isManuscriptProsePath("山河剑气/AGENTS.md", "vault")).toBe(false);
    expect(isManuscriptProsePath("山河剑气/大纲/正文/草稿.md", "vault")).toBe(false);
  });

  it("countDescendantDocuments recursively counts files only and ignores empty/nested folder counts", () => {
    const emptyFolder: FileTreeNode = {
      id: "设定/空目录",
      relPath: "设定/空目录",
      name: "空目录",
      kind: "folder",
      extension: "",
      children: [
        {
          id: "设定/空目录/子空目录",
          relPath: "设定/空目录/子空目录",
          name: "子空目录",
          kind: "folder",
          extension: "",
          children: []
        }
      ]
    };
    expect(countDescendantDocuments(emptyFolder)).toBe(0);

    const charactersFolder: FileTreeNode = {
      id: "人物",
      relPath: "人物",
      name: "人物",
      kind: "folder",
      extension: "",
      children: [
        { id: "人物/主角.md", relPath: "人物/主角.md", name: "主角.md", kind: "file", extension: ".md" },
        {
          id: "人物/配角",
          relPath: "人物/配角",
          name: "配角",
          kind: "folder",
          extension: "",
          children: [
            { id: "人物/配角/师父.md", relPath: "人物/配角/师父.md", name: "师父.md", kind: "file", extension: ".md" },
            { id: "人物/配角/反派.md", relPath: "人物/配角/反派.md", name: "反派.md", kind: "file", extension: ".md" }
          ]
        },
        emptyFolder
      ]
    };
    expect(countDescendantDocuments(charactersFolder)).toBe(3);
    expect(countDescendantDocuments(charactersFolder)).toBe(3);
  });

  it("parses GFM tables with alignments, escaped pipes, inline code pipes, and [[Target|Alias]] wikilinks", () => {
    const cells = splitTableRowCells(
      "| [[Alice|阿莉丝]] | **冷静** `a|b` | x \\| y |",
      10
    );
    expect(cells.map((c) => c.text)).toEqual([
      "[[Alice|阿莉丝]]",
      "**冷静** `a|b`",
      "x | y"
    ]);
    expect(cells[0].sourcePos).toBe(12);

    expect(parseTableAlignments("| :--- | :---: | ---: | --- |")).toEqual([
      "left",
      "center",
      "right",
      null
    ]);
  });

  it("replaces GFM tables with block widget when cursor is outside and reveals source lines when inside", () => {
    const docText = [
      "---",
      "title: 人物设定",
      "---",
      "",
      "| 姓名 | 性格 | 备注 |",
      "| :--- | :---: | ---: |",
      "| [[Alice|阿莉丝]] | **冷静** | a \\| b |",
      "",
      "- 条目一",
      "- 条目二",
      "",
      "---"
    ].join("\n");

    const tableStart = docText.indexOf("| 姓名");
    const tableEnd = docText.indexOf("a \\| b |") + "a \\| b |".length;

    const stateOutside = EditorState.create({
      doc: docText,
      selection: { anchor: 0 },
      extensions: [markdown({ base: markdownLanguage }), livePreviewExtension(true)]
    });

    const parsed = parseMarkdownTable(stateOutside.doc, tableStart, tableEnd);
    expect(parsed).not.toBeNull();
    expect(parsed?.headers.map((h) => h.text)).toEqual(["姓名", "性格", "备注"]);
    expect(parsed?.alignments).toEqual(["left", "center", "right"]);
    expect(parsed?.rows[0].map((c) => c.text)).toEqual(["[[Alice|阿莉丝]]", "**冷静**", "a | b"]);

    const outsideSet = stateOutside.field(tableLivePreviewField);
    const widgets: MarkdownTableWidget[] = [];
    outsideSet.between(0, docText.length, (_from, _to, val) => {
      if (val.spec.widget instanceof MarkdownTableWidget) {
        widgets.push(val.spec.widget);
      }
    });
    expect(widgets).toHaveLength(1);
    expect(widgets[0].table.rows[0][0].text).toBe("[[Alice|阿莉丝]]");

    // BulletList & HorizontalRule decorations in live preview when cursor is at 0
    const lpOutside = collectLivePreviewDecorations(stateOutside, [{ from: 0, to: docText.length }]);
    const lineClasses: string[] = [];
    let replaceCount = 0;
    lpOutside.decorations.between(0, docText.length, (_from, _to, val) => {
      if (val.spec.class) lineClasses.push(val.spec.class);
      if (val.spec.widget) replaceCount += 1;
    });
    expect(lineClasses).toContain("ns-cm-list-line");
    expect(lineClasses).toContain("ns-cm-hr-line");
    expect(replaceCount).toBeGreaterThanOrEqual(3); // 2 bullet marks + 1 hr

    // Cursor inside table -> falls back to ns-cm-table-source-line and removes replace widget
    const stateInside = EditorState.create({
      doc: docText,
      selection: { anchor: tableStart + 4 },
      extensions: [markdown({ base: markdownLanguage }), livePreviewExtension(true)]
    });
    const insideSet = stateInside.field(tableLivePreviewField);
    const insideWidgets: unknown[] = [];
    const tableSourceClasses: string[] = [];
    insideSet.between(0, docText.length, (_from, _to, val) => {
      if (val.spec.widget) insideWidgets.push(val.spec.widget);
      if (val.spec.class) tableSourceClasses.push(val.spec.class);
    });
    expect(insideWidgets).toHaveLength(0);
    expect(tableSourceClasses).toEqual([
      "ns-cm-table-source-line",
      "ns-cm-table-source-line",
      "ns-cm-table-source-line"
    ]);
  });

  it("calibrates all 6 themes in tokens.css to APCA eye-comfort contrast without pure-white glare", () => {
    const tokensCss = readFileSync(resolve("src/renderer/styles/tokens.css"), "utf8");
    const starkWhiteHexes = new Set(["#ffffff", "#fdfcff", "#fffdf9"]);

    for (const theme of THEME_MODES) {
      const block = extractThemeBlock(tokensCss, theme);
      const surface = extractCssVar(block, "--bg-surface");
      const textPrimary = extractCssVar(block, "--text-primary");
      const textSecondary = extractCssVar(block, "--text-secondary");
      const gridLine = extractCssVar(block, "--editor-grid-line");

      expect(starkWhiteHexes.has(surface.toLowerCase()), `${theme} --bg-surface glare`).toBe(false);
      expect(textPrimary.toLowerCase(), `${theme} pure-black ink`).not.toBe("#000000");

      const absLc = Math.abs(computeApcaLc(textPrimary, surface));
      const secLc = Math.abs(computeApcaLc(textSecondary, surface));
      if (theme === "dark") {
        expect(absLc, `${theme} APCA |Lc|=${absLc.toFixed(2)}`).toBeGreaterThanOrEqual(75);
        expect(absLc, `${theme} APCA |Lc|=${absLc.toFixed(2)}`).toBeLessThanOrEqual(86);
      } else {
        expect(absLc, `${theme} APCA |Lc|=${absLc.toFixed(2)}`).toBeGreaterThanOrEqual(85);
        expect(absLc, `${theme} APCA |Lc|=${absLc.toFixed(2)}`).toBeLessThanOrEqual(97.5);
      }
      expect(absLc - secLc, `${theme} primary-secondary hierarchy delta`).toBeGreaterThanOrEqual(12);

      const alphaMatch = /rgba\([^,]+,[^,]+,[^,]+,\s*([0-9.]+)\s*\)/.exec(gridLine);
      expect(alphaMatch, `${theme} --editor-grid-line alpha`).not.toBeNull();
      const alpha = Number.parseFloat(alphaMatch![1]);
      expect(alpha).toBeLessThanOrEqual(0.16);
    }
  });

  it("preserves UI de-noising, full header drag, and genre-scoped ruled paper CSS invariants", () => {
    const assistantWs = readFileSync(resolve("src/renderer/assistant/AssistantWorkspace.tsx"), "utf8");
    expect(assistantWs).not.toContain("messageCount");

    const diffCard = readFileSync(resolve("src/renderer/assistant/FileChangeDiffCard.tsx"), "utf8");
    expect(diffCard).toContain("useState(false)");
    expect(diffCard).toContain("change.renamedFrom");

    const heroCss = readFileSync(resolve("src/renderer/styles/home/bookshelf-hero.css"), "utf8");
    expect(heroCss).toContain("flex: 0 1 auto;");
    expect(heroCss).toContain("-webkit-app-region: drag;");

    const topbarCss = readFileSync(resolve("src/renderer/styles/workbench/topbar-tabs.css"), "utf8");
    expect(topbarCss).not.toContain(".ns-topbar .ns-header-book-tabs-strip");

    const proseCss = readFileSync(resolve("src/renderer/styles/editor/cm6-prose.css"), "utf8");
    expect(proseCss).toContain('.ns-cm-host[data-doc-genre="manuscript"]');
    expect(proseCss).toContain('.ns-cm-host[data-doc-genre="structured"]');
  });
});

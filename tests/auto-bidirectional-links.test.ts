import { EditorState } from "@codemirror/state";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildBookIndex } from "../src/main/book/book-index";
import { buildBookEntityGraph } from "../src/main/book/entity-graph";
import { entityHighlightExtension } from "../src/renderer/editor/extensions/entity-highlight";
import {
  findEntityMatchesInText,
  findFirstEntityOccurrencesInText
} from "../src/shared/entity-matcher";
import type { EntityDictionaryItem } from "../src/shared/types";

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
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("shared entity-matcher: first-occurrence & code/frontmatter skipping", () => {
  const entities: EntityDictionaryItem[] = [
    {
      term: "陈晨",
      relPath: "青萍录/人物/主角/陈晨.md",
      bookRelPath: "人物/主角/陈晨.md",
      title: "陈晨",
      kind: "character",
      summary: "本书主角",
      aliases: ["阿晨", "少侠"]
    },
    {
      term: "阿晨",
      relPath: "青萍录/人物/主角/陈晨.md",
      bookRelPath: "人物/主角/陈晨.md",
      title: "陈晨",
      kind: "character",
      summary: "本书主角",
      aliases: ["阿晨", "少侠"]
    },
    {
      term: "青云剑法",
      relPath: "青萍录/设定/青云剑法.md",
      bookRelPath: "设定/青云剑法.md",
      title: "青云剑法",
      kind: "setting",
      summary: "宗门剑诀",
      aliases: []
    },
    {
      term: "青云",
      relPath: "青萍录/设定/青云宗.md",
      bookRelPath: "设定/青云宗.md",
      title: "青云宗",
      kind: "setting",
      summary: "修仙宗门",
      aliases: []
    },
    {
      term: "天劫卷",
      relPath: "青萍录/设定/天劫卷.md",
      bookRelPath: "设定/天劫卷.md",
      title: "天劫卷",
      kind: "outline",
      summary: "核心大纲设定",
      aliases: []
    }
  ];

  it("returns only the first occurrence per entity relPath across protagonist, setting, and outline terms", () => {
    const doc = [
      "---",
      "title: 第1章 风起",
      "description: 陈晨与青云剑法",
      "---",
      "```ts",
      "const hero = '陈晨';",
      "const skill = '青云剑法';",
      "```",
      "行内代码 `陈晨` 与 ``青云`` 以及 [[天劫卷]] 都应跳过。",
      "（AI：让陈晨再多想一会儿）",
      "夜雨之中，陈晨第一次拔剑，身后的青云宗弟子低声议论。",
      "阿晨随后施展青云剑法，陈晨又一次挥剑，青云剑法震动了天劫卷。"
    ].join("\n");

    const allMatches = findEntityMatchesInText(doc, entities, {
      expansionOptions: { syntax: "prefixed", prefix: "AI" }
    });
    expect(allMatches.map((m) => m.entity.term)).toEqual([
      "陈晨",
      "青云",
      "阿晨",
      "青云剑法",
      "陈晨",
      "青云剑法",
      "天劫卷"
    ]);

    const firstMatches = findFirstEntityOccurrencesInText(doc, entities, {
      expansionOptions: { syntax: "prefixed", prefix: "AI" }
    });

    // 陈晨 (protagonist) matched once (ignoring later 阿晨 alias & repeat 陈晨)
    // 青云, 青云剑法, 天劫卷 each matched once
    expect(firstMatches.map((m) => m.entity.term)).toEqual([
      "陈晨",
      "青云",
      "青云剑法",
      "天劫卷"
    ]);
    expect(doc.slice(firstMatches[0].from, firstMatches[0].to)).toBe("陈晨");
    expect(firstMatches[0].from).toBe(doc.indexOf("陈晨第一次拔剑"));
  });

  it("skips self-references when selfRelPath is provided", () => {
    const selfDoc = "# 陈晨\n\n陈晨是青萍山弟子，修炼青云剑法。";
    const matches = findFirstEntityOccurrencesInText(selfDoc, entities, {
      selfRelPath: "青萍录/人物/主角/陈晨.md"
    });
    expect(matches.map((m) => m.entity.term)).toEqual(["青云剑法"]);
  });

  it("activates entityHighlightExtension for non-manuscript notes without requiring isManuscript=true", () => {
    const state = EditorState.create({
      doc: "陈晨曾在青云宗学习青云剑法，陈晨日后成名。",
      extensions: [
        entityHighlightExtension({
          enabled: true,
          isManuscript: false,
          selfRelPath: "青萍录/设定/青云宗.md",
          getEntities: () => entities
        })
      ]
    });
    expect(state.doc.toString()).not.toContain("[[");
  });
});

describe("buildBookIndex: automatic bidirectional outgoingBySource & backlinksByTarget", () => {
  it("populates outgoingBySource and auto backlinksByTarget without duplicating explicit wikilinks", () => {
    const vaultRoot = createTempDir("ns-auto-links-idx-");
    const bookRoot = join(vaultRoot, "青萍录");

    writeFile(
      join(bookRoot, "人物/主角/陈晨.md"),
      `---\ntitle: 陈晨\naliases: [阿晨]\n---\n少年剑客，自幼在青萍山长大，佩剑寒霜剑。\n`
    );
    writeFile(
      join(bookRoot, "人物/配角/林晚.md"),
      `---\ntitle: 林晚\naliases: [师妹]\n---\n陈晨的同门师妹，善使双剑。\n`
    );
    writeFile(
      join(bookRoot, "设定/世界观/寒霜剑.md"),
      `---\ntitle: 寒霜剑\n---\n极北玄铁所铸。\n`
    );
    writeFile(
      join(bookRoot, "正文/第一卷/第01章_初遇.md"),
      [
        "---",
        "title: 第01章 初遇",
        "---",
        "第一行提到阿晨在山门前练剑，陈晨心无旁骛。",
        "第二行[[人物/配角/林晚|林晚]]走来，师妹递过寒霜剑，又问了一句阿晨的伤势。"
      ].join("\n")
    );

    const index = buildBookIndex(vaultRoot, bookRoot, "vault", "青萍录");

    const ch1Rel = "青萍录/正文/第一卷/第01章_初遇.md";
    const chenRel = "青萍录/人物/主角/陈晨.md";
    const linRel = "青萍录/人物/配角/林晚.md";
    const swordRel = "青萍录/设定/世界观/寒霜剑.md";

    const ch1Outgoing = index.outgoingBySource?.[ch1Rel] ?? [];
    expect(ch1Outgoing).toHaveLength(3);
    expect(ch1Outgoing.map((h) => [h.targetRelPath, h.source, h.lineNumber, h.term])).toEqual([
      [chenRel, "auto", 4, "阿晨"],
      [linRel, "wikilink", 5, "林晚"],
      [swordRel, "auto", 5, "寒霜剑"]
    ]);
    expect(ch1Outgoing[0].targetKind).toBe("character");
    expect(ch1Outgoing[0].snippet).toContain("第一行提到阿晨");

    // Chen Chen card must not self-link, and receives auto backlinks from Chapter 1 and Lin Wan
    const chenBacklinks = index.backlinksByTarget[chenRel] ?? [];
    expect(chenBacklinks.some((b) => b.sourceRelPath === chenRel)).toBe(false);
    expect(chenBacklinks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceRelPath: ch1Rel,
          sourceTitle: "第01章 初遇",
          lineNumber: 4,
          source: "auto"
        }),
        expect.objectContaining({
          sourceRelPath: linRel,
          sourceTitle: "林晚",
          lineNumber: 5,
          source: "auto"
        })
      ])
    );

    // Lin Wan was linked explicitly by [[...]] in Ch1, so no duplicate auto backlink from Ch1
    const linBacklinks = index.backlinksByTarget[linRel] ?? [];
    expect(linBacklinks).toHaveLength(1);
    expect(linBacklinks[0]).toMatchObject({
      sourceRelPath: ch1Rel,
      lineNumber: 5,
      source: "wikilink"
    });
  });
});

describe("buildBookEntityGraph: automatic plain-text mention edges", () => {
  it("connects character and setting cards via automatic first-occurrence mentions without self-loops or duplicates", () => {
    const workspaceRoot = createTempDir("ns-auto-graph-");
    const bookDir = join(workspaceRoot, "青萍录");

    writeFile(
      join(bookDir, "人物/主角/陈晨.md"),
      [
        "---",
        "title: 陈晨",
        "aliases: [阿晨]",
        "relations:",
        "  - target: 林晚",
        "    label: 同门",
        "---",
        "陈晨自幼持寒霜剑修行，与林晚一同拜入山门，后又得到玄铁令。"
      ].join("\n")
    );
    writeFile(
      join(bookDir, "人物/配角/林晚.md"),
      "---\ntitle: 林晚\n---\n常与阿晨切磋剑术，敬重阿晨的剑心。\n"
    );
    writeFile(
      join(bookDir, "设定/寒霜剑.md"),
      "# 寒霜剑\n\n寒霜剑剑身刻有玄铁令同源铭文。\n"
    );
    writeFile(
      join(bookDir, "设定/玄铁令.md"),
      "# 玄铁令\n\n青萍山掌门信物。\n"
    );

    const graph = buildBookEntityGraph(workspaceRoot, bookDir, "vault", "青萍录");

    // No self-loops
    expect(graph.links.some((l) => l.source === l.target)).toBe(false);

    // Preserves yaml_relation label and does not duplicate 陈晨 -> 林晚
    const chenToLin = graph.links.filter(
      (l) => l.source === "人物/主角/陈晨.md" && l.target === "人物/配角/林晚.md"
    );
    expect(chenToLin).toHaveLength(1);
    expect(chenToLin[0].origin).toBe("yaml_relation");
    expect(chenToLin[0].label).toBe("同门");

    // Auto edges from plain-text mentions (no [[...]] needed)
    expect(graph.links).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: "人物/主角/陈晨.md",
          target: "设定/寒霜剑.md"
        }),
        expect.objectContaining({
          source: "人物/主角/陈晨.md",
          target: "设定/玄铁令.md"
        }),
        expect.objectContaining({
          source: "人物/配角/林晚.md",
          target: "人物/主角/陈晨.md"
        }),
        expect.objectContaining({
          source: "设定/寒霜剑.md",
          target: "设定/玄铁令.md"
        })
      ])
    );
  });
});

import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpHttpServer } from "../src/main/agent/mcp-server";
import { AssistantSessionStore } from "../src/main/agent/session-store";
import { buildBookEntityGraph } from "../src/main/book/entity-graph";
import { scanBookAutoOutline } from "../src/main/book/outline-scanner";
import { VaultBookAdapter } from "../src/main/book/vault-book-adapter";
import { reorderBookDirectory } from "../src/main/book/workspace-order";
import {
  createEmptyJsonCanvas,
  parseJsonCanvas,
  serializeJsonCanvas,
  type JsonCanvasDocument
} from "../src/shared/canvas-graph-types";

const tempDirs: string[] = [];

function createTempBookFixture(): { workspaceRoot: string; bookDir: string; sessionDir: string } {
  const root = mkdtempSync(join(tmpdir(), "ns-m4-canvas-graph-"));
  tempDirs.push(root);
  const workspaceRoot = join(root, "vault");
  const bookDir = join(workspaceRoot, "青萍剑录");
  const sessionDir = join(root, "session");

  mkdirSync(join(bookDir, "人物"), { recursive: true });
  mkdirSync(join(bookDir, "设定"), { recursive: true });
  mkdirSync(join(bookDir, "大纲"), { recursive: true });
  mkdirSync(join(bookDir, "正文", "第一卷_风起"), { recursive: true });

  return { workspaceRoot, bookDir, sessionDir };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("Milestone 4: JSON Canvas 1.0, Entity Graph, Auto Outline, and Board MCP Undo", () => {
  it("parses, round-trip serializes JSON Canvas 1.0 (text/file/link/group/edges), and handles invalid JSON safely", () => {
    const empty = createEmptyJsonCanvas();
    expect(empty).toEqual({ nodes: [], edges: [] });
    expect(parseJsonCanvas("   ")).toEqual({ ok: true, doc: empty });

    const doc: JsonCanvasDocument = {
      nodes: [
        { id: "g1", type: "group", x: 0, y: 0, width: 600, height: 400, label: "第一卷势力" },
        { id: "t1", type: "text", x: 20, y: 40, width: 220, height: 120, text: "# 青萍剑\n核心线索", color: "2" },
        { id: "f1", type: "file", x: 280, y: 40, width: 240, height: 160, file: "人物/林晚.md", color: "5" },
        { id: "l1", type: "link", x: 280, y: 240, width: 240, height: 90, url: "https://jsoncanvas.org" }
      ],
      edges: [
        {
          id: "e1",
          fromNode: "t1",
          fromSide: "right",
          toNode: "f1",
          toSide: "left",
          toEnd: "arrow",
          label: "佩剑归属",
          color: "4"
        }
      ]
    };

    const raw = serializeJsonCanvas(doc);
    const parsed = parseJsonCanvas(raw);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.doc).toEqual(doc);
    }

    const badJson = parseJsonCanvas("{ invalid json");
    expect(badJson.ok).toBe(false);
    if (!badJson.ok) {
      expect(badJson.error).toContain("JSON Canvas");
    }

    const badRoot = parseJsonCanvas("[]");
    expect(badRoot.ok).toBe(false);

    const badNodeType = parseJsonCanvas(
      JSON.stringify({ nodes: [{ id: "x", type: "unknown", x: 0, y: 0, width: 100, height: 100 }], edges: [] })
    );
    expect(badNodeType.ok).toBe(false);
  });

  it("builds entity graph excluding 正文/ and 大纲/ by default, resolves aliases, YAML relations, and wikilink labels", () => {
    const { workspaceRoot, bookDir } = createTempBookFixture();

    writeFileSync(
      join(bookDir, "人物", "顾长风.md"),
      [
        "---",
        "title: 顾长风",
        "aliases: [青萍剑客, 长风]",
        "relations:",
        '  - target: "[[林晚]]"',
        '    label: "师徒"',
        "  - target: 寒霜剑",
        "    label: 佩剑",
        "---",
        "青城山外门弟子，后在雨夜中与[[阿晚]]（师妹）并肩作战，手持[[寒霜剑]](本命法宝)。",
        ""
      ].join("\n"),
      "utf8"
    );

    writeFileSync(
      join(bookDir, "人物", "林晚.md"),
      [
        "---",
        "title: 林晚",
        "aliases: [阿晚]",
        "---",
        "青衣剑修，受[[长风]]所托看守古刹，在[[青萍总纲]]中另有伏笔。",
        ""
      ].join("\n"),
      "utf8"
    );

    writeFileSync(
      join(bookDir, "设定", "寒霜剑.md"),
      "# 寒霜剑\n\n极北玄铁所铸之灵剑。\n",
      "utf8"
    );

    writeFileSync(
      join(bookDir, "大纲", "青萍总纲.md"),
      "# 青萍总纲\n\n围绕[[顾长风]]与[[林晚]]展开的三卷总纲。\n",
      "utf8"
    );

    writeFileSync(
      join(bookDir, "正文", "第一卷_风起", "第01章_破庙.md"),
      "雨夜里[[顾长风]]拔出了[[寒霜剑]]。\n",
      "utf8"
    );

    const defaultGraph = buildBookEntityGraph(workspaceRoot, bookDir, "vault", "青萍剑录");
    expect(defaultGraph.includeOutline).toBe(false);
    expect(defaultGraph.nodes.map((n) => n.bookRelPath).sort()).toEqual([
      "人物/林晚.md",
      "人物/顾长风.md",
      "设定/寒霜剑.md"
    ]);
    // Must never pull 正文/ or 大纲/ into default graph
    expect(defaultGraph.nodes.some((n) => n.bookRelPath.startsWith("正文/"))).toBe(false);
    expect(defaultGraph.nodes.some((n) => n.bookRelPath.startsWith("大纲/"))).toBe(false);

    const guToLin = defaultGraph.links.find(
      (l) => l.source === "人物/顾长风.md" && l.target === "人物/林晚.md"
    );
    expect(guToLin).toBeDefined();
    expect(guToLin?.origin).toBe("yaml_relation");
    expect(guToLin?.label).toContain("师徒");
    expect(guToLin?.label).toContain("师妹");

    const guToSword = defaultGraph.links.find(
      (l) => l.source === "人物/顾长风.md" && l.target === "设定/寒霜剑.md"
    );
    expect(guToSword).toBeDefined();
    expect(guToSword?.origin).toBe("yaml_relation");
    expect(guToSword?.label).toContain("佩剑");
    expect(guToSword?.label).toContain("本命法宝");

    const linToGu = defaultGraph.links.find(
      (l) => l.source === "人物/林晚.md" && l.target === "人物/顾长风.md"
    );
    expect(linToGu).toBeDefined();
    expect(linToGu?.origin).toBe("wikilink");

    const withOutline = buildBookEntityGraph(workspaceRoot, bookDir, "vault", "青萍剑录", {
      includeOutline: true
    });
    expect(withOutline.includeOutline).toBe(true);
    expect(withOutline.nodes.some((n) => n.bookRelPath === "大纲/青萍总纲.md")).toBe(true);
    expect(withOutline.nodes.some((n) => n.bookRelPath.startsWith("正文/"))).toBe(false);
  });

  it("scans auto outline strictly following .novel-studio/order.json and extracts synopses and net word counts", () => {
    const { workspaceRoot, bookDir } = createTempBookFixture();

    writeFileSync(
      join(bookDir, "大纲", "卷二细纲.md"),
      "# 卷二\n\n主角前往东海寻找真相。\n",
      "utf8"
    );
    writeFileSync(
      join(bookDir, "大纲", "总纲.md"),
      "---\ntitle: 全书总纲\n---\n\n# 总纲\n\n少年立志问道，历经三劫终成剑尊。\n",
      "utf8"
    );
    writeFileSync(
      join(bookDir, "正文", "第一卷_风起", "第02章_惊鸿.md"),
      "# 第02章\n\n剑气纵横三千里（AI：扩写战斗细节）。\n",
      "utf8"
    );
    writeFileSync(
      join(bookDir, "正文", "第一卷_风起", "第01章_破庙.md"),
      "# 第01章\n\n暴雨如注，破庙孤灯摇曳。\n\n第二段内容。\n",
      "utf8"
    );

    reorderBookDirectory(workspaceRoot, bookDir, "大纲", ["总纲.md", "卷二细纲.md"]);
    reorderBookDirectory(workspaceRoot, bookDir, "正文/第一卷_风起", [
      "第01章_破庙.md",
      "第02章_惊鸿.md"
    ]);

    const items = scanBookAutoOutline(workspaceRoot, bookDir, "vault", "青萍剑录");
    const outlines = items.filter((i) => i.kind === "outline");
    const chapters = items.filter((i) => i.kind === "chapter");

    expect(outlines.map((i) => i.bookRelPath)).toEqual(["大纲/总纲.md", "大纲/卷二细纲.md"]);
    expect(outlines[0].title).toBe("全书总纲");
    expect(outlines[0].synopsis).toBe("少年立志问道，历经三劫终成剑尊。");

    expect(chapters.map((i) => i.bookRelPath)).toEqual([
      "正文/第一卷_风起/第01章_破庙.md",
      "正文/第一卷_风起/第02章_惊鸿.md"
    ]);
    expect(chapters[0].workspaceRelPath).toBe("青萍剑录/正文/第一卷_风起/第01章_破庙.md");
    expect(chapters[0].synopsis).toBe("暴雨如注，破庙孤灯摇曳。");
    // "# 第01章"(3) + "暴雨如注，破庙孤灯摇曳。"(12) + "第二段内容。"(6) = 21
    expect(chapters[0].wordCount).toBe(21);
    // Un-adopted (AI: ...) prompt must be excluded: "# 第02章"(3) + "剑气纵横三千里"(7) + "。"(1) = 11
    expect(chapters[1].wordCount).toBe(11);
  });

  it("modifies board via MCP board_write/board_patch with linkedRelPath warnings and reverts cleanly via undoCheckpoint", async () => {
    const { bookDir, sessionDir } = createTempBookFixture();
    writeFileSync(join(bookDir, "正文", "第一卷_风起", "第01章_破庙.md"), "初章正文。\n", "utf8");

    const adapter = new VaultBookAdapter({ bookRoot: bookDir });
    const store = new AssistantSessionStore(sessionDir);

    const server = new McpHttpServer({
      getContext: () => ({
        adapter,
        onWriteSnapshot: (snap, summary) => ({
          changeId: store.recordCheckpoint(snap, summary).fileChange.changeId
        })
      })
    });

    const { url, token } = await server.start();
    const callTool = async (name: string, args: Record<string, unknown>) => {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: Math.random(),
          method: "tools/call",
          params: { name, arguments: args }
        })
      });
      const json = (await res.json()) as {
        result: { isError?: boolean; content: Array<{ text: string }> };
      };
      return JSON.parse(json.result.content[0].text) as Record<string, unknown>;
    };

    try {
      const writeRes = await callTool("board_write", {
        summary: "初始化故事看板",
        board: {
          version: 1,
          updatedAt: new Date().toISOString(),
          storylineBoard: {
            lanes: [{ id: "main", name: "主线", color: "#8b5c2e" }],
            cards: [
              {
                id: "c1",
                title: "破庙遇险",
                laneId: "main",
                linkedRelPath: "正文/第一卷_风起/第01章_破庙.md",
                position: { x: 40, y: 60 }
              },
              {
                id: "c2",
                title: "未创建章节",
                linkedRelPath: "正文/不存在.md",
                position: { x: 320, y: 60 }
              }
            ],
            edges: [{ id: "e1", source: "c1", target: "c2", label: "因果递进" }]
          },
          curveChart: {
            yMin: 0,
            yMax: 10,
            series: [
              {
                id: "s1",
                name: "张力",
                color: "#2563eb",
                visible: true,
                points: [{ id: "p1", order: 0, label: "开篇", value: 4 }]
              }
            ]
          },
          outlineTree: { mode: "auto_from_files", nodes: [] }
        }
      });

      expect(writeRes.ok).toBe(true);
      expect(Array.isArray(writeRes.warnings)).toBe(true);
      expect((writeRes.warnings as string[]).some((w) => w.includes("正文/不存在.md"))).toBe(true);
      expect(adapter.readBoard().storylineBoard.cards).toHaveLength(2);

      const patchRes = await callTool("board_patch", {
        summary: "新增情绪节点",
        ops: [
          {
            op: "upsertPoint",
            seriesId: "s1",
            point: { id: "p2", order: 1, label: "高潮", value: 9 }
          }
        ]
      });
      expect(patchRes.ok).toBe(true);
      expect(adapter.readBoard().curveChart.series[0].points).toHaveLength(2);

      const firstChangeId = String(writeRes.changeId);
      const undoRes = store.undoCheckpoint(firstChangeId, true, adapter);
      expect(undoRes.relPath).toBe(".novel-studio/board.json");
      expect(adapter.readBoard().storylineBoard.cards).toHaveLength(0);
      expect(() => readFileSync(join(bookDir, ".novel-studio", "board.json"), "utf8")).toThrow();
    } finally {
      await server.close();
    }
  });
});

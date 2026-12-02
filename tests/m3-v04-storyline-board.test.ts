import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { syncBookBoardLinks } from "../src/main/book/board-link-sync";
import { migrateBoardV1ToV2, migrateBoardV2ToV3 } from "../src/main/book/board-migration";
import {
  applyBoardPatch,
  createEmptyBoard,
  validateBoard
} from "../src/main/book/book-config-schema";
import {
  extractBoardCleanPreview,
  scanOutlinePresetData
} from "../src/main/book/outline-scanner";
import { VaultBookAdapter } from "../src/main/book/vault-book-adapter";
import { reorderBookDirectory } from "../src/main/book/workspace-order";
import type { BookVisualBoardV1, BookVisualBoardV2 } from "../src/shared/types";

const tempDirs: string[] = [];

function makeTempBookFixture(): { workspaceRoot: string; bookRoot: string } {
  const workspaceRoot = mkdtempSync(join(tmpdir(), "ns-m3-board-"));
  tempDirs.push(workspaceRoot);
  const bookRoot = join(workspaceRoot, "雾港信箱");
  mkdirSync(join(bookRoot, "大纲", "第一卷", "第一章", "第三层", "第四层越界"), { recursive: true });
  mkdirSync(join(bookRoot, "大纲", "第二卷"), { recursive: true });
  mkdirSync(join(bookRoot, "正文", "第一卷"), { recursive: true });
  mkdirSync(join(bookRoot, "设定"), { recursive: true });
  mkdirSync(join(bookRoot, ".novel-studio"), { recursive: true });
  return { workspaceRoot, bookRoot };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Milestone 3: BookVisualBoard v1 -> v2 -> v3 migration, outline scanner & v3 patches", () => {
  it("losslessly migrates v1 storyline, isolated cards, curveChart series, and custom outline nodes through v2 to v3", () => {
    const v1: BookVisualBoardV1 = {
      version: 1,
      updatedAt: "2026-12-01T10:00:00.000Z",
      storylineBoard: {
        lanes: [{ id: "main", name: "主线", color: "5" }],
        cards: [
          {
            id: "c1",
            title: "初入雾港",
            summary: "主角抵达码头",
            laneId: "main",
            linkedRelPath: "大纲/第一卷/开篇.md",
            position: { x: 50, y: 100 }
          },
          {
            id: "c2",
            title: "灯塔密会",
            linkedRelPath: "正文/第一卷/第02章.md",
            position: { x: 320, y: 100 }
          },
          {
            id: "c3",
            title: "零散灵感卡",
            summary: "尚未串联的支线伏笔",
            linkedRelPath: "设定/旧怀表.md",
            position: { x: 80, y: 300 }
          }
        ],
        edges: [{ id: "e1", source: "c1", target: "c2", label: "因果" }]
      },
      curveChart: {
        yMin: 0,
        yMax: 10,
        series: [
          {
            id: "tension",
            name: "情绪张力",
            color: "1",
            visible: true,
            points: [
              { id: "p2", order: 2, label: "高潮爆发", value: 9, note: "暴风雨夜对决", linkedRelPath: "正文/第一卷/第02章.md" },
              { id: "p1", order: 1, label: "压抑铺垫", value: 3, note: "雾气渐浓" }
            ]
          }
        ]
      },
      outlineTree: {
        mode: "custom",
        nodes: [
          { id: "o1", parentId: null, title: "未入画布的卷纲", synopsis: "第三卷构想", order: 0 },
          { id: "o2", parentId: null, title: "已存在路径不重复", linkedRelPath: "大纲/第一卷/开篇.md", order: 1 }
        ]
      }
    };

    const v2 = migrateBoardV1ToV2(v1);
    expect(v2.version).toBe(2);
    expect(v2.pages).toHaveLength(2);
    expect(v2.pages[0].name).toBe("主故事线");
    expect(v2.pages[0].nodes.map((n) => n.id)).toEqual(["c1", "c2"]);
    expect(v2.pages[0].nodes[0].color).toBe("5");
    expect(v2.scratchpad.map((s) => s.title)).toEqual(["零散灵感卡", "未入画布的卷纲"]);

    const curvePageV2 = v2.pages[1];
    expect(curvePageV2.nodes.map((n) => n.title)).toEqual(["压抑铺垫", "高潮爆发"]);
    expect(curvePageV2.nodes[1].position.y).toBeLessThan(curvePageV2.nodes[0].position.y);

    // v2 -> v3 preserves all canvas placements, curve pages, and scratchpad cards into BookCard[]
    const { board: v3, migratedCards } = migrateBoardV2ToV3(v2);
    expect(v3.version).toBe(3);
    expect(v3.pages).toHaveLength(2);
    expect(v3.pages[0].placements.map((p) => p.cardId)).toEqual(["c1", "c2"]);
    expect(v3.pages[0].edges).toHaveLength(1);
    expect(v3.pages[1].placements).toHaveLength(2);
    expect(migratedCards.map((c) => c.title)).toEqual([
      "初入雾港",
      "灯塔密会",
      "压抑铺垫",
      "高潮爆发",
      "零散灵感卡",
      "未入画布的卷纲"
    ]);
    expect(migratedCards[0].color).toBe("pink");
    expect(migratedCards[4].origin).toEqual({ kind: "doc-whole", relPath: "设定/旧怀表.md" });

    // validateBoard automatically converts raw v1/v2 input into valid v3
    const validated = validateBoard(v1);
    expect(validated.version).toBe(3);
    expect(validated.pages).toHaveLength(2);
  });

  it("flattens nested v2 groups into v3 frames with summed absolute coordinates", () => {
    const v2: BookVisualBoardV2 = {
      version: 2,
      updatedAt: "2026-12-02T00:00:00.000Z",
      activePageId: "page-main",
      pages: [
        {
          id: "page-main",
          name: "主故事线",
          edgeStyle: "polyline",
          showPacingGuides: false,
          presetEnabled: false,
          nodes: [
            { id: "g1", kind: "group", title: "总纲", position: { x: 100, y: 50 }, expandedSize: { width: 800, height: 500 } },
            { id: "g2", kind: "group", parentId: "g1", title: "第一卷", position: { x: 20, y: 40 }, expandedSize: { width: 600, height: 400 } },
            { id: "c1", kind: "card", parentId: "g2", title: "节一", position: { x: 30, y: 60 } }
          ],
          edges: []
        }
      ],
      scratchpad: []
    };

    const { board: v3 } = migrateBoardV2ToV3(v2);
    expect(v3.pages[0].frames).toEqual([
      {
        id: "g1",
        title: "总纲",
        position: { x: 100, y: 50 },
        size: { width: 800, height: 500 }
      },
      {
        id: "g2",
        title: "第一卷",
        position: { x: 120, y: 90 },
        size: { width: 600, height: 400 }
      }
    ]);
    expect(v3.pages[0].placements[0].position).toEqual({ x: 150, y: 150 });
  });

  it("scans outline directory safely (<=3 levels, order.json, clean preview) and supports v3 patch & link sync", () => {
    const { workspaceRoot, bookRoot } = makeTempBookFixture();

    const file1Raw =
      "---\ntitle: 雾夜开端\n---\n\n# 第一节\n\n<span data-ns-color=\"blue\">主角在码头拾到一枚</span>铜钥匙。\n第二行补充细节。\n";
    const file2Raw = "# 收尾\n\n钟声响起，航船启航。\n";
    const chapterRaw = "---\ntitle: 第一章\n---\n\n正文夜色深沉。\n";

    writeFileSync(join(bookRoot, "大纲", "总纲.md"), "# 总纲\n\n全书三幕主线。\n", "utf8");
    writeFileSync(join(bookRoot, "大纲", "第一卷", "开端.md"), file1Raw, "utf8");
    writeFileSync(join(bookRoot, "大纲", "第一卷", "第一章", "细纲.md"), file2Raw, "utf8");
    writeFileSync(join(bookRoot, "大纲", "第一卷", "第一章", "第三层", "场次.md"), "三层场次。\n", "utf8");
    writeFileSync(
      join(bookRoot, "大纲", "第一卷", "第一章", "第三层", "第四层越界", "忽略.md"),
      "too deep\n",
      "utf8"
    );
    writeFileSync(join(bookRoot, "大纲", "第二卷", "新章.md"), "新卷铺垫。\n", "utf8");
    writeFileSync(join(bookRoot, "正文", "第一卷", "第01章.md"), chapterRaw, "utf8");

    reorderBookDirectory(workspaceRoot, bookRoot, "大纲", ["第一卷", "第二卷", "总纲.md"]);

    const preset = scanOutlinePresetData(workspaceRoot, bookRoot, {
      relPaths: ["正文/第一卷/第01章.md", "../outside/evil.md"]
    });

    expect(preset.tree.map((i) => (i.kind === "dir" ? i.name : i.title))).toEqual([
      "第一卷",
      "第二卷",
      "总纲"
    ]);

    const preview1 = preset.summariesByRelPath["大纲/第一卷/开端.md"];
    expect(preview1).toContain("主角在码头拾到一枚铜钥匙。");
    expect(preview1).not.toContain("data-ns-color");
    expect(readFileSync(join(bookRoot, "大纲", "第一卷", "开端.md"), "utf8")).toBe(file1Raw);
    expect(preset.summariesByRelPath["正文/第一卷/第01章.md"]).toBe("正文夜色深沉。");
    expect(preset.summariesByRelPath["../outside/evil.md"]).toBeUndefined();

    expect(extractBoardCleanPreview("---\na: 1\n---\n# 标题\n正文首行\n正文次行\n")).toBe(
      "正文首行\n正文次行"
    );

    const adapter = new VaultBookAdapter({ bookRoot });
    const cardRes = adapter.upsertCard({
      id: "card-outline-1",
      title: "雾夜开端",
      origin: { kind: "doc-whole", relPath: "大纲/第一卷/开端.md" }
    });
    expect(cardRes.card.id).toBe("card-outline-1");

    const patched = applyBoardPatch(createEmptyBoard(), [
      {
        op: "replacePageContent",
        frames: [
          { id: "f1", title: "第一卷", position: { x: 0, y: 0 }, size: { width: 420, height: 260 } }
        ],
        placements: [
          { id: "p1", cardId: "card-outline-1", position: { x: 40, y: 40 } }
        ],
        edges: []
      }
    ]);
    adapter.writeBoard(patched);

    const syncRes = syncBookBoardLinks(bookRoot, [
      { from: "大纲/第一卷", to: "大纲/卷一_雾夜" }
    ]);
    expect(syncRes.changed).toBe(false);
    expect(adapter.readBoard().pages[0].placements).toHaveLength(1);
  });
});

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { remapBoardLinkedPaths, syncBookBoardLinks } from "../src/main/book/board-link-sync";
import { migrateBoardV1ToV2 } from "../src/main/book/board-migration";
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
import {
  analyzePresetDisableImpact,
  buildGroupSparkline,
  canAssignParent,
  disablePresetKeepCards,
  disablePresetRemoveNodes,
  generateOutlinePresetPageContent,
  packNodesIntoNewGroup,
  projectPageForCollapsedGroups,
  unpackGroupFromNodes
} from "../src/renderer/board/board-preset-engine";
import type { BookVisualBoardV1, StoryCanvasPage } from "../src/shared/types";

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

describe("Milestone 3: BookVisualBoard v2, migration, recursive groups & preset engine", () => {
  it("losslessly migrates v1 storyline, isolated cards, curveChart series, and custom outline nodes to v2", () => {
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

    const migrated = migrateBoardV1ToV2(v1);
    expect(migrated.version).toBe(2);
    expect(migrated.pages).toHaveLength(2);
    expect(migrated.pages[0].name).toBe("主故事线");

    // c1 (with lane) and c2 (connected by edge) remain on main page; c1 inherits lane color
    expect(migrated.pages[0].nodes.map((n) => n.id)).toEqual(["c1", "c2"]);
    expect(migrated.pages[0].nodes[0].color).toBe("5");
    expect(migrated.pages[0].edges).toHaveLength(1);

    // c3 (isolated & unlaned) + unrepresented custom outline node go to scratchpad
    expect(migrated.scratchpad.map((s) => s.title)).toEqual(["零散灵感卡", "未入画布的卷纲"]);
    expect(migrated.scratchpad[0].linkedRelPath).toBe("设定/旧怀表.md");

    // Curve series migrated to extra StoryCanvasPage ordered by `order` with `yMax - value` Y mapping
    const curvePage = migrated.pages[1];
    expect(curvePage.name).toBe("情绪张力");
    expect(curvePage.showPacingGuides).toBe(true);
    expect(curvePage.edgeStyle).toBe("polyline");
    expect(curvePage.nodes.map((n) => n.title)).toEqual(["压抑铺垫", "高潮爆发"]);
    expect(curvePage.nodes[0].position.x).toBeLessThan(curvePage.nodes[1].position.x);
    // Higher value (9) sits higher on canvas (smaller Y) than lower value (3)
    expect(curvePage.nodes[1].position.y).toBeLessThan(curvePage.nodes[0].position.y);
    expect(curvePage.nodes[1].summary).toBe("暴风雨夜对决");
    expect(curvePage.nodes[1].linkedRelPath).toBe("正文/第一卷/第02章.md");
    expect(curvePage.edges).toHaveLength(1);
    expect(curvePage.edges[0]).toMatchObject({
      source: curvePage.nodes[0].id,
      target: curvePage.nodes[1].id
    });

    // validateBoard automatically converts raw v1 input into valid v2
    const validated = validateBoard(v1);
    expect(validated.version).toBe(2);
    expect(validated.pages).toHaveLength(2);
  });

  it("enforces <= 3 group nesting depth, detects parentId cycles, and supports pack/unpack", () => {
    const board = createEmptyBoard("2026-12-02T00:00:00.000Z");
    board.pages[0].nodes = [
      { id: "g1", kind: "group", title: "总纲", position: { x: 0, y: 0 }, expandedSize: { width: 800, height: 500 } },
      { id: "g2", kind: "group", parentId: "g1", title: "第一卷", position: { x: 20, y: 40 }, expandedSize: { width: 600, height: 400 } },
      { id: "g3", kind: "group", parentId: "g2", title: "第一章", position: { x: 20, y: 40 }, expandedSize: { width: 400, height: 240 } },
      { id: "c1", kind: "card", parentId: "g3", title: "节一", position: { x: 20, y: 40 } }
    ];
    expect(() => validateBoard(board)).not.toThrow();

    // 4th nested group must be rejected
    const tooDeep = structuredClone(board);
    tooDeep.pages[0].nodes.push({
      id: "g4",
      kind: "group",
      parentId: "g3",
      title: "超限第四层",
      position: { x: 10, y: 10 }
    });
    expect(() => validateBoard(tooDeep)).toThrow(/exceeds maximum 3/);
    expect(canAssignParent("g4", "g3", tooDeep.pages[0].nodes)).toBe(false);

    // Cyclic parentId must be rejected
    const cyclic = createEmptyBoard();
    cyclic.pages[0].nodes = [
      { id: "a", kind: "group", parentId: "b", title: "A", position: { x: 0, y: 0 } },
      { id: "b", kind: "group", parentId: "a", title: "B", position: { x: 100, y: 0 } }
    ];
    expect(() => validateBoard(cyclic)).toThrow(/cyclic parentId/);

    // Parent pointing to card node must be rejected
    const cardParent = createEmptyBoard();
    cardParent.pages[0].nodes = [
      { id: "c", kind: "card", title: "Card", position: { x: 0, y: 0 } },
      { id: "d", kind: "card", parentId: "c", title: "Child", position: { x: 10, y: 10 } }
    ];
    expect(() => validateBoard(cardParent)).toThrow(/must refer to a group/);

    // Pack and unpack preserves world positions
    const packPage: StoryCanvasPage = {
      id: "p1",
      name: "Test",
      edgeStyle: "polyline",
      showPacingGuides: false,
      presetEnabled: false,
      nodes: [
        { id: "n1", kind: "card", title: "N1", position: { x: 100, y: 80 } },
        { id: "n2", kind: "card", title: "N2", position: { x: 380, y: 120 } }
      ],
      edges: []
    };
    const packed = packNodesIntoNewGroup(packPage, ["n1", "n2"], "grp-new", "新卷");
    expect(packed.ok).toBe(true);
    const newGrp = packed.nodes.find((n) => n.id === "grp-new")!;
    const packedN1 = packed.nodes.find((n) => n.id === "n1")!;
    expect(packedN1.parentId).toBe("grp-new");
    expect(newGrp.position.x + packedN1.position.x).toBe(100);
    expect(newGrp.position.y + packedN1.position.y).toBe(80);

    const unpacked = unpackGroupFromNodes(packed.nodes, "grp-new");
    expect(unpacked.find((n) => n.id === "grp-new")).toBeUndefined();
    expect(unpacked.find((n) => n.id === "n1")?.parentId).toBeUndefined();
    expect(unpacked.find((n) => n.id === "n1")?.position).toEqual({ x: 100, y: 80 });
  });

  it("redirects cross-group edges onto collapsed groups and generates sparkline geometry", () => {
    const page: StoryCanvasPage = {
      id: "main",
      name: "主故事线",
      edgeStyle: "polyline",
      showPacingGuides: true,
      presetEnabled: false,
      nodes: [
        {
          id: "vol1",
          kind: "group",
          title: "第一卷",
          position: { x: 40, y: 40 },
          expandedSize: { width: 560, height: 320 },
          collapsed: true
        },
        { id: "v1-c1", kind: "card", parentId: "vol1", title: "起", position: { x: 20, y: 240 } },
        { id: "v1-c2", kind: "card", parentId: "vol1", title: "承", position: { x: 260, y: 60 } },
        { id: "v1-c3", kind: "card", parentId: "vol1", title: "合", position: { x: 500, y: 150 } },
        {
          id: "vol2",
          kind: "group",
          title: "第二卷",
          position: { x: 700, y: 40 },
          expandedSize: { width: 300, height: 220 },
          collapsed: false
        },
        { id: "v2-c1", kind: "card", parentId: "vol2", title: "新篇", position: { x: 20, y: 60 } }
      ],
      edges: [
        { id: "e-in-1", source: "v1-c1", target: "v1-c2" },
        { id: "e-in-2", source: "v1-c2", target: "v1-c3" },
        { id: "e-cross", source: "v1-c3", target: "v2-c1", label: "跨卷转折" }
      ]
    };

    const sparkline = buildGroupSparkline("vol1", page.nodes, 188, 34);
    expect(sparkline).not.toBeNull();
    expect(sparkline!.points).toHaveLength(3);
    // Ordered left-to-right: v1-c1 (low -> max svg Y), v1-c2 (high -> min svg Y), v1-c3 (mid)
    expect(sparkline!.points[0].x).toBeLessThan(sparkline!.points[1].x);
    expect(sparkline!.points[1].x).toBeLessThan(sparkline!.points[2].x);
    expect(sparkline!.points[1].y).toBeLessThan(sparkline!.points[0].y);
    expect(sparkline!.points[2].y).toBeGreaterThan(sparkline!.points[1].y);
    expect(sparkline!.points[2].y).toBeLessThan(sparkline!.points[0].y);

    const projected = projectPageForCollapsedGroups(page);
    // Inside collapsed vol1, v1-c1..c3 are hidden; vol1, vol2, and v2-c1 remain visible
    expect(projected.visibleNodes.map((n) => n.id)).toEqual(["vol1", "vol2", "v2-c1"]);
    // Internal edges inside vol1 disappear; cross-group edge redirects from vol1 -> v2-c1
    expect(projected.redirectedEdges).toHaveLength(1);
    expect(projected.redirectedEdges[0]).toMatchObject({
      id: "e-cross",
      source: "vol1",
      target: "v2-c1",
      redirected: true
    });
  });

  it("scans outline directory safely (<=3 levels, order.json, clean preview) and applies/reverts presets with dirty check", () => {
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

    // Respects order.json: 第一卷, 第二卷, 总纲.md
    expect(preset.tree.map((i) => (i.kind === "dir" ? i.name : i.title))).toEqual([
      "第一卷",
      "第二卷",
      "总纲"
    ]);

    // Depth 3 folder 第三层 includes 场次.md, ignores level-4 第四层越界
    const vol1 = preset.tree[0];
    expect(vol1.kind).toBe("dir");
    if (vol1.kind === "dir") {
      const ch1 = vol1.children.find((c) => c.kind === "dir");
      expect(ch1?.kind).toBe("dir");
      if (ch1 && ch1.kind === "dir") {
        const layer3 = ch1.children.find((c) => c.kind === "dir");
        expect(layer3?.kind).toBe("dir");
        if (layer3 && layer3.kind === "dir") {
          expect(layer3.children.map((c) => c.kind)).toEqual(["file"]);
        }
      }
    }

    // Strips YAML, #, and inline color tags without altering original .md files
    const preview1 = preset.summariesByRelPath["大纲/第一卷/开端.md"];
    expect(preview1).toContain("主角在码头拾到一枚铜钥匙。");
    expect(preview1).not.toContain("data-ns-color");
    expect(preview1).not.toContain("<span");
    expect(preview1).not.toContain("---");
    expect(preview1).not.toContain("# 第一节");
    expect(readFileSync(join(bookRoot, "大纲", "第一卷", "开端.md"), "utf8")).toBe(file1Raw);
    expect(preset.summariesByRelPath["正文/第一卷/第01章.md"]).toBe("正文夜色深沉。");
    expect(preset.summariesByRelPath["../outside/evil.md"]).toBeUndefined();

    expect(extractBoardCleanPreview("---\na: 1\n---\n# 标题\n正文首行\n正文次行\n")).toBe(
      "正文首行\n正文次行"
    );

    // Apply preset onto page containing 1 manual card
    const page: StoryCanvasPage = {
      id: "page-main",
      name: "主故事线",
      edgeStyle: "polyline",
      showPacingGuides: false,
      presetEnabled: false,
      nodes: [{ id: "manual-1", kind: "card", title: "作者手写卡", position: { x: 40, y: 40 } }],
      edges: []
    };
    const generated = generateOutlinePresetPageContent(preset, page);
    const activePage: StoryCanvasPage = {
      ...page,
      presetEnabled: true,
      nodes: generated.nodes,
      edges: generated.edges
    };

    expect(activePage.nodes.some((n) => n.id === "manual-1")).toBe(true);
    expect(activePage.nodes.some((n) => n.autoGeneratedByPreset && n.kind === "group")).toBe(true);
    expect(activePage.edges.length).toBeGreaterThanOrEqual(2);

    // Unmodified preset disables cleanly removing preset nodes while keeping manual card
    expect(analyzePresetDisableImpact(activePage).hasUserModifiedPreset).toBe(false);
    const cleanDisable = disablePresetRemoveNodes(activePage);
    expect(cleanDisable.nodes.map((n) => n.id)).toEqual(["manual-1"]);

    // Modified preset triggers prompt decision & supports keep-cards vs remove-preset
    const modifiedPage: StoryCanvasPage = {
      ...activePage,
      nodes: activePage.nodes.map((n) =>
        n.autoGeneratedByPreset && n.kind === "card" ? { ...n, userModified: true } : n
      )
    };
    expect(analyzePresetDisableImpact(modifiedPage).hasUserModifiedPreset).toBe(true);
    const kept = disablePresetKeepCards(modifiedPage);
    expect(kept.nodes.length).toBe(modifiedPage.nodes.length);
    expect(kept.nodes.every((n) => !n.autoGeneratedByPreset)).toBe(true);

    // Also test path sync & applyBoardPatch v2 ops on VaultBookAdapter
    const adapter = new VaultBookAdapter({ bookRoot });
    const patched = applyBoardPatch(createEmptyBoard(), [
      {
        op: "replacePageContent",
        nodes: activePage.nodes,
        edges: activePage.edges,
        presetEnabled: true
      },
      {
        op: "upsertScratchCard",
        card: { id: "sc-1", title: "待排", linkedRelPath: "大纲/第一卷/开端.md" }
      }
    ]);
    adapter.writeBoard(patched);

    const syncRes = syncBookBoardLinks(bookRoot, [
      { from: "大纲/第一卷", to: "大纲/卷一_雾夜" }
    ]);
    expect(syncRes.changed).toBe(true);
    const reloaded = adapter.readBoard();
    expect(reloaded.scratchpad[0].linkedRelPath).toBe("大纲/卷一_雾夜/开端.md");
    expect(
      reloaded.pages[0].nodes.some((n) => n.linkedRelPath === "大纲/卷一_雾夜/开端.md")
    ).toBe(true);

    const noopSync = remapBoardLinkedPaths(reloaded, [{ from: "不存在.md", to: "改名.md" }]);
    expect(noopSync.changed).toBe(false);
  });
});

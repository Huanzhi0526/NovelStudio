import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CANVAS_IMPORT_PAGE_PREFIX,
  DEFAULT_MAIN_PAGE_ID,
  importLegacyCanvasFilesIntoBoard
} from "../src/main/book/board-migration";
import {
  createStarterWhiteboardData,
  seedStarterWhiteboardIfEmpty,
  STARTER_MAIN_PAGE_NAME
} from "../src/main/book/board-starter-template";
import {
  createEmptyBoard,
  validateBoardV3
} from "../src/main/book/book-config-schema";
import {
  createEmptyCardCollection,
  validateCardCollection
} from "../src/main/book/card-store";
import { VaultBookAdapter } from "../src/main/book/vault-book-adapter";
import {
  buildStoryFlowGraph,
  STICKY_CARD_HEIGHT,
  STICKY_CARD_WIDTH
} from "../src/renderer/board/board-flow-builder";
import type {
  BookCard,
  BookContextInfo,
  StoryCanvasCardPlacement,
  StoryCanvasFrame
} from "../src/shared/types";

function isPlacementCenterInside(
  placement: StoryCanvasCardPlacement,
  frame: StoryCanvasFrame
): boolean {
  const width = placement.size?.width ?? STICKY_CARD_WIDTH;
  const height = placement.size?.height ?? STICKY_CARD_HEIGHT;
  const cx = placement.position.x + width / 2;
  const cy = placement.position.y + height / 2;
  return (
    cx >= frame.position.x &&
    cx <= frame.position.x + frame.size.width &&
    cy >= frame.position.y &&
    cy <= frame.position.y + frame.size.height
  );
}

function makeTempDir(prefix: string): string {
  const dir = join(tmpdir(), `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

describe("v0.6.0 Milestone 4: unified whiteboard template, .canvas migration, and graph builder", () => {
  let rootDir: string;
  let bookDir: string;
  let outsideDir: string;

  beforeEach(() => {
    rootDir = makeTempDir("ns-v06-board-test");
    bookDir = join(rootDir, "书库", "新书测试");
    outsideDir = join(rootDir, "outside");
    mkdirSync(join(bookDir, "正文", "第一卷"), { recursive: true });
    mkdirSync(join(bookDir, "大纲"), { recursive: true });
    mkdirSync(join(bookDir, "人物"), { recursive: true });
    mkdirSync(join(bookDir, "设定"), { recursive: true });
    mkdirSync(outsideDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true });
  });

  describe("starter whiteboard template & idempotent seeding", () => {
    it("creates valid '主线白板' template with 1 frame, 3 linked cards, and usage tips", () => {
      const nowIso = "2026-12-03T08:00:00.000Z";
      const { board, cards } = createStarterWhiteboardData(nowIso);

      expect(() => validateBoardV3(board)).not.toThrow();
      expect(() =>
        validateCardCollection({ version: 1, updatedAt: nowIso, cards })
      ).not.toThrow();

      expect(board.activePageId).toBe(DEFAULT_MAIN_PAGE_ID);
      expect(board.pages).toHaveLength(1);
      const mainPage = board.pages[0];
      expect(mainPage.id).toBe(DEFAULT_MAIN_PAGE_ID);
      expect(mainPage.name).toBe(STARTER_MAIN_PAGE_NAME);
      expect(mainPage.name).toBe("主线白板");

      expect(mainPage.frames).toHaveLength(1);
      expect(mainPage.frames[0].title).toBe("第一卷 · 开篇立局");
      expect(mainPage.frames[0].size).toEqual({ width: 880, height: 360 });

      expect(cards).toHaveLength(3);
      expect(cards.map((c) => c.title)).toEqual([
        "1. 开篇切入：主角处境与悬念",
        "2. 冲突升级：初次破局与设定亮相",
        "3. 阶段高潮：伏笔回收与下卷钩子"
      ]);
      const combinedTips = cards.map((c) => c.content).join("\n");
      expect(combinedTips).toContain("滚轮");
      expect(combinedTips).toContain("中键");
      expect(combinedTips).toContain("右键");
      expect(combinedTips).toContain("导出");

      expect(mainPage.placements).toHaveLength(3);
      expect(mainPage.edges).toHaveLength(2);
      expect(mainPage.edges.map((e) => [e.source, e.target])).toEqual([
        [mainPage.placements[0].id, mainPage.placements[1].id],
        [mainPage.placements[1].id, mainPage.placements[2].id]
      ]);

      // All 3 starter placements are enclosed within the act frame for synchronized drag
      const enclosed = mainPage.placements.filter((pl) =>
        isPlacementCenterInside(pl, mainPage.frames[0])
      );
      expect(enclosed).toHaveLength(3);
    });

    it("seeds starter whiteboard only when both board.json and cards.json are absent", () => {
      seedStarterWhiteboardIfEmpty(bookDir);

      const adapter = new VaultBookAdapter({ bookRoot: bookDir });
      const seededBoard = adapter.readBoard();
      const seededCards = adapter.readCards();
      expect(seededBoard.pages[0].name).toBe("主线白板");
      expect(seededBoard.pages[0].placements).toHaveLength(3);
      expect(seededCards.cards).toHaveLength(3);

      // Modify board & verify a subsequent seed call never overwrites existing data
      const customBoard = createEmptyBoard("2026-12-03T09:00:00.000Z");
      customBoard.pages[0].name = "自定义白板";
      adapter.writeBoard(customBoard);
      seedStarterWhiteboardIfEmpty(bookDir);
      expect(adapter.readBoard().pages[0].name).toBe("自定义白板");

      // Also verify when only cards.json exists (board.json missing), seed refuses to overwrite
      rmSync(join(bookDir, ".novel-studio", "board.json"), { force: true });
      seedStarterWhiteboardIfEmpty(bookDir);
      expect(existsSync(join(bookDir, ".novel-studio", "board.json"))).toBe(false);
    });
  });

  describe("legacy 白板/*.canvas lossless migration & security", () => {
    it("imports text/file/link/group/edge nodes into board pages via readBoard() idempotently", () => {
      mkdirSync(join(bookDir, "白板"), { recursive: true });
      writeFileSync(join(bookDir, "设定", "青云宗.md"), "# 青云宗\n\n百年剑宗。", "utf8");

      const legacyCanvas = {
        nodes: [
          {
            id: "grp-world",
            type: "group",
            x: 40,
            y: 40,
            width: 720,
            height: 400,
            color: "1",
            label: "东海势力圈"
          },
          {
            id: "txt-1",
            type: "text",
            x: 80,
            y: 110,
            width: 240,
            height: 160,
            color: "4",
            text: "# 开篇引子\n\n东海起风波，主角得残剑。"
          },
          {
            id: "file-md",
            type: "file",
            x: 380,
            y: 110,
            width: 220,
            height: 150,
            color: "2",
            file: "设定/青云宗.md"
          },
          {
            id: "file-img",
            type: "file",
            x: 380,
            y: 290,
            width: 200,
            height: 130,
            file: "设定/地图.png"
          },
          {
            id: "lnk-1",
            type: "link",
            x: 80,
            y: 290,
            width: 220,
            height: 120,
            color: "5",
            url: "https://jsoncanvas.org/spec/1.0/"
          }
        ],
        edges: [
          {
            id: "edge-1",
            fromNode: "txt-1",
            toNode: "file-md",
            label: "牵涉"
          },
          {
            id: "edge-2",
            fromNode: "file-md",
            toNode: "lnk-1",
            fromEnd: "none",
            toEnd: "none"
          }
        ]
      };

      const canvasPath = join(bookDir, "白板", "势力关系.canvas");
      const rawCanvas = `${JSON.stringify(legacyCanvas, null, 2)}\n`;
      writeFileSync(canvasPath, rawCanvas, "utf8");
      // Empty placeholder .canvas should be skipped cleanly
      writeFileSync(
        join(bookDir, "白板", "空白草图.canvas"),
        '{\n  "nodes": [],\n  "edges": []\n}\n',
        "utf8"
      );

      // Symlink escaping bookRoot must be skipped
      const outsideCanvas = join(outsideDir, "escape.canvas");
      writeFileSync(
        outsideCanvas,
        JSON.stringify({
          nodes: [{ id: "evil", type: "text", x: 0, y: 0, width: 200, height: 120, text: "越界内容" }],
          edges: []
        }),
        "utf8"
      );
      symlinkSync(outsideCanvas, join(bookDir, "白板", "越界符号链接.canvas"));

      const adapter = new VaultBookAdapter({ bookRoot: bookDir });
      const firstBoard = adapter.readBoard();
      const expectedPageId = `${CANVAS_IMPORT_PAGE_PREFIX}势力关系.canvas`;

      expect(firstBoard.pages.some((p) => p.id === expectedPageId)).toBe(true);
      expect(firstBoard.pages.some((p) => p.id.includes("空白草图"))).toBe(false);
      expect(firstBoard.pages.some((p) => p.id.includes("越界符号链接"))).toBe(false);

      const importedPage = firstBoard.pages.find((p) => p.id === expectedPageId)!;
      expect(importedPage.name).toBe("势力关系");
      expect(importedPage.frames).toEqual([
        {
          id: "grp-world",
          title: "东海势力圈",
          color: "blue",
          position: { x: 40, y: 40 },
          size: { width: 720, height: 400 }
        }
      ]);
      expect(importedPage.placements).toHaveLength(4);
      expect(importedPage.edges).toEqual([
        { id: "edge-1", source: "txt-1", target: "file-md", label: "牵涉" },
        { id: "edge-2", source: "file-md", target: "lnk-1", dashed: true }
      ]);

      const importedCards = adapter.readCards().cards;
      expect(importedCards).toHaveLength(4);
      expect(importedCards.some((c) => c.title === "开篇引子" && c.content.includes("残剑"))).toBe(
        true
      );
      expect(
        importedCards.some(
          (c) =>
            c.title === "青云宗" &&
            c.origin.kind === "doc-whole" &&
            c.origin.relPath === "设定/青云宗.md"
        )
      ).toBe(true);
      // Non-.md file node safely stored as manual card with file path reference
      expect(
        importedCards.some(
          (c) =>
            c.title === "地图.png" &&
            c.origin.kind === "manual" &&
            c.content.includes("设定/地图.png")
        )
      ).toBe(true);
      expect(
        importedCards.some(
          (c) => c.title === "jsoncanvas.org" && c.content === "https://jsoncanvas.org/spec/1.0/"
        )
      ).toBe(true);

      // Original .canvas file remains intact on disk
      expect(existsSync(canvasPath)).toBe(true);
      expect(readFileSync(canvasPath, "utf8")).toBe(rawCanvas);

      // Second readBoard() & direct import call are strictly idempotent (zero duplicates)
      const secondBoard = adapter.readBoard();
      expect(secondBoard.pages).toHaveLength(firstBoard.pages.length);
      expect(adapter.readCards().cards).toHaveLength(4);

      const repeatDirect = importLegacyCanvasFilesIntoBoard(
        bookDir,
        secondBoard,
        adapter.readCards()
      );
      expect(repeatDirect.changed).toBe(false);
    });

    it("skips a symlinked 白板/ directory completely", () => {
      const externalCanvasDir = join(outsideDir, "ext-whiteboard");
      mkdirSync(externalCanvasDir, { recursive: true });
      writeFileSync(
        join(externalCanvasDir, "leak.canvas"),
        JSON.stringify({
          nodes: [{ id: "n1", type: "text", x: 0, y: 0, width: 200, height: 120, text: "leak" }],
          edges: []
        }),
        "utf8"
      );
      symlinkSync(externalCanvasDir, join(bookDir, "白板"));

      const res = importLegacyCanvasFilesIntoBoard(
        bookDir,
        createEmptyBoard(),
        createEmptyCardCollection()
      );
      expect(res.changed).toBe(false);
      expect(res.importedPageIds).toEqual([]);
      expect(res.newCards).toEqual([]);
    });
  });

  describe("buildStoryFlowGraph layering and card sizing", () => {
    it("places storyFrame nodes before stickyCard nodes with non-negative zIndex and propagates card sizes", () => {
      const now = "2026-12-03T00:00:00.000Z";
      const { board, cards } = createStarterWhiteboardData(now);
      const page = {
        ...board.pages[0],
        placements: [
          {
            ...board.pages[0].placements[0],
            size: { width: 310, height: 250 }
          },
          {
            id: "pl-default-size",
            cardId: cards[1].id,
            position: { x: 420, y: 150 }
          }
        ],
        edges: [{ id: "e1", source: board.pages[0].placements[0].id, target: "pl-default-size" }]
      };

      const cardsById: Record<string, BookCard> = Object.fromEntries(cards.map((c) => [c.id, c]));
      const activeBook: BookContextInfo = {
        id: "book-1",
        title: "新书测试",
        bookRoot: bookDir,
        workspaceMode: "single-book"
      };
      const onResizeCardLive = vi.fn();
      const onResizeCardEnd = vi.fn();

      const { nodes, edges } = buildStoryFlowGraph(
        page,
        {
          activeBook,
          mode: "single-book",
          activeRelPath: null,
          cardsById,
          summariesByRelPath: {},
          mdChoices: []
        },
        {
          onOpenFile: vi.fn(),
          onFocusBoardTarget: vi.fn(),
          onEditPlacement: vi.fn(),
          onPinCard: vi.fn(),
          onRemovePlacement: vi.fn(),
          onUpdateFrame: vi.fn(),
          onDeleteFrame: vi.fn(),
          onResizeFrameLive: vi.fn(),
          onResizeFrameEnd: vi.fn(),
          onResizeCardLive,
          onResizeCardEnd
        }
      );

      expect(nodes).toHaveLength(3);
      expect(nodes[0].type).toBe("storyFrame");
      expect(nodes[0].zIndex).toBe(0);
      expect(nodes[0].zIndex).toBeGreaterThanOrEqual(0);
      expect(nodes[0].style?.zIndex).toBe(0);
      expect(nodes[0].dragHandle).toBe(".ns-story-frame-drag-zone");

      expect(nodes[1].type).toBe("stickyCard");
      expect(nodes[1].zIndex).toBe(2);
      expect(nodes[1].style).toMatchObject({ width: 310, height: 250, zIndex: 2 });

      expect(nodes[2].type).toBe("stickyCard");
      expect(nodes[2].style).toMatchObject({
        width: STICKY_CARD_WIDTH,
        height: STICKY_CARD_HEIGHT,
        zIndex: 2
      });
      if (nodes[1].type === "stickyCard") {
        expect(nodes[1].data.onResizeCardLive).toBe(onResizeCardLive);
        expect(nodes[1].data.onResizeCardEnd).toBe(onResizeCardEnd);
      }
      expect(edges).toHaveLength(1);
    });
  });
});

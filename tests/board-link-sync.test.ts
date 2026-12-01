import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { remapBoardLinkedPaths, syncBookBoardLinks } from "../src/main/book/board-link-sync";
import { createEmptyBoard } from "../src/main/book/book-config-schema";
import { VaultBookAdapter } from "../src/main/book/vault-book-adapter";

const tempDirs: string[] = [];

function makeTempBook(): string {
  const dir = mkdtempSync(join(tmpdir(), "ns-board-sync-"));
  tempDirs.push(dir);
  mkdirSync(join(dir, "正文", "第一卷"), { recursive: true });
  mkdirSync(join(dir, "设定"), { recursive: true });
  mkdirSync(join(dir, ".novel-studio"), { recursive: true });
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("syncBookBoardLinks & remapBoardLinkedPaths", () => {
  it("syncs single chapter rename, folder prefix rename, and swap renames across cards, curve points, and custom outline nodes", () => {
    const bookRoot = makeTempBook();
    const initial = createEmptyBoard("2026-12-01T00:00:00.000Z");
    initial.storylineBoard.cards = [
      {
        id: "card-1",
        title: "捡到铜钥匙",
        linkedRelPath: "正文/新章节.md",
        position: { x: 10, y: 20 }
      },
      {
        id: "card-2",
        title: "卷一尾声",
        linkedRelPath: "正文/第一卷/尾声.md",
        position: { x: 200, y: 20 }
      }
    ];
    initial.curveChart.series = [
      {
        id: "series-1",
        name: "主线",
        color: "#8b5c2e",
        visible: true,
        points: [
          { id: "pt-1", order: 0, label: "开篇", value: 4, linkedRelPath: "正文/新章节.md" },
          { id: "pt-2", order: 1, label: "设定锚点", value: 6, linkedRelPath: "设定/核心设定.md" }
        ]
      }
    ];
    initial.outlineTree = {
      mode: "custom",
      nodes: [
        {
          id: "out-1",
          parentId: null,
          title: "序幕",
          linkedRelPath: "正文/新章节.md",
          order: 0
        },
        {
          id: "out-2",
          parentId: null,
          title: "尾声",
          linkedRelPath: "正文/第一卷/尾声.md",
          order: 1
        }
      ]
    };

    const boardFile = join(bookRoot, ".novel-studio", "board.json");
    writeFileSync(boardFile, `${JSON.stringify(initial, null, 2)}\n`, "utf8");

    // 1. Single chapter rename + folder prefix rename
    const res1 = syncBookBoardLinks(bookRoot, [
      { from: "正文/新章节.md", to: "正文/01 雾中来信.md" },
      { from: "正文/第一卷", to: "正文/卷一_雾港" }
    ]);
    expect(res1.changed).toBe(true);

    const adapter = new VaultBookAdapter({ bookRoot });
    const after1 = adapter.readBoard();
    expect(after1.storylineBoard.cards[0].linkedRelPath).toBe("正文/01 雾中来信.md");
    expect(after1.storylineBoard.cards[1].linkedRelPath).toBe("正文/卷一_雾港/尾声.md");
    expect(after1.curveChart.series[0].points[0].linkedRelPath).toBe("正文/01 雾中来信.md");
    expect(after1.curveChart.series[0].points[1].linkedRelPath).toBe("设定/核心设定.md");
    expect(after1.outlineTree.nodes[0].linkedRelPath).toBe("正文/01 雾中来信.md");
    expect(after1.outlineTree.nodes[1].linkedRelPath).toBe("正文/卷一_雾港/尾声.md");

    // 2. Two-phase swap rename (A <-> B) without collision/overwrite
    const res2 = syncBookBoardLinks(bookRoot, [
      { from: "正文/01 雾中来信.md", to: "正文/卷一_雾港/尾声.md" },
      { from: "正文/卷一_雾港/尾声.md", to: "正文/01 雾中来信.md" }
    ]);
    expect(res2.changed).toBe(true);
    const after2 = JSON.parse(readFileSync(boardFile, "utf8"));
    expect(after2.storylineBoard.cards[0].linkedRelPath).toBe("正文/卷一_雾港/尾声.md");
    expect(after2.storylineBoard.cards[1].linkedRelPath).toBe("正文/01 雾中来信.md");
    expect(after2.outlineTree.nodes[0].linkedRelPath).toBe("正文/卷一_雾港/尾声.md");
    expect(after2.outlineTree.nodes[1].linkedRelPath).toBe("正文/01 雾中来信.md");
  });

  it("returns unchanged when pairs do not match any linkedRelPath", () => {
    const board = createEmptyBoard("2026-12-01T00:00:00.000Z");
    board.storylineBoard.cards.push({
      id: "c1",
      title: "无关卡片",
      linkedRelPath: "正文/第一章.md",
      position: { x: 0, y: 0 }
    });
    const res = remapBoardLinkedPaths(board, [{ from: "正文/其他.md", to: "正文/改名.md" }]);
    expect(res.changed).toBe(false);
  });
});

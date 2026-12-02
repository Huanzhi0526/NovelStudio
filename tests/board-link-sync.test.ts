import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { remapBoardLinkedPaths, syncBookBoardLinks } from "../src/main/book/board-link-sync";
import { createEmptyBoard } from "../src/main/book/book-config-schema";
import { syncBookCardLinks } from "../src/main/book/card-store";
import { VaultBookAdapter } from "../src/main/book/vault-book-adapter";
import type { BookVisualBoardV2 } from "../src/shared/types";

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

describe("syncBookBoardLinks, syncBookCardLinks & remapBoardLinkedPaths", () => {
  it("migrates legacy v2 board to v3+cards.json and syncs single chapter, folder prefix, and swap renames", () => {
    const bookRoot = makeTempBook();
    const initialV2: BookVisualBoardV2 = {
      version: 2,
      updatedAt: "2026-12-01T00:00:00.000Z",
      activePageId: "page-main",
      pages: [
        {
          id: "page-main",
          name: "主故事线",
          edgeStyle: "polyline",
          showPacingGuides: false,
          presetEnabled: false,
          nodes: [
            {
              id: "group-1",
              kind: "group",
              title: "第一卷",
              position: { x: 0, y: 0 },
              expandedSize: { width: 420, height: 260 }
            },
            {
              id: "card-1",
              kind: "card",
              parentId: "group-1",
              title: "捡到铜钥匙",
              linkedRelPath: "正文/新章节.md",
              position: { x: 20, y: 40 }
            },
            {
              id: "card-2",
              kind: "card",
              parentId: "group-1",
              title: "卷一尾声",
              linkedRelPath: "正文/第一卷/尾声.md",
              position: { x: 220, y: 40 }
            }
          ],
          edges: []
        },
        {
          id: "page-sub",
          name: "支线",
          edgeStyle: "smooth",
          showPacingGuides: true,
          presetEnabled: false,
          nodes: [
            {
              id: "sub-1",
              kind: "card",
              title: "设定锚点",
              linkedRelPath: "设定/核心设定.md",
              position: { x: 40, y: 80 }
            }
          ],
          edges: []
        }
      ],
      scratchpad: [
        {
          id: "sc-1",
          title: "暂存序幕",
          linkedRelPath: "正文/新章节.md"
        },
        {
          id: "sc-2",
          title: "暂存尾声",
          linkedRelPath: "正文/第一卷/尾声.md"
        }
      ]
    };

    const boardFile = join(bookRoot, ".novel-studio", "board.json");
    writeFileSync(boardFile, `${JSON.stringify(initialV2, null, 2)}\n`, "utf8");

    // 1. Single chapter rename + folder prefix rename (migrates v2 -> v3 + cards.json and syncs card links)
    const res1 = syncBookBoardLinks(bookRoot, [
      { from: "正文/新章节.md", to: "正文/01 雾中来信.md" },
      { from: "正文/第一卷", to: "正文/卷一_雾港" }
    ]);
    expect(res1.changed).toBe(true);

    const adapter = new VaultBookAdapter({ bookRoot });
    const after1 = adapter.readBoard();
    expect(after1.version).toBe(3);
    expect(after1.pages[0].frames).toHaveLength(1);
    expect(after1.pages[0].placements).toHaveLength(2);

    const cards1 = adapter.readCards().cards;
    expect(cards1.find((c) => c.id === "card-1")?.origin).toEqual({
      kind: "doc-whole",
      relPath: "正文/01 雾中来信.md"
    });
    expect(cards1.find((c) => c.id === "card-2")?.origin).toEqual({
      kind: "doc-whole",
      relPath: "正文/卷一_雾港/尾声.md"
    });
    expect(cards1.find((c) => c.id === "sub-1")?.origin).toEqual({
      kind: "doc-whole",
      relPath: "设定/核心设定.md"
    });
    expect(cards1.find((c) => c.id === "sc-1")?.origin).toEqual({
      kind: "doc-whole",
      relPath: "正文/01 雾中来信.md"
    });
    expect(cards1.find((c) => c.id === "sc-2")?.origin).toEqual({
      kind: "doc-whole",
      relPath: "正文/卷一_雾港/尾声.md"
    });

    // 2. Two-phase swap rename (A <-> B) without collision/overwrite via syncBookCardLinks
    const res2 = syncBookCardLinks(bookRoot, [
      { from: "正文/01 雾中来信.md", to: "正文/卷一_雾港/尾声.md" },
      { from: "正文/卷一_雾港/尾声.md", to: "正文/01 雾中来信.md" }
    ]);
    expect(res2.changed).toBe(true);
    const cardsFile = join(bookRoot, ".novel-studio", "cards.json");
    const after2 = JSON.parse(readFileSync(cardsFile, "utf8")) as {
      cards: Array<{ id: string; origin: { relPath?: string } }>;
    };
    expect(after2.cards.find((c) => c.id === "card-1")?.origin.relPath).toBe(
      "正文/卷一_雾港/尾声.md"
    );
    expect(after2.cards.find((c) => c.id === "card-2")?.origin.relPath).toBe(
      "正文/01 雾中来信.md"
    );
    expect(after2.cards.find((c) => c.id === "sc-1")?.origin.relPath).toBe(
      "正文/卷一_雾港/尾声.md"
    );
    expect(after2.cards.find((c) => c.id === "sc-2")?.origin.relPath).toBe(
      "正文/01 雾中来信.md"
    );
  });

  it("returns unchanged on v3 boards in remapBoardLinkedPaths", () => {
    const board = createEmptyBoard("2026-12-01T00:00:00.000Z");
    board.pages[0].placements.push({
      id: "p1",
      cardId: "c1",
      position: { x: 0, y: 0 }
    });
    const res = remapBoardLinkedPaths(board, [{ from: "正文/其他.md", to: "正文/改名.md" }]);
    expect(res.changed).toBe(false);
  });
});

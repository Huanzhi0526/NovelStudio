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
  it("syncs single chapter rename, folder prefix rename, and swap renames across v2 pages[].nodes and scratchpad", () => {
    const bookRoot = makeTempBook();
    const initial = createEmptyBoard("2026-12-01T00:00:00.000Z");
    initial.pages[0].nodes = [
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
    ];
    initial.pages.push({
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
    });
    initial.scratchpad = [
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
    ];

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
    expect(after1.pages[0].nodes[1].linkedRelPath).toBe("正文/01 雾中来信.md");
    expect(after1.pages[0].nodes[2].linkedRelPath).toBe("正文/卷一_雾港/尾声.md");
    expect(after1.pages[1].nodes[0].linkedRelPath).toBe("设定/核心设定.md");
    expect(after1.scratchpad[0].linkedRelPath).toBe("正文/01 雾中来信.md");
    expect(after1.scratchpad[1].linkedRelPath).toBe("正文/卷一_雾港/尾声.md");

    // 2. Two-phase swap rename (A <-> B) without collision/overwrite
    const res2 = syncBookBoardLinks(bookRoot, [
      { from: "正文/01 雾中来信.md", to: "正文/卷一_雾港/尾声.md" },
      { from: "正文/卷一_雾港/尾声.md", to: "正文/01 雾中来信.md" }
    ]);
    expect(res2.changed).toBe(true);
    const after2 = JSON.parse(readFileSync(boardFile, "utf8"));
    expect(after2.pages[0].nodes[1].linkedRelPath).toBe("正文/卷一_雾港/尾声.md");
    expect(after2.pages[0].nodes[2].linkedRelPath).toBe("正文/01 雾中来信.md");
    expect(after2.scratchpad[0].linkedRelPath).toBe("正文/卷一_雾港/尾声.md");
    expect(after2.scratchpad[1].linkedRelPath).toBe("正文/01 雾中来信.md");
  });

  it("returns unchanged when pairs do not match any linkedRelPath", () => {
    const board = createEmptyBoard("2026-12-01T00:00:00.000Z");
    board.pages[0].nodes.push({
      id: "c1",
      kind: "card",
      title: "无关卡片",
      linkedRelPath: "正文/第一章.md",
      position: { x: 0, y: 0 }
    });
    const res = remapBoardLinkedPaths(board, [{ from: "正文/其他.md", to: "正文/改名.md" }]);
    expect(res.changed).toBe(false);
  });
});

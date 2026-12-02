import { afterEach, describe, expect, it } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpHttpServer } from "../src/main/agent/mcp-server";
import { AssistantSessionStore } from "../src/main/agent/session-store";
import { migrateBoardV2ToV3 } from "../src/main/book/board-migration";
import { applyBoardPatch, createEmptyBoard } from "../src/main/book/book-config-schema";
import {
  deleteBookCard,
  exportBookCardToMarkdown,
  listBookCards,
  syncBookCardLinks,
  upsertBookCard,
  validateCardCollection
} from "../src/main/book/card-store";
import { VaultBookAdapter } from "../src/main/book/vault-book-adapter";
import type { BookVisualBoardV2 } from "../src/shared/types";

const tempDirs: string[] = [];

function makeTempDir(prefix = "ns-v05-cards-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeBookFixture(): { root: string; bookDir: string; sessionDir: string } {
  const root = makeTempDir();
  const bookDir = join(root, "星海微尘");
  const sessionDir = join(root, "session");
  mkdirSync(join(bookDir, "正文", "第一卷"), { recursive: true });
  mkdirSync(join(bookDir, "大纲"), { recursive: true });
  mkdirSync(join(bookDir, "设定"), { recursive: true });
  mkdirSync(join(bookDir, "人物"), { recursive: true });
  mkdirSync(join(bookDir, ".novel-studio"), { recursive: true });
  writeFileSync(join(bookDir, "正文", "第一卷", "第01章.md"), "# 第一章\n\n夜雨落青瓦。\n", "utf8");
  writeFileSync(join(bookDir, "大纲", "总纲.md"), "# 总纲\n\n三卷结构。\n", "utf8");
  return { root, bookDir, sessionDir };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("v0.5.0 Independent Cards, Export Guards, Board v3 Migration & Card MCP Tools", () => {
  it("supports Cards CRUD, link sync on rename/swap, and strict exportToMd guards against 正文/ & traversal", () => {
    const { root, bookDir } = makeBookFixture();

    const c1 = upsertBookCard(bookDir, {
      id: "card-1",
      title: "雨夜伏笔",
      content: "少年在屋檐下拾到半枚铜钱。",
      color: "blue",
      tags: ["伏笔", "开篇"],
      pinnedTop: true,
      origin: {
        kind: "doc-excerpt",
        relPath: "正文/第一卷/第01章.md",
        anchorSnippet: "夜雨落青瓦",
        createdAtLine: 3
      }
    });
    expect(c1.card.id).toBe("card-1");
    expect(c1.card.color).toBe("blue");
    expect(c1.card.pinnedTop).toBe(true);

    upsertBookCard(bookDir, {
      id: "card-2",
      title: "总纲备忘",
      content: "核心主旨不变。",
      color: "green",
      origin: { kind: "doc-whole", relPath: "大纲/总纲.md" }
    });
    expect(listBookCards(bookDir).cards).toHaveLength(2);

    // Update existing card preserves createdAt and id
    const updated = upsertBookCard(bookDir, {
      id: "card-1",
      title: "雨夜伏笔",
      content: "少年在破庙檐下拾到半枚铜钱（已修改）。",
      color: "purple"
    });
    expect(updated.card.createdAt).toBe(c1.card.createdAt);
    expect(updated.card.color).toBe("purple");
    expect(updated.card.origin).toEqual(c1.card.origin);

    // Sync card links on rename & swap
    const syncRes = syncBookCardLinks(bookDir, [
      { from: "正文/第一卷/第01章.md", to: "大纲/总纲.md" },
      { from: "大纲/总纲.md", to: "正文/第一卷/第01章.md" }
    ]);
    expect(syncRes.changed).toBe(true);
    const afterSync = listBookCards(bookDir).cards;
    expect(afterSync.find((c) => c.id === "card-1")?.origin).toMatchObject({
      kind: "doc-excerpt",
      relPath: "大纲/总纲.md"
    });
    expect(afterSync.find((c) => c.id === "card-2")?.origin).toMatchObject({
      kind: "doc-whole",
      relPath: "正文/第一卷/第01章.md"
    });

    // Export card to default allowed material dir (大纲) with deduplication
    const adapter = new VaultBookAdapter({ bookRoot: bookDir });
    const exp1 = exportBookCardToMarkdown(adapter, "card-1");
    expect(exp1.relPath).toBe("大纲/雨夜伏笔.md");
    expect(readFileSync(join(bookDir, exp1.relPath), "utf8")).toContain("少年在破庙檐下拾到半枚铜钱");

    const exp2 = exportBookCardToMarkdown(adapter, "card-1", "大纲");
    expect(exp2.relPath).toBe("大纲/雨夜伏笔 (2).md");

    // Exporting to 正文/ or traversal or hidden dirs MUST throw
    expect(() => exportBookCardToMarkdown(adapter, "card-1", "正文")).toThrowError(
      /FORBIDDEN_MANUSCRIPT_WRITE|禁止写入正文|禁止将卡片导出到正文/
    );
    expect(() => exportBookCardToMarkdown(adapter, "card-1", "正文/第一卷")).toThrowError(
      /FORBIDDEN_MANUSCRIPT_WRITE|禁止将卡片导出到正文/
    );
    expect(() => exportBookCardToMarkdown(adapter, "card-1", "../outside")).toThrow();
    expect(() => exportBookCardToMarkdown(adapter, "card-1", ".novel-studio")).toThrow();

    // Symlink escape on cards.json must be rejected
    const outsideJson = join(root, "evil-cards.json");
    writeFileSync(outsideJson, JSON.stringify({ version: 1, updatedAt: "2026-12-01T00:00:00Z", cards: [] }));
    rmSync(join(bookDir, ".novel-studio", "cards.json"), { force: true });
    symlinkSync(outsideJson, join(bookDir, ".novel-studio", "cards.json"));
    expect(() => listBookCards(bookDir)).toThrow();
    rmSync(join(bookDir, ".novel-studio", "cards.json"), { force: true });

    // Delete & schema validation
    upsertBookCard(bookDir, { id: "temp-del", title: "临时卡" });
    expect(deleteBookCard(bookDir, "temp-del").deleted).toBe(true);
    expect(deleteBookCard(bookDir, "non-existent").deleted).toBe(false);
    expect(() => validateCardCollection({ version: 2, updatedAt: "x", cards: [] })).toThrow();
  });

  it("auto-migrates v2 board.json on readBoard() to v3 and persists migrated cards.json without loss or duplication", () => {
    const { bookDir } = makeBookFixture();
    const v2: BookVisualBoardV2 = {
      version: 2,
      updatedAt: "2026-12-02T08:00:00.000Z",
      activePageId: "page-main",
      pages: [
        {
          id: "page-main",
          name: "主故事线",
          edgeStyle: "smooth",
          showPacingGuides: true,
          presetEnabled: true,
          presetSourceDir: "大纲",
          nodes: [
            {
              id: "grp-1",
              kind: "group",
              title: "卷一框架",
              color: "1",
              position: { x: 100, y: 200 },
              expandedSize: { width: 520, height: 340 }
            },
            {
              id: "node-a",
              kind: "card",
              parentId: "grp-1",
              title: "开篇遇雨",
              summary: "主角初入雾港。",
              linkedRelPath: "正文/第一卷/第01章.md",
              color: "2",
              position: { x: 25, y: 45 }
            },
            {
              id: "node-b",
              kind: "card",
              title: "码头交锋",
              summary: "神秘人现身。",
              color: "5",
              position: { x: 700, y: 220 }
            }
          ],
          edges: [
            { id: "e-ab", source: "node-a", target: "node-b", label: "因果" },
            { id: "e-grp", source: "grp-1", target: "node-b" }
          ]
        }
      ],
      scratchpad: [
        {
          id: "sc-1",
          title: "暂存灵感",
          summary: "后期反转用玉佩。",
          linkedRelPath: "大纲/总纲.md",
          color: "3"
        }
      ]
    };

    // Pre-seed one existing card in cards.json to verify merge + deduplication
    upsertBookCard(bookDir, {
      id: "existing-card",
      title: "已有卡片",
      content: "先建好的设定卡",
      color: "gray"
    });

    const boardPath = join(bookDir, ".novel-studio", "board.json");
    writeFileSync(boardPath, `${JSON.stringify(v2, null, 2)}\n`, "utf8");

    const adapter = new VaultBookAdapter({ bookRoot: bookDir });
    const migratedBoard = adapter.readBoard();

    expect(migratedBoard.version).toBe(3);
    expect(migratedBoard.pages[0].frames).toEqual([
      {
        id: "grp-1",
        title: "卷一框架",
        color: "blue",
        position: { x: 100, y: 200 },
        size: { width: 520, height: 340 }
      }
    ]);
    // node-a absolute position = (100+25, 200+45) = (125, 245);
    // grp-1 had connected edge e-grp -> preserved via companion anchor card grp-1-note
    expect(migratedBoard.pages[0].placements).toEqual([
      { id: "grp-1-note", cardId: "grp-1-note", position: { x: 116, y: 244 } },
      { id: "node-a", cardId: "node-a", position: { x: 125, y: 245 } },
      { id: "node-b", cardId: "node-b", position: { x: 700, y: 220 } }
    ]);
    // Both card-to-card edge and remapped group edge preserved losslessly
    expect(migratedBoard.pages[0].edges).toEqual([
      { id: "e-ab", source: "node-a", target: "node-b", label: "因果" },
      { id: "e-grp", source: "grp-1-note", target: "node-b" }
    ]);

    // Persisted board.json on disk is now v3
    const persistedBoard = JSON.parse(readFileSync(boardPath, "utf8")) as { version: number };
    expect(persistedBoard.version).toBe(3);

    // cards.json contains existing card + 1 group anchor card + 2 page cards + 1 scratchpad card = 5
    const cards = adapter.readCards().cards;
    expect(cards).toHaveLength(5);
    expect(cards.find((c) => c.id === "existing-card")?.title).toBe("已有卡片");
    expect(cards.find((c) => c.id === "node-a")).toMatchObject({
      title: "开篇遇雨",
      content: "主角初入雾港。",
      color: "green",
      origin: { kind: "doc-whole", relPath: "正文/第一卷/第01章.md" }
    });
    expect(cards.find((c) => c.id === "sc-1")).toMatchObject({
      title: "暂存灵感",
      content: "后期反转用玉佩。",
      color: "purple",
      origin: { kind: "doc-whole", relPath: "大纲/总纲.md" }
    });

    // Pure migration helper avoids ID collision when existing card shares ID with different content
    const collideRes = migrateBoardV2ToV3(v2, {
      version: 1,
      updatedAt: "2026-12-02T08:00:00.000Z",
      cards: [
        {
          id: "node-a",
          title: "完全不同的既有卡片",
          content: "保留原卡",
          color: "yellow",
          tags: [],
          origin: { kind: "manual" },
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z"
        }
      ]
    });
    expect(collideRes.board.pages[0].placements.find((p) => p.id === "node-a")?.cardId).toBe("node-a-2");
    expect(collideRes.migratedCards.some((c) => c.id === "node-a-2")).toBe(true);

    // Verify v3 patch operations
    const patched = applyBoardPatch(createEmptyBoard(), [
      {
        op: "upsertFrame",
        frame: {
          id: "f1",
          title: "第一幕",
          color: "yellow",
          position: { x: 10, y: 20 },
          size: { width: 400, height: 280 }
        }
      },
      {
        op: "upsertPlacement",
        placement: { id: "p1", cardId: "existing-card", position: { x: 40, y: 60 } }
      },
      {
        op: "upsertPlacement",
        placement: { id: "p2", cardId: "node-a", position: { x: 260, y: 60 } }
      },
      {
        op: "upsertEdge",
        edge: { id: "e1", source: "p1", target: "p2", label: "推进" }
      }
    ]);
    expect(patched.pages[0].frames).toHaveLength(1);
    expect(patched.pages[0].placements).toHaveLength(2);
    expect(patched.pages[0].edges).toHaveLength(1);
  });

  it("exposes card_list/read/create/update/delete MCP tools with Checkpoint undo support", async () => {
    const { bookDir, sessionDir } = makeBookFixture();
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
      return {
        isError: json.result.isError,
        data: json.result.isError ? json.result.content[0].text : JSON.parse(json.result.content[0].text)
      };
    };

    try {
      const created = await callTool("card_create", {
        title: "灯塔密室",
        content: "暗门藏于油画之后。",
        color: "blue",
        tags: ["场景", "悬疑"],
        pinnedTop: true
      });
      expect(created.isError).toBeUndefined();
      expect(created.data.ok).toBe(true);
      const cardId = created.data.card.id as string;
      const c1ChangeId = created.data.changeId as string;

      const listed = await callTool("card_list", { query: "油画", color: "blue", tag: "场景" });
      expect(listed.data.total).toBe(1);
      expect(listed.data.cards[0].id).toBe(cardId);

      const readOne = await callTool("card_read", { id: cardId });
      expect(readOne.data.title).toBe("灯塔密室");

      const updated = await callTool("card_update", {
        id: cardId,
        content: "暗门藏于油画之后，需三枚铜钱开启。",
        color: "pink"
      });
      expect(updated.data.ok).toBe(true);
      expect(adapter.readCards().cards[0].color).toBe("pink");

      const deleted = await callTool("card_delete", { id: cardId });
      expect(deleted.data.ok).toBe(true);
      expect(adapter.readCards().cards).toHaveLength(0);

      // Batch undo back to initial state before card_create
      store.undoCheckpoint(c1ChangeId, true, adapter);
      expect(existsSync(join(bookDir, ".novel-studio", "cards.json"))).toBe(false);
    } finally {
      await server.close();
    }
  });
});

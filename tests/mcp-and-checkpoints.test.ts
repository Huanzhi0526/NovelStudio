import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpHttpServer } from "../src/main/agent/mcp-server";
import { BOOK_MCP_TOOLS } from "../src/main/agent/mcp-tools";
import {
  AssistantSessionStore,
  MAX_ROLLING_CHECKPOINTS
} from "../src/main/agent/session-store";
import { VaultBookAdapter } from "../src/main/book/vault-book-adapter";

const tempDirs: string[] = [];

function makeTempBook(): { root: string; bookDir: string; sessionDir: string } {
  const root = mkdtempSync(join(tmpdir(), "ns-m3-mcp-"));
  tempDirs.push(root);
  const bookDir = join(root, "book");
  const sessionDir = join(root, "session");
  mkdirSync(join(bookDir, "正文"), { recursive: true });
  mkdirSync(join(bookDir, "设定"), { recursive: true });
  mkdirSync(join(bookDir, "人物"), { recursive: true });
  mkdirSync(join(bookDir, "大纲"), { recursive: true });
  writeFileSync(join(bookDir, "正文", "第01章.md"), "暴雨夜，少年推开了破庙的木门。\n", "utf8");
  writeFileSync(join(bookDir, "AGENTS.md"), "# 创作记忆\n\n## 当前创作进度\n- 第一卷第1章\n", "utf8");
  return { root, bookDir, sessionDir };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("MCP HTTP Server, Sandbox Enforcement, and Rolling Checkpoints", () => {
  it("rejects missing/invalid Bearer token with 401 and registers all 16 tools", async () => {
    const { bookDir, sessionDir } = makeTempBook();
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
    try {
      const noAuth = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
      });
      expect(noAuth.status).toBe(401);

      const badAuth = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer wrong-token"
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
      });
      expect(badAuth.status).toBe(401);

      const listRes = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })
      });
      expect(listRes.status).toBe(200);
      const listJson = (await listRes.json()) as {
        result: { tools: Array<{ name: string }> };
      };
      const names = listJson.result.tools.map((t) => t.name);
      expect(names).toHaveLength(BOOK_MCP_TOOLS.length);
      expect(names).toEqual(BOOK_MCP_TOOLS.map((t) => t.name));
    } finally {
      await server.close();
    }
  });

  it("allows writing/patching 设定/ and 100% rejects 正文/ writes with FORBIDDEN_MANUSCRIPT_WRITE", async () => {
    const { bookDir, sessionDir } = makeTempBook();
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
      return (await res.json()) as {
        result: { isError?: boolean; content: Array<{ text: string }> };
      };
    };

    try {
      const writeOk = await callTool("book_write_file", {
        path: "设定/灵气体系.md",
        content: "# 灵气体系\n\n分为三境：引气、凝脉、化神。\n"
      });
      expect(writeOk.result.isError).toBeUndefined();
      expect(readFileSync(join(bookDir, "设定", "灵气体系.md"), "utf8")).toContain("引气");

      const patchOk = await callTool("book_patch_file", {
        path: "设定/灵气体系.md",
        target: "引气、凝脉、化神",
        replacement: "引气、凝脉、金丹、化神"
      });
      expect(patchOk.result.isError).toBeUndefined();
      expect(readFileSync(join(bookDir, "设定", "灵气体系.md"), "utf8")).toContain("金丹");

      const writeManuscript = await callTool("book_write_file", {
        path: "正文/第01章.md",
        content: "被篡改的正文"
      });
      expect(writeManuscript.result.isError).toBe(true);
      expect(writeManuscript.result.content[0].text).toContain("FORBIDDEN_MANUSCRIPT_WRITE");
      expect(readFileSync(join(bookDir, "正文", "第01章.md"), "utf8")).toBe(
        "暴雨夜，少年推开了破庙的木门。\n"
      );

      const patchManuscript = await callTool("book_patch_file", {
        path: "正文/第01章.md",
        target: "少年",
        replacement: "黑衣人"
      });
      expect(patchManuscript.result.isError).toBe(true);
      expect(patchManuscript.result.content[0].text).toContain("FORBIDDEN_MANUSCRIPT_WRITE");

      const refRes = await callTool("reference_search", { query: "斗气" });
      expect(refRes.result.isError).toBeUndefined();
      expect(refRes.result.content[0].text).toContain("Milestone 5");
    } finally {
      await server.close();
    }
  });

  it("enforces rolling 60 checkpoints, counts later active changes, and performs reverse batch undo including board_patch", async () => {
    const { bookDir, sessionDir } = makeTempBook();
    const adapter = new VaultBookAdapter({ bookRoot: bookDir });
    const store = new AssistantSessionStore(sessionDir);

    // 1. Verify rolling 60 limit
    for (let i = 1; i <= MAX_ROLLING_CHECKPOINTS + 5; i++) {
      const snap = adapter.writeMaterialFile("设定/计数.md", `版本 ${i}\n`);
      store.recordCheckpoint(snap, `写入 v${i}`);
    }
    expect(store.getCheckpoints()).toHaveLength(MAX_ROLLING_CHECKPOINTS);

    // 2. Verify countLaterActiveChanges & reverse chronological undo
    const s1 = adapter.writeMaterialFile("人物/林晚.md", "初始设定：青衣剑修。\n");
    const c1 = store.recordCheckpoint(s1, "创建林晚");

    const s2 = adapter.patchMaterialFile("人物/林晚.md", "青衣剑修", "冷面青衣剑修");
    const c2 = store.recordCheckpoint(s2, "补充性格");

    const s3 = adapter.patchMaterialFile("人物/林晚.md", "冷面青衣剑修", "冷面青衣剑修，佩寒霜剑");
    const c3 = store.recordCheckpoint(s3, "补充武器");

    expect(store.countLaterActiveChanges(c1.fileChange.changeId)).toBe(2);
    expect(store.countLaterActiveChanges(c2.fileChange.changeId)).toBe(1);
    expect(store.countLaterActiveChanges(c3.fileChange.changeId)).toBe(0);

    // Non-batch undo on older checkpoint should throw LATER_CHANGES_EXIST
    expect(() =>
      store.undoCheckpoint(c2.fileChange.changeId, false, adapter)
    ).toThrowError(/逆序/);

    // Batch undo from c2 should undo c3 then c2 in reverse order, leaving c1 content intact
    const undoRes = store.undoCheckpoint(c2.fileChange.changeId, true, adapter);
    expect(undoRes.undoneIds).toEqual([c3.fileChange.changeId, c2.fileChange.changeId]);
    expect(readFileSync(join(bookDir, "人物", "林晚.md"), "utf8")).toBe("初始设定：青衣剑修。\n");
    expect(store.countLaterActiveChanges(c1.fileChange.changeId)).toBe(0);

    // 3. Verify board_patch checkpoint rollback
    const b1 = adapter.patchBoard([
      {
        op: "upsertNode",
        node: {
          id: "card-1",
          kind: "card",
          title: "卷一开篇",
          linkedRelPath: "正文/第01章.md",
          position: { x: 10, y: 20 }
        }
      }
    ]);
    const bc1 = store.recordCheckpoint(b1, "新增看板卡片");
    expect(adapter.readBoard().pages[0].nodes).toHaveLength(1);

    const b2 = adapter.patchBoard([
      {
        op: "upsertNode",
        node: {
          id: "card-2",
          kind: "card",
          title: "破庙遇袭",
          position: { x: 200, y: 20 }
        }
      }
    ]);
    const bc2 = store.recordCheckpoint(b2, "新增第二张卡片");
    expect(adapter.readBoard().pages[0].nodes).toHaveLength(2);

    store.undoCheckpoint(bc1.fileChange.changeId, true, adapter);
    expect(adapter.readBoard().pages[0].nodes).toHaveLength(0);
    expect(store.getCheckpoints().find((c) => c.changeId === bc2.fileChange.changeId)?.undone).toBe(true);
  });

  it("aborts undoCheckpoint with CHECKPOINT_CONFLICT when author edited file after AI change (H1)", () => {
    const { bookDir, sessionDir } = makeTempBook();
    const adapter = new VaultBookAdapter({ bookRoot: bookDir });
    const store = new AssistantSessionStore(sessionDir);

    // 1. AI creates a brand-new material file
    const createdSnap = adapter.writeMaterialFile("设定/法宝.md", "# 寒霜剑\n\n初阶法宝。\n");
    const createdCp = store.recordCheckpoint(createdSnap, "新建法宝设定");

    // 2. Author manually edits the file afterwards
    const authorContent = "# 寒霜剑\n\n初阶法宝。\n\n作者手动补充：剑柄刻有篆文。\n";
    writeFileSync(join(bookDir, "设定", "法宝.md"), authorContent, "utf8");

    // 3. Attempting to undo must fail with CHECKPOINT_CONFLICT and NEVER delete/overwrite author's edit
    expect(() =>
      store.undoCheckpoint(createdCp.fileChange.changeId, true, adapter)
    ).toThrowError(/手动修改|CHECKPOINT_CONFLICT/);
    expect(readFileSync(join(bookDir, "设定", "法宝.md"), "utf8")).toBe(authorContent);
    expect(
      store.getCheckpoints().find((c) => c.changeId === createdCp.fileChange.changeId)?.undone
    ).toBe(false);
  });
});

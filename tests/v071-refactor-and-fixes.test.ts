import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BOOK_CONFIG_DIR, BOOK_PREFS_FILENAME, MANUSCRIPT_DIR_NAME } from "../src/shared/brand";
import {
  computeHeadingFoldRange,
  computeHeadingFoldRangeByAccessor
} from "../src/shared/editor-formatting";
import {
  extractAliasesFromFrontmatter,
  parseSimpleFrontmatter
} from "../src/shared/markdown-clean";
import { DEFAULT_COVER_PRESET_IDS } from "../src/shared/types";
import { parseClaudeStreamJsonLine } from "../src/main/agent/cli-drivers/claude-driver";
import { listBookCards, upsertBookCard } from "../src/main/book/card-store";
import { BookTimeMachineService } from "../src/main/book/time-machine";
import { queryExternalKbConnector, redactKnownSecret } from "../src/main/reference/kb-external-mcp";
import { KnowledgeBaseStore } from "../src/main/reference/kb-mount-manager";
import { WindowCloseCoordinator, type ManagedWindowLike } from "../src/main/window/close-coordinator";
import { AppSettingsStore } from "../src/main/workspace/app-settings-store";
import {
  createBookshelfBook,
  listBookshelfBookRoots,
  setBookCoverPreset
} from "../src/main/workspace/bookshelf-catalog";
import {
  getActiveEditorHandlers,
  registerActiveEditorHandlers
} from "../src/renderer/stores/editor-prefs-store";

const tempDirs: string[] = [];
const openServers: Server[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const s of openServers.splice(0)) {
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("v0.7.1 refactor, bug-fix & performance regression suite", () => {
  it("WindowCloseCoordinator prevents duplicate closeCheck on re-entry and recovers after post-ack hang", async () => {
    const sent: Array<{ channel: string; payload: unknown }> = [];
    let closed = false;
    let promptCalls = 0;

    const fakeWin: ManagedWindowLike = {
      isDestroyed: () => closed,
      isMinimized: () => false,
      restore: () => {},
      focus: () => {},
      close: () => {
        closed = true;
      },
      webContents: {
        id: 42,
        isCrashed: () => false,
        send: (channel, payload) => sent.push({ channel, payload })
      }
    };

    const coordinator = new WindowCloseCoordinator({
      getMainWindow: () => fakeWin,
      getTrackedPopoutWindows: () => [],
      isPopoutFileWindow: () => false,
      promptUnresponsiveForceClose: async () => {
        promptCalls += 1;
        return true;
      },
      onAllApprovedForQuit: () => {},
      ackTimeoutMs: 60
    });

    coordinator.handleWindowCloseIntercepted(fakeWin);
    coordinator.handleWindowCloseIntercepted(fakeWin);
    const closeChecks = sent.filter((s) => s.channel === "window:requestCloseCheck");
    expect(closeChecks).toHaveLength(1);

    const requestId = (closeChecks[0].payload as { requestId: string }).requestId;
    expect(coordinator.handleAck(42, requestId)).toBe(true);
    coordinator.handleWindowUnresponsive(fakeWin);
    await new Promise((r) => setTimeout(r, 20));
    expect(promptCalls).toBe(1);
    expect(closed).toBe(true);
  });

  it("bookshelf-catalog rejects corrupt prefs.json fail-closed and lists lightweight roots", () => {
    const dir = makeTempDir("ns-v071-bookshelf-");
    const vault = join(dir, "vault");
    mkdirSync(vault, { recursive: true });
    const settingsStore = new AppSettingsStore({ settingsPath: join(dir, "settings.json") });
    settingsStore.update({ primaryVaultPath: vault });

    const created = createBookshelfBook(settingsStore, {
      title: "星尘之海",
      parentDir: vault
    });
    const roots = listBookshelfBookRoots(settingsStore);
    expect(roots.books.some((b) => b.bookRoot === created.bookRoot)).toBe(true);

    // Corrupt book prefs.json and ensure cover preset mutation fails closed instead of silently wiping config
    const prefsJsonPath = join(created.bookRoot, BOOK_CONFIG_DIR, BOOK_PREFS_FILENAME);
    mkdirSync(join(created.bookRoot, BOOK_CONFIG_DIR), { recursive: true });
    writeFileSync(prefsJsonPath, "{corrupt-json", "utf8");

    expect(() => setBookCoverPreset(created.bookRoot, DEFAULT_COVER_PRESET_IDS[0])).toThrow();
  });

  it("card-store persists cards atomically and reads them cleanly after refactor", () => {
    const dir = makeTempDir("ns-v071-cards-");
    mkdirSync(join(dir, MANUSCRIPT_DIR_NAME), { recursive: true });
    const created = upsertBookCard(dir, {
      title: "主角动机卡片",
      content: "第一段\n\n第二段",
      color: "blue"
    });
    expect(created.card.id).toBeTruthy();
    const list = listBookCards(dir);
    expect(list.cards).toHaveLength(1);
    expect(list.cards[0].title).toBe("主角动机卡片");
  });

  it("BookTimeMachineService enforces LRU open-DB handle cap across many books", () => {
    const dir = makeTempDir("ns-v071-tm-");
    const tm = new BookTimeMachineService({ storageDir: join(dir, "tm") });
    try {
      for (let i = 0; i < 12; i++) {
        const bookRoot = join(dir, `book-${i}`);
        mkdirSync(join(bookRoot, MANUSCRIPT_DIR_NAME), { recursive: true });
        tm.recordSnapshot({
          bookRoot,
          relPath: `${MANUSCRIPT_DIR_NAME}/第001章.md`,
          content: `第 ${i} 本书内容`,
          trigger: "save"
        });
      }
      const internalMap = (tm as unknown as { dbs: Map<string, unknown> }).dbs;
      expect(internalMap.size).toBeLessThanOrEqual(8);
    } finally {
      tm.closeAll();
    }
  });

  it("parseClaudeStreamJsonLine preserves both thoughtDelta and snapshotThought on assistant frames", () => {
    const parsed = parseClaudeStreamJsonLine(
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            { type: "thinking", thinking: "分析人物伏笔" },
            { type: "text", text: "最终答复" }
          ]
        }
      })
    );
    expect(parsed.thoughtDelta).toBe("分析人物伏笔");
    expect(parsed.snapshotThought).toBe("分析人物伏笔");
    expect(parsed.snapshotText).toBe("最终答复");
  });

  it("kb-external-mcp substitutes bare & quoted {{query}} and redacts secrets from errors", async () => {
    let receivedBody = "";
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        receivedBody = Buffer.concat(chunks).toString("utf8");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, echo: JSON.parse(receivedBody) }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    openServers.push(server);
    const port = (server.address() as AddressInfo).port;

    const result = await queryExternalKbConnector(
      {
        id: "conn-http",
        name: "Local Test HTTP",
        kind: "http-api",
        enabledByDefault: true,
        bookScopes: {},
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        endpointUrl: `http://127.0.0.1:${port}/search`,
        method: "POST",
        bodyTemplateJson: '{"q": {{query}}, "quoted": "{{query}}"}'
      },
      { query: '林"渊' }
    );

    const parsedBody = JSON.parse(receivedBody) as { q: string; quoted: string };
    expect(parsedBody.q).toBe('林"渊');
    expect(parsedBody.quoted).toBe('林"渊');
    expect(result.data).toContain("<kb_external_data");
    expect(
      redactKnownSecret("Failed auth Bearer top-secret-token-123", "top-secret-token-123")
    ).not.toContain("top-secret-token-123");
  });

  it("KnowledgeBaseStore batches upserts and rejects calls cleanly after dispose()", async () => {
    const dir = makeTempDir("ns-v071-kb-");
    const docsDir = join(dir, "docs");
    mkdirSync(docsDir, { recursive: true });
    writeFileSync(
      join(docsDir, "技巧卡.md"),
      "# 人物塑造\n\n反差感与隐藏目标能立刻立住角色。",
      "utf8"
    );
    writeFileSync(join(docsDir, "场景卡.md"), "# 暴雨夜\n\n潮湿的青石巷与断续雷声。", "utf8");

    const store = new KnowledgeBaseStore({ dbPath: join(dir, "kb.sqlite") });
    const mount = await store.addMount(
      { rootPath: docsDir, name: "写作资料", enabledByDefault: true },
      { syncNow: true }
    );
    expect(mount.lastError ?? null).toBeNull();
    expect(mount.docCount).toBe(2);

    const hits = store.search("反差感", { limit: 10 });
    expect(hits.hits.length).toBeGreaterThan(0);

    await store.dispose();
    expect(() => store.listTree({})).toThrow();
    expect(() => store.search("反差感")).toThrow();
  });

  it("computeHeadingFoldRangeByAccessor matches array helper without full doc stringify", () => {
    const lines = [
      "# 第一卷",
      "导语段落",
      "## 第一章",
      "```md",
      "# 代码块里的假标题",
      "```",
      "正文内容",
      "## 第二章",
      "第二章内容"
    ];
    for (let i = 0; i < lines.length; i++) {
      expect(computeHeadingFoldRangeByAccessor(lines.length, (idx) => lines[idx], i)).toEqual(
        computeHeadingFoldRange(lines, i)
      );
    }
    expect(computeHeadingFoldRangeByAccessor(lines.length, (idx) => lines[idx], 2)).toEqual({
      fromLine: 2,
      toLine: 6
    });
  });

  it("extractAliasesFromFrontmatter extracts inline and list YAML aliases in single pass", () => {
    const raw = `---\ntitle: 沈清河\naliases:\n  - 沈师兄\n  - 清河君\n---\n正文内容`;
    const { frontmatter } = parseSimpleFrontmatter(raw);
    expect(extractAliasesFromFrontmatter(frontmatter)).toEqual(["沈师兄", "清河君"]);

    const inlineRaw = `---\naliases: [阿青, "青衣客"]\n---\n正文`;
    const { frontmatter: inlineFm } = parseSimpleFrontmatter(inlineRaw);
    expect(extractAliasesFromFrontmatter(inlineFm)).toEqual(["阿青", "青衣客"]);
  });

  it("registerActiveEditorHandlers owner token prevents stale pane unmount from clearing new pane", () => {
    const tokenA = Symbol("pane-a");
    const tokenB = Symbol("pane-b");
    const handlersA = { jumpToNextExpansion: vi.fn(), copyPureManuscript: vi.fn(async () => {}) };
    const handlersB = { jumpToNextExpansion: vi.fn(), copyPureManuscript: vi.fn(async () => {}) };

    registerActiveEditorHandlers(handlersA, tokenA);
    registerActiveEditorHandlers(handlersB, tokenB);
    registerActiveEditorHandlers(null, tokenA);
    expect(getActiveEditorHandlers()).toBe(handlersB);

    registerActiveEditorHandlers(null, tokenB);
    expect(getActiveEditorHandlers()).toBeNull();
  });
});

import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import JSZip from "jszip";
import { afterEach, describe, expect, it } from "vitest";
import { handleAssistantSlashCommand } from "../src/main/agent/assistant-commands";
import { buildBookSystemPrompt, buildUserTurnPrompt } from "../src/main/agent/assistant-context";
import { HeadlessTemplateDriver } from "../src/main/agent/cli-drivers/headless-template-driver";
import { McpHttpServer } from "../src/main/agent/mcp-server";
import { BOOK_MCP_TOOLS, executeBookMcpTool } from "../src/main/agent/mcp-tools";
import { buildSandboxedBookAgentTools } from "../src/main/agent/pi-assistant-runner";
import { AssistantSessionStore } from "../src/main/agent/session-store";
import { assertZipEntryCountWithinLimit } from "../src/main/book/zip-budget";
import { resolveAuthorizedKbBookKey } from "../src/main/ipc/kb-ipc";
import { buildExpansionPayload } from "../src/main/llm/direct-expansion";
import {
  decodeXmlEntities,
  MAX_DOCX_ENTRY_BYTES,
  parseDocxBuffer
} from "../src/main/reference/kb-docx-parser";
import {
  buildKbDirectoryMapPrompt,
  retrieveKbPriorityContext
} from "../src/main/reference/kb-first-retriever";
import { KnowledgeBaseStore } from "../src/main/reference/kb-mount-manager";

// GB18030 encoded:
// "第一卷 北境风云\n第一章 龙渊剑出\n少年沈清秋握紧手中龙渊剑，剑身如水，寒芒照亮了整座青云峰的夜色。"
const GB18030_BYTES = Buffer.from([
  181, 218, 210, 187, 190, 237, 32, 177, 177, 190, 179, 183, 231, 212, 198, 10,
  181, 218, 210, 187, 213, 194, 32, 193, 250, 212, 168, 189, 163, 179, 246, 10,
  201, 217, 196, 234, 201, 242, 199, 229, 199, 239, 206, 213, 189, 244, 202, 214,
  214, 208, 193, 250, 212, 168, 189, 163, 163, 172, 189, 163, 201, 237, 200, 231,
  203, 174, 163, 172, 186, 174, 195, 162, 213, 213, 193, 193, 193, 203, 213, 251,
  215, 249, 199, 224, 212, 198, 183, 229, 181, 196, 210, 185, 201, 171, 161, 163
]);

const tempRoots: string[] = [];

function makeTempDir(prefix = "ns-kb-test-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

interface SnapshotEntry {
  rel: string;
  size: number;
  mtimeMs: number;
  sha256: string;
}

function snapshotFolderTree(rootDir: string): SnapshotEntry[] {
  const out: SnapshotEntry[] = [];
  const walk = (cur: string) => {
    for (const ent of readdirSync(cur, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    )) {
      const full = join(cur, ent.name);
      const rel = relative(rootDir, full);
      if (ent.isSymbolicLink()) {
        out.push({ rel, size: -1, mtimeMs: 0, sha256: "symlink" });
      } else if (ent.isDirectory()) {
        out.push({ rel, size: -2, mtimeMs: 0, sha256: "dir" });
        walk(full);
      } else if (ent.isFile()) {
        const st = statSync(full);
        const sha256 = createHash("sha256").update(readFileSync(full)).digest("hex");
        out.push({ rel, size: st.size, mtimeMs: st.mtimeMs, sha256 });
      }
    }
  };
  walk(rootDir);
  return out;
}

async function buildSampleDocxBuffer(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "word/styles.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="CustomH3">
    <w:name w:val="标题 3"/>
    <w:pPr><w:outlineLvl w:val="2"/></w:pPr>
  </w:style>
</w:styles>`
  );
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>黄金三章节奏方法论</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading2"/></w:pPr>
      <w:r><w:t>一、开篇钩子与危机感</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t>主角出场即面临具体冲突 &amp; &lt;困境&gt;，切忌大段空泛背景说明&#x3002;</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="CustomH3"/></w:pPr>
      <w:r><w:t>反转节点设计</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t>第三章结尾必须埋下"期待感"与悬念钩子。</w:t></w:r>
    </w:p>
  </w:body>
</w:document>`
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

async function buildSampleEpubBuffer(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
  zip.file(
    "META-INF/container.xml",
    `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`
  );
  zip.file(
    "OEBPS/content.opf",
    `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>山海剑典</dc:title>
  </metadata>
  <manifest>
    <item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="c1"/></spine>
</package>`
  );
  const paras = Array.from({ length: 24 }, (_, idx) => `<p>第${idx + 1}段：山海渡口风雷激荡，剑意横空出世。</p>`).join("\n");
  zip.file(
    "OEBPS/ch1.xhtml",
    `<html><body><h1>第一章 风起山海</h1>${paras}</body></html>`
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

describe("KnowledgeBaseStore & KB-First Retrieval (Milestone 4)", () => {
  it("parses .docx OOXML headings/entities and enforces zip-bomb entry budgets", async () => {
    const docxBuf = await buildSampleDocxBuffer();
    const parsed = await parseDocxBuffer(docxBuf, "fallback");
    expect(parsed.title).toBe("黄金三章节奏方法论");
    expect(parsed.headings.map((h) => [h.level, h.text])).toEqual([
      [1, "黄金三章节奏方法论"],
      [2, "一、开篇钩子与危机感"],
      [3, "反转节点设计"]
    ]);
    expect(parsed.fullText).toContain("具体冲突 & <困境>");
    expect(parsed.fullText).toContain("第三章结尾必须埋下");

    // Zip-bomb guard: entry uncompressed content exceeds MAX_DOCX_ENTRY_BYTES
    const bombZip = new JSZip();
    const bigText = "A".repeat(MAX_DOCX_ENTRY_BYTES + 4096);
    bombZip.file(
      "word/document.xml",
      `<w:document><w:body><w:p><w:r><w:t>${bigText}</w:t></w:r></w:p></w:body></w:document>`
    );
    const bombBuf = await bombZip.generateAsync({
      type: "nodebuffer",
      compression: "DEFLATE",
      compressionOptions: { level: 9 }
    });
    await expect(parseDocxBuffer(bombBuf, "bomb")).rejects.toThrow(/上限/);
  });

  it("enforces zero-intrusion, skips hidden dirs & escaping symlinks, supports all 5 formats & dual granularity", async () => {
    const kbRoot = makeTempDir("ns-kb-src-");
    const outsideDir = makeTempDir("ns-kb-outside-");
    const appDataDir = makeTempDir("ns-kb-appdata-");

    // Outside secret file that symlink attempts to escape to
    const secretOutsideFile = join(outsideDir, "secret-outside.md");
    writeFileSync(secretOutsideFile, "# 越界机密\n禁止扫描到的外部文件。", "utf8");

    // Hidden / noise dirs that must be skipped
    mkdirSync(join(kbRoot, ".obsidian"), { recursive: true });
    writeFileSync(join(kbRoot, ".obsidian", "app.json"), '{"vimMode":true}', "utf8");
    mkdirSync(join(kbRoot, ".git"), { recursive: true });
    writeFileSync(join(kbRoot, ".git", "HEAD"), "ref: refs/heads/main\n", "utf8");
    mkdirSync(join(kbRoot, "node_modules", "pkg"), { recursive: true });
    writeFileSync(join(kbRoot, "node_modules", "pkg", "readme.md"), "should be ignored", "utf8");

    // Escaping symlink
    try {
      symlinkSync(secretOutsideFile, join(kbRoot, "escape-link.md"));
    } catch {
      // Skip symlink test on restricted filesystems if symlink creation fails
    }

    // 1. Craft methodology Markdown with YAML tags/aliases (<= 24k -> note)
    mkdirSync(join(kbRoot, "写作技巧"), { recursive: true });
    writeFileSync(
      join(kbRoot, "写作技巧", "冲突升级法则.md"),
      `---
tags: [冲突设计, 节奏控制]
aliases: [三段式冲突]
---
# 冲突升级法则

## 核心链条
1. 初次试探：先抛出可量化的小代价。
2. 错位反制：反派利用主角软肋反转局势。
3. 不可逆代价：迫使主角做出二选一抉择，形成爽点拉扯。`,
      "utf8"
    );

    // 2. Canvas card (always note)
    writeFileSync(
      join(kbRoot, "写作技巧", "人物弧光图谱.canvas"),
      JSON.stringify({
        nodes: [
          { id: "n1", type: "text", x: 0, y: 0, width: 200, height: 100, text: "初始执念：保住宗门" },
          { id: "n2", type: "text", x: 300, y: 0, width: 200, height: 100, text: "破碎重塑：打破旧规" }
        ],
        edges: [{ id: "e1", fromNode: "n1", toNode: "n2", label: "重大背叛触发" }]
      }),
      "utf8"
    );

    // 3. DOCX craft note
    writeFileSync(join(kbRoot, "写作技巧", "黄金三章.docx"), await buildSampleDocxBuffer());

    // 4. GB18030 TXT short note
    mkdirSync(join(kbRoot, "参考片段"), { recursive: true });
    writeFileSync(join(kbRoot, "参考片段", "龙渊剑片段.txt"), GB18030_BYTES);

    // 5. Long TXT work (> 24,000 chars -> long_work)
    const longLines = ["第一卷 沧海"];
    for (let c = 1; c <= 3; c++) {
      longLines.push(`第${c}章 冲突试炼`);
      for (let p = 1; p <= 20; p++) {
        longLines.push(
          `第${c}-${p}段：这里是超长参考小说正文，包含大量描写与人物对话，涉及冲突升级与宗门试炼的细腻铺垫，长度填充文本。${"文".repeat(420)}`
        );
      }
    }
    writeFileSync(join(kbRoot, "参考片段", "超长参考原著.txt"), longLines.join("\n"), "utf8");

    // 6. EPUB (always long_work)
    writeFileSync(join(kbRoot, "参考片段", "山海剑典.epub"), await buildSampleEpubBuffer());

    const beforeSnap = snapshotFolderTree(kbRoot);
    const store = new KnowledgeBaseStore({
      dbPath: join(appDataDir, "knowledge-base", "kb-index.sqlite"),
      enableWatch: false
    });

    try {
      const mount = await store.addMount({
        rootPath: kbRoot,
        name: "我的写作库",
        enabledByDefault: true
      });
      expect(mount.docCount, mount.lastError ?? "six supported files should be indexed").toBe(6);
      expect(mount.noteCount).toBe(4);
      expect(mount.longWorkCount).toBe(2);

      const tree = store.listTree();
      expect(tree.docs.some((d) => d.relPath.includes(".obsidian"))).toBe(false);
      expect(tree.docs.some((d) => d.relPath.includes("node_modules"))).toBe(false);
      expect(tree.docs.some((d) => d.relPath.includes("escape-link"))).toBe(false);

      // Verify full note read without truncation
      const methodDocSummary = tree.docs.find((d) => d.title === "冲突升级法则")!;
      expect(methodDocSummary.docKind).toBe("note");
      expect(methodDocSummary.tags).toEqual(["冲突设计", "节奏控制"]);
      expect(methodDocSummary.aliases).toEqual(["三段式冲突"]);
      const fullMethod = store.readDoc(methodDocSummary.docId);
      expect(fullMethod.truncated).toBe(false);
      expect(fullMethod.content).toContain("3. 不可逆代价");

      // Verify canvas parsing
      const canvasDocSummary = tree.docs.find((d) => d.format === "canvas")!;
      expect(canvasDocSummary.docKind).toBe("note");
      const fullCanvas = store.readDoc(canvasDocSummary.docId);
      expect(fullCanvas.content).toContain("重大背叛触发");

      // Verify GB18030 TXT + Traditional Chinese query ("龍淵劍" -> "龙渊剑")
      const gbSearch = store.search("龍淵劍");
      expect(gbSearch.hits.length).toBeGreaterThan(0);
      expect(gbSearch.hits[0].snippet).toContain("龙渊剑");

      // Verify note ranks above long_work when both contain "冲突升级"
      const prioritySearch = store.search("冲突升级");
      expect(prioritySearch.hits.length).toBeGreaterThanOrEqual(2);
      expect(prioritySearch.hits[0].docKind).toBe("note");
      expect(prioritySearch.hits[0].title).toBe("冲突升级法则");

      // Verify long_work paginated readRange
      const longSummary = tree.docs.find((d) => d.title === "超长参考原著")!;
      expect(longSummary.docKind).toBe("long_work");
      const range1 = store.readRange(longSummary.docId, 10, 14, 2, 2);
      expect(range1.startOrdinal).toBe(8);
      expect(range1.endOrdinal).toBe(16);
      expect(range1.hasMoreBefore).toBe(true);
      expect(range1.hasMoreAfter).toBe(true);

      // Verify ZERO-INTRUSION guarantee on external KB folder
      const afterSnap = snapshotFolderTree(kbRoot);
      expect(afterSnap).toEqual(beforeSnap);
    } finally {
      store.close();
    }
  });

  it("supports incremental sync (skip unchanged, reindex modified, purge deleted)", async () => {
    const kbRoot = makeTempDir("ns-kb-inc-");
    const appDir = makeTempDir("ns-kb-inc-db-");
    const noteA = join(kbRoot, "卡片A.md");
    const noteB = join(kbRoot, "卡片B.md");
    writeFileSync(noteA, "# 卡片A\n初始内容：伏笔回收技巧。", "utf8");
    writeFileSync(noteB, "# 卡片B\n待删除条目：旧版设定。", "utf8");

    const store = new KnowledgeBaseStore({
      dbPath: join(appDir, "kb.sqlite"),
      enableWatch: false
    });
    try {
      const mount = await store.addMount({ rootPath: kbRoot, enabledByDefault: true });
      expect(mount.docCount).toBe(2);

      // Touch mtime without modifying content -> sha256 match keeps doc valid
      const st = statSync(noteA);
      utimesSync(noteA, new Date(st.atimeMs + 5000), new Date(st.mtimeMs + 5000));
      await store.syncMount(mount.id);
      expect(store.search("伏笔回收").hits[0].title).toBe("卡片A");

      // Modify content of noteA and delete noteB
      writeFileSync(noteA, "# 卡片A\n更新内容：双线交织与高潮迭起。", "utf8");
      utimesSync(noteA, new Date(Date.now() + 10_000), new Date(Date.now() + 10_000));
      unlinkSync(noteB);

      const synced = await store.syncMount(mount.id);
      expect(synced.docCount).toBe(1);
      expect(store.search("双线交织").hits.length).toBe(1);
      expect(store.search("旧版设定").hits.length).toBe(0);
    } finally {
      store.close();
    }
  });

  it("enforces per-book mount scopes, KB-first retriever budgets, assistant prompt injection, and all 4 kb_* tools", async () => {
    const kbCraft = makeTempDir("ns-kb-craft-");
    const kbGenre = makeTempDir("ns-kb-genre-");
    const appDir = makeTempDir("ns-kb-scope-db-");

    for (let i = 1; i <= 8; i++) {
      writeFileSync(
        join(kbCraft, `技法${i}.md`),
        `# 节奏技法${i}\n当写到高潮或悬念转折时，第${i}招强调短句加速与感官聚焦。\n${"细节阐述。".repeat(80)}`,
        "utf8"
      );
    }
    writeFileSync(join(kbGenre, "赛博术语.md"), "# 赛博术语\n神经义体与脑机接口过载机制。", "utf8");

    const store = new KnowledgeBaseStore({
      dbPath: join(appDir, "kb.sqlite"),
      enableWatch: false
    });
    const bookA = join(appDir, "BookA");
    const bookB = join(appDir, "BookB");
    mkdirSync(bookA, { recursive: true });
    mkdirSync(bookB, { recursive: true });

    try {
      const mCraft = await store.addMount({ rootPath: kbCraft, name: "通用技法库", enabledByDefault: true });
      const mGenre = await store.addMount({ rootPath: kbGenre, name: "科幻专项库", enabledByDefault: false });

      // Enable genre mount only for BookA
      store.updateMountScope({ mountId: mGenre.id, bookKey: bookA, bookEnabled: true });
      expect(store.search("脑机接口", { bookKey: bookA }).hits.length).toBe(1);
      expect(store.search("脑机接口", { bookKey: bookB }).hits.length).toBe(0);

      // Layer 1 & Layer 2 budget assertions
      const dirMap = buildKbDirectoryMapPrompt(store, bookA, 1500);
      expect(dirMap.length).toBeGreaterThan(20);
      expect(dirMap.length).toBeLessThanOrEqual(1500);
      expect(dirMap).toContain("通用技法库");
      expect(dirMap).toContain("科幻专项库");

      const retrieval = retrieveKbPriorityContext(store, "高潮悬念转折与脑机接口描写", {
        bookKey: bookA,
        maxChars: 4500
      });
      expect(retrieval.contextBlock.length).toBeGreaterThan(50);
      expect(retrieval.contextBlock.length).toBeLessThanOrEqual(4500);
      expect(retrieval.contextBlock).toContain('<kb_priority_hints data_only="true"');
      expect(retrieval.citations.length).toBeGreaterThan(0);
      expect(retrieval.citations[0].source).toBe("auto_retrieved");

      // Verify Assistant System Prompt keeps ONLY static policy rules (never raw external doc/mount titles)
      const sysPrompt = buildBookSystemPrompt({
        bookTitle: "霓虹深渊",
        adapter: null,
        enabledSkills: [],
        hasActiveKb: true,
        kbPriorityEnabled: true
      });
      expect(sysPrompt).toContain("【本地知识库优先输出准则】");
      expect(sysPrompt).toContain("kb_read_doc");
      expect(sysPrompt).toContain("data_only");
      expect(sysPrompt).not.toContain("科幻专项库");

      // Dynamic directory map & hints go into user turn inside explicit data fences
      const turnPrompt = buildUserTurnPrompt(
        null,
        { text: "帮我设计这一章的高潮转折", kbPriorityEnabled: true },
        retrieval.contextBlock,
        dirMap
      );
      expect(turnPrompt).toContain('<kb_directory_map data_only="true"');
      expect(turnPrompt).toContain('<kb_priority_hints data_only="true"');

      // Verify Alt+Shift+E craft card payload preserves full craft card alongside book materials
      const expPayload = buildExpansionPayload({
        requestId: "req-1",
        chapterTitle: "第一章",
        chapterText: "林默站在雨夜街头。(AI: 展开冲突)",
        from: 10,
        to: 19,
        prompt: "展开冲突",
        useMaterials: true,
        cleanBefore: "林默站在雨夜街头。",
        cleanAfter: "",
        materials: [
          { type: "写作技巧卡", title: "节奏技法1 (通用技法库)", text: "短句加速与感官聚焦完整方法论".repeat(30) }
        ]
      });
      expect(expPayload.userJson).toContain("写作技巧卡");

      // Verify all 4 kb_* tools via executeBookMcpTool, Pi tools wrapper, and McpHttpServer
      expect(BOOK_MCP_TOOLS.map((t) => t.name)).toEqual(
        expect.arrayContaining(["kb_list_tree", "kb_search", "kb_read_doc", "kb_read_range"])
      );
      const piTools = buildSandboxedBookAgentTools({ adapter: null, kbProvider: store, kbBookKey: bookA });
      expect(piTools.map((t) => t.name)).toEqual(
        expect.arrayContaining(["kb_list_tree", "kb_search", "kb_read_doc", "kb_read_range"])
      );

      const accessed: string[] = [];
      const toolCtx = {
        adapter: null,
        kbProvider: store,
        kbBookKey: bookA,
        onKbCitation: (c: { docId: string }) => accessed.push(c.docId)
      };

      const treeToolRes = (await executeBookMcpTool(toolCtx, "kb_list_tree", {
        mountId: mCraft.id,
        docKind: "note"
      })) as { docs: Array<{ docId: string }> };
      expect(treeToolRes.docs.length).toBe(8);

      const searchToolRes = (await executeBookMcpTool(toolCtx, "kb_search", {
        query: "脑机接口"
      })) as { hits: Array<{ docId: string }> };
      expect(searchToolRes.hits.length).toBe(1);

      const targetDocId = searchToolRes.hits[0].docId;
      const readDocRes = (await executeBookMcpTool(toolCtx, "kb_read_doc", {
        docId: targetDocId
      })) as { content: string };
      expect(readDocRes.content).toContain("神经义体");
      expect(accessed).toContain(targetDocId);

      const readRangeRes = (await executeBookMcpTool(toolCtx, "kb_read_range", {
        docId: targetDocId,
        startIdx: 1,
        endIdx: 2
      })) as { paragraphs: Array<{ text: string }> };
      expect(readRangeRes.paragraphs.length).toBeGreaterThan(0);

      // Verify McpHttpServer exposes the 4 kb_* tools
      const mcpServer = new McpHttpServer({ getContext: () => toolCtx });
      const started = await mcpServer.start();
      try {
        const listResp = await fetch(started.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${started.token}`
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
        });
        const listJson = (await listResp.json()) as {
          result: { tools: Array<{ name: string }> };
        };
        const names = listJson.result.tools.map((t) => t.name);
        expect(names).toEqual(
          expect.arrayContaining(["kb_list_tree", "kb_search", "kb_read_doc", "kb_read_range"])
        );
      } finally {
        await mcpServer.close();
      }
    } finally {
      store.close();
    }
  });

  it("blocks explicit mountId / docId per-book scope bypasses and strips mount admin metadata from agent tools (H1)", async () => {
    const kbAllowed = makeTempDir("ns-kb-h1-a-");
    const kbSecret = makeTempDir("ns-kb-h1-b-");
    const workspaceRoot = makeTempDir("ns-kb-h1-ws-");
    const outsideBook = makeTempDir("ns-kb-h1-out-");
    const bookA = join(workspaceRoot, "BookA");
    const bookB = join(workspaceRoot, "BookB");
    mkdirSync(bookA, { recursive: true });
    mkdirSync(bookB, { recursive: true });

    writeFileSync(join(kbAllowed, "公开技法.md"), "# 公开技法\n正常可用内容。", "utf8");
    writeFileSync(join(kbSecret, "专属大纲.md"), "# 专属大纲\n仅限作品A可见的机密线索。", "utf8");

    const store = new KnowledgeBaseStore({
      dbPath: join(workspaceRoot, "kb.sqlite"),
      enableWatch: false
    });
    try {
      const mAllowed = await store.addMount({ rootPath: kbAllowed, name: "公共库", enabledByDefault: true });
      const mSecret = await store.addMount({ rootPath: kbSecret, name: "A专属库", enabledByDefault: false });
      store.updateMountScope({ mountId: mSecret.id, bookKey: bookA, bookEnabled: true });

      const secretDoc = store.listTree({ bookKey: bookA, mountId: mSecret.id }).docs[0];
      expect(secretDoc).toBeTruthy();

      // Store boundary: BookB cannot enumerate, search, readDoc, or readRange from mSecret even by explicit ID
      expect(store.listTree({ bookKey: bookB, mountId: mSecret.id }).docs).toEqual([]);
      expect(store.search("机密线索", { bookKey: bookB, mountId: mSecret.id }).hits).toEqual([]);
      expect(() => store.readDoc(secretDoc.docId, { bookKey: bookB, enforceBookScope: true })).toThrow(/未启用/);
      expect(() =>
        store.readRange(secretDoc.docId, 1, 2, 0, 0, { bookKey: bookB, enforceBookScope: true })
      ).toThrow(/未启用/);

      // Agent tools: kb_list_tree strips disabled mounts and host rootPath/bookScopes metadata
      const toolCtxB = { adapter: null, kbProvider: store, kbBookKey: bookB };
      const agentTree = (await executeBookMcpTool(toolCtxB, "kb_list_tree", {})) as {
        mounts: Array<Record<string, unknown>>;
        docs: Array<{ mountId: string }>;
      };
      expect(agentTree.mounts.map((m) => m.id)).toEqual([mAllowed.id]);
      expect(agentTree.mounts[0].rootPath).toBeUndefined();
      expect(agentTree.mounts[0].bookScopes).toBeUndefined();

      // Negative tool tests for all 4 kb_* tools on BookB targeting mSecret / secretDoc
      const bypassTree = (await executeBookMcpTool(toolCtxB, "kb_list_tree", {
        mountId: mSecret.id
      })) as { docs: unknown[] };
      expect(bypassTree.docs).toEqual([]);

      const bypassSearch = (await executeBookMcpTool(toolCtxB, "kb_search", {
        query: "机密线索",
        mountId: mSecret.id
      })) as { hits: unknown[] };
      expect(bypassSearch.hits).toEqual([]);

      await expect(
        executeBookMcpTool(toolCtxB, "kb_read_doc", { docId: secretDoc.docId })
      ).rejects.toThrow(/未启用/);
      await expect(
        executeBookMcpTool(toolCtxB, "kb_read_range", { docId: secretDoc.docId, startIdx: 1, endIdx: 2 })
      ).rejects.toThrow(/未启用/);

      // IPC bookKey authorization blocks cross-workspace bookRoot spoofing
      expect(resolveAuthorizedKbBookKey(() => workspaceRoot, bookA)).toBeTruthy();
      expect(() => resolveAuthorizedKbBookKey(() => workspaceRoot, outsideBook)).toThrow(/越界/);
      expect(() => resolveAuthorizedKbBookKey(() => null, bookA)).toThrow(/工作区/);
    } finally {
      await store.dispose();
    }
  });

  it("handles multi-volume TXT (M3), literal folder wildcards (L1), bounded reads/canvas (H5), and DOCX edge cases (L2)", async () => {
    const kbRoot = makeTempDir("ns-kb-m3-");
    const appDir = makeTempDir("ns-kb-m3-db-");

    // 1. Multi-volume TXT that previously caused duplicate (doc_id, ordinal) PK rollback
    const multiVolTxt = [
      "第一卷 苍穹初开",
      "第一章 剑起青萍",
      "卷一段落甲：剑光如雪照彻古道。",
      "卷一段落乙：少年回望山门。",
      "第二卷 沧海横流",
      "第一章 潮涌东溟",
      "卷二段落甲：东海巨浪拍碎礁石。",
      "卷二段落乙：长风破浪直挂云帆。"
    ].join("\n");
    writeFileSync(join(kbRoot, "双卷长篇.txt"), multiVolTxt, "utf8");

    // 2. Sibling folders with literal SQLite LIKE wildcard chars (`%` and `_`)
    mkdirSync(join(kbRoot, "100%_技巧"), { recursive: true });
    mkdirSync(join(kbRoot, "100XX_技巧"), { recursive: true });
    writeFileSync(join(kbRoot, "100%_技巧", "真技巧.md"), "# 真技巧\n精准节奏控制与100%实战。", "utf8");
    writeFileSync(join(kbRoot, "100XX_技巧", "干扰项.md"), "# 干扰项\n精准节奏控制与干扰内容。", "utf8");

    // 3. Long document with oversized first paragraph to verify strict preview & range caps
    const hugeSinglePara = `第一卷 巨段\n第一章 巨段\n${"长".repeat(30_000)}\n第二段内容正常结束。`;
    writeFileSync(join(kbRoot, "巨段原著.txt"), hugeSinglePara, "utf8");

    // 4. Canvas with excessive repeated edges to verify output cap
    const bigText = "节点内容片段".repeat(200);
    const canvasNodes = [
      { id: "n1", type: "text", x: 0, y: 0, width: 200, height: 100, text: bigText },
      { id: "n2", type: "text", x: 300, y: 0, width: 200, height: 100, text: bigText }
    ];
    const canvasEdges = Array.from({ length: 1500 }, (_, i) => ({
      id: `e${i}`,
      fromNode: "n1",
      toNode: "n2",
      label: `关联边_${i}_${"很长标签".repeat(40)}`
    }));
    writeFileSync(
      join(kbRoot, "巨型白板.canvas"),
      JSON.stringify({ nodes: canvasNodes, edges: canvasEdges }),
      "utf8"
    );

    const store = new KnowledgeBaseStore({
      dbPath: join(appDir, "kb.sqlite"),
      enableWatch: false
    });
    try {
      const mount = await store.addMount({
        rootPath: kbRoot,
        name: "边界测试库",
        enabledByDefault: true
      });
      expect(mount.docCount).toBe(5);

      // M3: multi-volume TXT indexed completely with contiguous ordinals across volumes
      const multiDoc = store.listTree().docs.find((d) => d.title === "双卷长篇")!;
      expect(multiDoc).toBeTruthy();
      expect(multiDoc.paragraphCount).toBe(6);
      const crossRange = store.readRange(multiDoc.docId, 2, 5, 0, 0);
      expect(crossRange.paragraphs.map((p) => p.ordinal)).toEqual([2, 3, 4, 5]);
      expect(crossRange.paragraphs.map((p) => p.text).join("\n")).toContain("卷一段落乙");
      expect(crossRange.paragraphs.map((p) => p.text).join("\n")).toContain("卷二段落甲");

      // L1: literal `%` and `_` in folderPrefix never leak sibling `100XX_技巧`
      const pctTree = store.listTree({ folderPrefix: "100%_技巧" });
      expect(pctTree.docs.map((d) => d.title)).toEqual(["真技巧"]);
      const pctSearch = store.search("精准节奏", { folderPrefix: "100%_技巧" });
      expect(pctSearch.hits.map((h) => h.title)).toEqual(["真技巧"]);

      // H5: readDoc caps even an oversized single first paragraph; readRange bounds span & chars
      const hugeDoc = store.listTree().docs.find((d) => d.title === "巨段原著")!;
      const preview = store.readDoc(hugeDoc.docId, { maxLongPreviewChars: 1200 });
      expect(preview.truncated).toBe(true);
      expect(preview.content.length).toBeLessThanOrEqual(1300);

      const boundedRange = store.readRange(hugeDoc.docId, 1, 999999, 0, 0, { maxChars: 1000 });
      expect(boundedRange.paragraphs.length).toBeGreaterThan(0);
      expect(boundedRange.paragraphs[0].text.length).toBeLessThanOrEqual(1005);

      // H5: Canvas output strictly bounded
      const canvasDoc = store.listTree().docs.find((d) => d.title === "巨型白板")!;
      expect(canvasDoc.charCount).toBeLessThanOrEqual(180_000);
    } finally {
      await store.dispose();
    }

    // L2: DOCX out-of-range numeric entities, custom ns prefix, self-closing <p/>, DTD rejection & ZIP entry pre-check
    expect(decodeXmlEntities("OK &#99999999; &#xD800; &#x3002;")).toBe("OK   。");

    const nsZip = new JSZip();
    nsZip.file(
      "word/document.xml",
      `<?xml version="1.0" encoding="UTF-8"?>
<ns0:document xmlns:ns0="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <ns0:body>
    <ns0:p ns0:rsidR="001"/>
    <ns0:p><ns0:pPr><ns0:pStyle ns0:val="Heading1"/></ns0:pPr><ns0:r><ns0:t>自定义前缀标题&#99999999;</ns0:t></ns0:r></ns0:p>
    <ns0:p><ns0:r><ns0:t>正文段落内容正常提取。</ns0:t></ns0:r></ns0:p>
  </ns0:body>
</ns0:document>`
    );
    const nsBuf = await nsZip.generateAsync({ type: "nodebuffer" });
    const parsedNs = await parseDocxBuffer(nsBuf, "fallback");
    expect(parsedNs.title).toBe("自定义前缀标题");
    expect(parsedNs.fullText).toContain("正文段落内容正常提取。");

    const dtdZip = new JSZip();
    dtdZip.file(
      "word/document.xml",
      `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe "bad">]><w:document><w:body><w:p><w:r><w:t>&xxe;</w:t></w:r></w:p></w:body></w:document>`
    );
    const dtdBuf = await dtdZip.generateAsync({ type: "nodebuffer" });
    await expect(parseDocxBuffer(dtdBuf, "dtd")).rejects.toThrow(/DTD/);

    const manyZip = new JSZip();
    for (let i = 0; i < 12; i++) manyZip.file(`f${i}.txt`, "x");
    const manyBuf = await manyZip.generateAsync({ type: "nodebuffer" });
    expect(() => assertZipEntryCountWithinLimit(manyBuf, 5, "TEST")).toThrow(/上限/);
  });

  it("prevents orphan rows on concurrent removeMount (H4), isolates onChanged errors (M4), detects pinned root swaps (H2), and preserves citations on /compact (M5)", async () => {
    const kbRoot = makeTempDir("ns-kb-race-");
    const swapTarget = makeTempDir("ns-kb-swap-");
    const appDir = makeTempDir("ns-kb-race-db-");
    for (let i = 0; i < 20; i++) {
      writeFileSync(join(kbRoot, `note_${i}.md`), `# 笔记${i}\n内容片段 ${i}`, "utf8");
    }
    writeFileSync(join(swapTarget, "hijacked.md"), "# 劫持内容\n绝不应被索引。", "utf8");

    let throwOnChanged = false;
    const dbPath = join(appDir, "kb.sqlite");
    const store = new KnowledgeBaseStore({
      dbPath,
      enableWatch: false,
      onChanged: () => {
        if (throwOnChanged) throw new Error("observer boom");
      }
    });

    try {
      const mount = await store.addMount({ rootPath: kbRoot, name: "并发库" }, { syncNow: false });
      const syncPromise = store.syncMount(mount.id);
      throwOnChanged = true;
      const removed = await store.removeMount(mount.id);
      await syncPromise;
      expect(removed).toBe(true);

      // Verify ZERO orphan rows remain in any table
      const inspectDb = new DatabaseSync(dbPath);
      try {
        const counts = {
          mounts: (inspectDb.prepare("SELECT count(*) AS c FROM kb_mounts").get() as { c: number }).c,
          docs: (inspectDb.prepare("SELECT count(*) AS c FROM kb_docs").get() as { c: number }).c,
          paras: (inspectDb.prepare("SELECT count(*) AS c FROM kb_paragraphs").get() as { c: number }).c,
          chunks: (inspectDb.prepare("SELECT count(*) AS c FROM kb_chunks").get() as { c: number }).c,
          fts: (inspectDb.prepare("SELECT count(*) AS c FROM kb_fts").get() as { c: number }).c
        };
        expect(counts).toEqual({ mounts: 0, docs: 0, paras: 0, chunks: 0, fts: 0 });
      } finally {
        inspectDb.close();
      }

      // H2: Replacing an approved mount root with a symlink to another folder fails sync instead of indexing target
      throwOnChanged = false;
      const pinnedParent = makeTempDir("ns-kb-pin-");
      const approvedDir = join(pinnedParent, "approved");
      mkdirSync(approvedDir, { recursive: true });
      writeFileSync(join(approvedDir, "legit.md"), "# 合法笔记\n原目录资料。", "utf8");
      const mPinned = await store.addMount({
        rootPath: approvedDir,
        name: "锚定库",
        enabledByDefault: true
      });
      expect(mPinned.docCount).toBe(1);

      let swapped = false;
      try {
        renameSync(approvedDir, join(pinnedParent, "approved_backup"));
        symlinkSync(swapTarget, approvedDir);
        swapped = true;
      } catch {
        // Skip symlink swap assertion if restricted filesystem disallows symlink creation
      }
      if (swapped) {
        const res = await store.syncMount(mPinned.id);
        expect(res.lastError).toMatch(/符号链接|重新挂载|身份/);
        expect(store.search("劫持内容").hits).toEqual([]);
      }
    } finally {
      await store.dispose();
    }

    // M5: /compact preserves KB citation provenance (preferring tool_read)
    const sessionDir = makeTempDir("ns-kb-compact-");
    const sessionStore = new AssistantSessionStore(sessionDir);
    const thread = sessionStore.getActiveThread();
    thread.messages.push(
      { id: "u1", kind: "chat", role: "user", text: "参考知识库帮我设计开篇", createdAt: new Date().toISOString() },
      {
        id: "a1",
        kind: "chat",
        role: "assistant",
        text: "按黄金三章设计如下",
        createdAt: new Date().toISOString(),
        kbCitations: [
          {
            docId: "kbd_1",
            mountId: "kbm_1",
            mountName: "技法库",
            relPath: "黄金三章.md",
            title: "黄金三章",
            docKind: "note",
            snippet: "开篇钩子",
            paragraphStart: 1,
            paragraphEnd: 5,
            source: "tool_read",
            docSha256: "abc123"
          }
        ]
      }
    );
    sessionStore.saveThread(thread);

    const mockEntry = {
      bookKey: "__global__",
      bookId: "__global__",
      bookRoot: null,
      bookTitle: "测试作品",
      adapter: null,
      store: sessionStore,
      mcpServer: null,
      acpClient: null,
      acpSessionId: null,
      acpHarnessId: null,
      acpLaunchFingerprint: null,
      busy: false,
      mutating: false,
      requestId: null,
      activeTurnToken: null,
      activeTurnThreadId: null,
      activeTurnAllowManuscriptWrite: false,
      activeTurnEffectiveSkillIds: [],
      turnController: null,
      activity: "",
      partial: "",
      partialThought: "",
      liveToolSteps: [],
      liveFileChanges: [],
      liveKbCitations: [],
      pendingPermissions: new Map(),
      lastError: null,
      pendingScopeSync: false
    };

    await handleAssistantSlashCommand(
      {
        providerManager: {
          resolveConnection: () => ({
            hasApiKey: false,
            preset: { apiKeyOptional: false }
          })
        } as never,
        skillsManager: { getEnabledSkillIds: () => [] } as never,
        resolveHarness: () => ({ selected: "auto", resolved: "builtin-pi" }),
        createToolContext: () => ({ adapter: null }),
        buildRuntimeState: () => ({} as never),
        closeEntryAcp: async () => {},
        newThread: () => ({} as never),
        emit: () => {},
        recordCheckpoint: () => ({} as never)
      },
      mockEntry,
      "/compact"
    );
    const compacted = sessionStore.getActiveThread();
    expect(compacted.messages.length).toBe(1);
    expect(compacted.messages[0].kind).toBe("compact");
    expect(compacted.messages[0].kbCitations).toHaveLength(1);
    expect(compacted.messages[0].kbCitations?.[0].source).toBe("tool_read");
    expect(compacted.messages[0].kbCitations?.[0].docSha256).toBe("abc123");

    // L3: HeadlessTemplateDriver does not duplicate systemPrompt when {{system}} is used
    const driver = new HeadlessTemplateDriver();
    const echoScript = join(appDir, "echo-args.mjs");
    writeFileSync(echoScript, "console.log(JSON.stringify(process.argv.slice(2)));", "utf8");
    const res = await driver.runChatTurn({
      instance: {
        id: "custom-headless",
        name: "Custom",
        description: "Test headless CLI",
        command: process.execPath,
        commandPath: process.execPath,
        protocol: "headless-cli",
        source: "custom",
        available: true,
        supportsExpansion: true,
        probe: {
          cliId: "custom-headless",
          status: "ready",
          available: true,
          models: []
        },
        customConfig: {
          id: "custom-headless",
          name: "Custom",
          command: process.execPath,
          protocol: "headless-cli",
          customModels: [],
          args: [echoScript, "--sys", "{{system}}", "--prompt", "{{prompt}}"]
        }
      },
      modelId: "__cli_default__",
      systemPrompt: "UNIQUE_SYS_POLICY_MARKER",
      userPrompt: "USER_TURN_WITH_KB_MAP",
      cwd: appDir,
      bookRoot: null,
      mcpUrl: "http://127.0.0.1:1/mcp",
      mcpToken: "tok",
      signal: new AbortController().signal,
      onDelta: () => {},
      onThought: () => {},
      onToolStep: () => {},
      onPermissionRequest: async () => ({ outcome: "cancelled" })
    });
    const passedArgs = JSON.parse(res.text) as string[];
    const sysArg = passedArgs[passedArgs.indexOf("--sys") + 1];
    const promptArg = passedArgs[passedArgs.indexOf("--prompt") + 1];
    expect(sysArg).toBe("UNIQUE_SYS_POLICY_MARKER");
    expect(promptArg).toContain("USER_TURN_WITH_KB_MAP");
    expect(promptArg).not.toContain("UNIQUE_SYS_POLICY_MARKER");
  });
});

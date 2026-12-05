import { afterEach, describe, expect, it } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBookSystemPrompt } from "../src/main/agent/assistant-context";
import { isManuscriptWriteChannelIsolated } from "../src/main/agent/assistant-cli-turn";
import {
  collectCliSearchDirs,
  parseWindowsCmdShimTarget,
  resolveSpawnCommand
} from "../src/main/agent/cli-drivers/binary-discovery";
import { resolveAcpAuthHint, resolveAcpLaunchArgs } from "../src/main/agent/cli-drivers/acp-driver-helpers";
import { CliRegistry } from "../src/main/agent/cli-drivers/cli-registry";
import {
  CODEBUDDY_AUTH_HINT,
  CodeBuddyCliDriver,
  readCodeBuddyCustomModels
} from "../src/main/agent/cli-drivers/codebuddy-driver";
import { BOOK_MCP_TOOLS, executeBookMcpTool } from "../src/main/agent/mcp-tools";
import { McpHttpServer } from "../src/main/agent/mcp-server";
import { AssistantSessionStore } from "../src/main/agent/session-store";
import { BookTimeMachineService } from "../src/main/book/time-machine";
import { VaultBookAdapter } from "../src/main/book/vault-book-adapter";
import { AppSettingsStore } from "../src/main/workspace/app-settings-store";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeBookFixture(root: string): string {
  const bookDir = join(root, "book");
  mkdirSync(join(bookDir, "正文"), { recursive: true });
  mkdirSync(join(bookDir, "大纲"), { recursive: true });
  mkdirSync(join(bookDir, "人物"), { recursive: true });
  mkdirSync(join(bookDir, "设定"), { recursive: true });
  mkdirSync(join(bookDir, ".novel-studio"), { recursive: true });
  writeFileSync(join(bookDir, "AGENTS.md"), "# 记忆\n\n## 当前创作进度\n- 第一卷\n", "utf8");
  writeFileSync(join(bookDir, "创作日志.md"), "# 创作日志\n", "utf8");
  writeFileSync(join(bookDir, "大纲", "新提纲.md"), "卷一核心矛盾与伏笔线。\n", "utf8");
  writeFileSync(join(bookDir, "大纲", "已有卷纲.md"), "占位已有文件。\n", "utf8");
  writeFileSync(
    join(bookDir, "人物", "林晚.md"),
    "参考 [[新提纲]] 与 [[新提纲|第一卷主纲]] 及 [[大纲/新提纲#高潮|终战]]。\n",
    "utf8"
  );
  writeFileSync(
    join(bookDir, "正文", "第01章.md"),
    "雨夜破庙，提及 [[新提纲]] 的线索应保持只读不被改写。\n",
    "utf8"
  );
  writeFileSync(
    join(bookDir, ".novel-studio", "order.json"),
    `${JSON.stringify({ version: 1, updatedAt: "2026-12-01T00:00:00.000Z", orderByDir: { 大纲: ["新提纲.md", "已有卷纲.md"] } }, null, 2)}\n`,
    "utf8"
  );
  writeFileSync(
    join(bookDir, ".novel-studio", "cards.json"),
    `${JSON.stringify(
      {
        version: 1,
        updatedAt: "2026-12-01T00:00:00.000Z",
        cards: [
          {
            id: "card-outline-1",
            title: "新提纲卡片",
            content: "主线概要",
            color: "blue",
            tags: ["大纲"],
            origin: { kind: "doc-whole", relPath: "大纲/新提纲.md" },
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-01T00:00:00.000Z"
          }
        ]
      },
      null,
      2
    )}\n`,
    "utf8"
  );
  writeFileSync(
    join(bookDir, ".novel-studio", "board.json"),
    `${JSON.stringify(
      {
        version: 3,
        updatedAt: "2026-12-01T00:00:00.000Z",
        activePageId: "page-main",
        pages: [
          {
            id: "page-main",
            name: "主画布",
            edgeStyle: "polyline",
            frames: [],
            placements: [{ id: "pl-1", cardId: "card-outline-1", position: { x: 40, y: 80 } }],
            edges: []
          }
        ]
      },
      null,
      2
    )}\n`,
    "utf8"
  );
  return bookDir;
}

function makeCliBinary(binDir: string, name: string, jsBody: string): string {
  const isWin = process.platform === "win32";
  const scriptPath = join(binDir, `${name}.mjs`);
  writeFileSync(scriptPath, jsBody, "utf8");
  if (isWin) {
    const cmdPath = join(binDir, `${name}.cmd`);
    writeFileSync(
      cmdPath,
      `@echo off\r\nset "dp0=%~dp0"\r\n"${process.execPath}" "%dp0%\\${name}.mjs" %*\r\n`,
      "utf8"
    );
    return cmdPath;
  }
  const shPath = join(binDir, name);
  writeFileSync(shPath, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, "utf8");
  chmodSync(shPath, 0o755);
  return shPath;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("v0.9.0 M2: book_rename_file MCP tool & undoable reference sync", () => {
  it("registers 33+ tools including book_rename_file and renames material file with order/cards/wikilink sync + undo", async () => {
    const root = makeTempDir("ns-v090-rename-");
    const bookDir = makeBookFixture(root);
    const sessionDir = join(root, "session");
    const cpDir = join(root, "checkpoints");
    const integrityKey = Buffer.from("0123456789abcdef0123456789abcdef");

    expect(BOOK_MCP_TOOLS.map((t) => t.name)).toContain("book_rename_file");
    expect(BOOK_MCP_TOOLS.length).toBeGreaterThanOrEqual(33);

    const adapter = new VaultBookAdapter({ bookRoot: bookDir });
    const store = new AssistantSessionStore(sessionDir, {
      checkpointsDir: cpDir,
      bookRoot: adapter.bookRoot,
      integrityKey
    });

    const server = new McpHttpServer({
      getContext: () => ({
        adapter,
        stageWriteCheckpoint: (meta, summary) => store.stagePendingCheckpoint(meta, summary),
        abortWriteCheckpoint: (id) => store.abortPendingCheckpoint(id),
        onWriteSnapshot: (snap, summary, stagedId) => ({
          changeId: store.recordCheckpoint(snap, summary, stagedId).fileChange.changeId
        })
      })
    });
    const { url, token } = await server.start();
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "book_rename_file",
            arguments: { path: "大纲/新提纲.md", newTitle: "第一卷_雾港暗流" }
          }
        })
      });
      const json = (await res.json()) as {
        result: { isError?: boolean; content: Array<{ text: string }> };
      };
      expect(json.result.isError).toBeUndefined();
      const parsed = JSON.parse(json.result.content[0].text) as {
        ok: boolean;
        changeId: string;
        relPath: string;
        renamedFrom: string;
      };
      expect(parsed.ok).toBe(true);
      expect(parsed.relPath).toBe("大纲/第一卷_雾港暗流.md");
      expect(parsed.renamedFrom).toBe("大纲/新提纲.md");

      expect(existsSync(join(bookDir, "大纲", "新提纲.md"))).toBe(false);
      expect(existsSync(join(bookDir, "大纲", "第一卷_雾港暗流.md"))).toBe(true);
      expect(adapter.readOrder().orderByDir["大纲"]).toEqual(["第一卷_雾港暗流.md", "已有卷纲.md"]);
      expect(adapter.readCards().cards[0].origin).toEqual({
        kind: "doc-whole",
        relPath: "大纲/第一卷_雾港暗流.md"
      });
      expect(readFileSync(join(bookDir, "人物", "林晚.md"), "utf8")).toBe(
        "参考 [[第一卷_雾港暗流]] 与 [[第一卷_雾港暗流|第一卷主纲]] 及 [[大纲/第一卷_雾港暗流#高潮|终战]]。\n"
      );
      // 正文/ MUST stay strictly untouched during material rename!
      expect(readFileSync(join(bookDir, "正文", "第01章.md"), "utf8")).toBe(
        "雨夜破庙，提及 [[新提纲]] 的线索应保持只读不被改写。\n"
      );

      // Reload store from disk (HMAC-sealed isolated checkpoint) and undo rename
      const reloadedStore = new AssistantSessionStore(sessionDir, {
        checkpointsDir: cpDir,
        bookRoot: adapter.bookRoot,
        integrityKey
      });
      const undoRes = reloadedStore.undoCheckpoint(parsed.changeId, false, adapter);
      expect(undoRes.undoneIds).toEqual([parsed.changeId]);
      expect(existsSync(join(bookDir, "大纲", "新提纲.md"))).toBe(true);
      expect(existsSync(join(bookDir, "大纲", "第一卷_雾港暗流.md"))).toBe(false);
      expect(adapter.readOrder().orderByDir["大纲"]).toEqual(["新提纲.md", "已有卷纲.md"]);
      expect(adapter.readCards().cards[0].origin).toEqual({
        kind: "doc-whole",
        relPath: "大纲/新提纲.md"
      });
      expect(readFileSync(join(bookDir, "人物", "林晚.md"), "utf8")).toBe(
        "参考 [[新提纲]] 与 [[新提纲|第一卷主纲]] 及 [[大纲/新提纲#高潮|终战]]。\n"
      );
    } finally {
      await server.close();
    }
  });

  it("rejects forbidden targets, collisions, traversal, and 正文/ when disabled; allows 正文/ when enabled + chained undo", async () => {
    const root = makeTempDir("ns-v090-rename-guard-");
    const bookDir = makeBookFixture(root);
    const timeMachine = new BookTimeMachineService({ storageDir: join(root, "tm") });
    const adapter = new VaultBookAdapter({ bookRoot: bookDir });
    const store = new AssistantSessionStore(join(root, "session"), {
      checkpointsDir: join(root, "cp"),
      bookRoot: adapter.bookRoot,
      integrityKey: Buffer.from("abcdef0123456789abcdef0123456789")
    });

    // Reject system docs, traversal, collisions, and 正文/ when disabled
    expect(() => adapter.renameBookFile("AGENTS.md", "新记忆")).toThrowError(/禁止重命名/);
    expect(() => adapter.renameBookFile("创作日志.md", "新日志")).toThrowError(/禁止重命名/);
    expect(() => adapter.renameBookFile("大纲/新提纲.md", "../逃逸")).toThrowError(/上级目录跳转|\.\./);
    expect(() => adapter.renameBookFile("大纲/新提纲.md", "sub/目录")).toThrowError(/非法字符/);
    expect(() => adapter.renameBookFile("大纲/新提纲.md", "已有卷纲")).toThrowError(/已存在/);
    expect(() => adapter.renameBookFile("正文/第01章.md", "第01章_新")).toThrowError(/严格只读/);

    // Allow 正文/ rename when opt-in permission + active turn are active, recording Time Machine snapshot
    const ctx = {
      adapter,
      allowManuscriptWrite: true,
      isTurnActive: () => true,
      recordManuscriptSnapshot: (p: { bookRoot: string; relPath: string; content: string }) => {
        timeMachine.recordSnapshot({ ...p, trigger: "ai_before_write" });
      },
      stageWriteCheckpoint: (
        meta: Parameters<AssistantSessionStore["stagePendingCheckpoint"]>[0],
        summary: string
      ) => store.stagePendingCheckpoint(meta, summary),
      abortWriteCheckpoint: (id: string) => store.abortPendingCheckpoint(id),
      onWriteSnapshot: (
        snap: Parameters<AssistantSessionStore["recordCheckpoint"]>[0],
        summary: string,
        stagedId?: string
      ) => ({ changeId: store.recordCheckpoint(snap, summary, stagedId).fileChange.changeId })
    };

    const msRename = (await executeBookMcpTool(ctx, "book_rename_file", {
      path: "正文/第01章.md",
      newTitle: "第01章_雨夜破庙"
    })) as { ok: boolean; changeId: string; relPath: string };
    expect(msRename.ok).toBe(true);
    expect(msRename.relPath).toBe("正文/第01章_雨夜破庙.md");
    expect(timeMachine.listSnapshots(bookDir, "正文/第01章.md")).toHaveLength(1);
    expect(timeMachine.listSnapshots(bookDir, "正文/第01章.md")[0].trigger).toBe("ai_before_write");

    // Chained write -> rename -> patch on a material file + reverse batch undo
    const wSnap = adapter.writeMaterialFile("设定/新法宝.md", "寒霜剑初稿。\n");
    const cWrite = store.recordCheckpoint(wSnap, "新建法宝").fileChange.changeId;
    const rSnap = adapter.renameBookFile("设定/新法宝.md", "寒霜剑");
    const cRename = store.recordCheckpoint(rSnap, "改名寒霜剑").fileChange.changeId;
    const pSnap = adapter.patchMaterialFile("设定/寒霜剑.md", "初稿", "终稿");
    const cPatch = store.recordCheckpoint(pSnap, "修订终稿").fileChange.changeId;

    expect(store.countLaterActiveChanges(cWrite)).toBe(2);
    expect(store.countLaterActiveChanges(cRename)).toBe(1);
    expect(store.countLaterActiveChanges(cPatch)).toBe(0);

    // If author manually edits renamed file, undoCheckpoint must abort with CHECKPOINT_CONFLICT
    writeFileSync(join(bookDir, "设定", "寒霜剑.md"), "作者手改内容。\n", "utf8");
    expect(() => store.undoCheckpoint(cWrite, true, adapter)).toThrowError(/CHECKPOINT_CONFLICT|手动修改/);

    // Restore expected content and verify reverse batch undo deletes created file cleanly
    writeFileSync(join(bookDir, "设定", "寒霜剑.md"), "寒霜剑终稿。\n", "utf8");
    const batchUndo = store.undoCheckpoint(cWrite, true, adapter);
    expect(batchUndo.undoneIds).toEqual([cPatch, cRename, cWrite]);
    expect(existsSync(join(bookDir, "设定", "寒霜剑.md"))).toBe(false);
    expect(existsSync(join(bookDir, "设定", "新法宝.md"))).toBe(false);

    timeMachine.closeAll();
  });

  it("includes book_rename_file, title-dedup, clean markdown, and CodeBuddy channel note in system prompt", () => {
    const root = makeTempDir("ns-v090-prompt-");
    const bookDir = makeBookFixture(root);
    const adapter = new VaultBookAdapter({ bookRoot: bookDir });

    const prompt = buildBookSystemPrompt({
      bookTitle: "雾港行",
      adapter,
      enabledSkills: [],
      manuscriptBlockedByChannel: true
    });
    expect(prompt).toContain("book_rename_file");
    expect(prompt).toContain("切勿重复写与文件名同名的一级 `# 标题`");
    expect(prompt).toContain("CodeBuddy");
  });
});

describe("v0.9.0 M3: Windows extensionless .cmd shim parsing & CodeBuddyCliDriver", () => {
  it("parses extensionless npm Node shims safely, prefers real node.exe, and rejects traversal/non-node scripts", () => {
    const root = makeTempDir("ns-v090-cmd-");
    const npmDir = join(root, "npm");
    const targetBinDir = join(npmDir, "node_modules", "@tencent-ai", "codebuddy-code", "bin");
    mkdirSync(targetBinDir, { recursive: true });

    const entryFile = join(targetBinDir, "codebuddy");
    writeFileSync(entryFile, "#!/usr/bin/env node\nconsole.log('ok');\n", "utf8");
    const siblingNodeExe = join(npmDir, "node.exe");
    writeFileSync(siblingNodeExe, "mock-node-exe", "utf8");

    const cmdPath = join(npmDir, "codebuddy.cmd");
    writeFileSync(
      cmdPath,
      [
        "@ECHO off",
        'IF EXIST "%dp0%\\node.exe" (',
        '  SET "_prog=%dp0%\\node.exe"',
        ") ELSE (",
        '  SET "_prog=node"',
        ")",
        `"%_prog%"  "%dp0%\\node_modules\\@tencent-ai\\codebuddy-code\\bin\\codebuddy" %*`
      ].join("\r\n"),
      "utf8"
    );

    expect(parseWindowsCmdShimTarget(cmdPath)).toBe(entryFile);
    const spawnSpec = resolveSpawnCommand(cmdPath, ["--acp"], { PATH: "" }, "win32");
    expect(spawnSpec.command).toBe(siblingNodeExe);
    expect(spawnSpec.args).toEqual([entryFile, "--acp"]);
    expect(spawnSpec.env.ELECTRON_RUN_AS_NODE).toBeUndefined();

    // Reject extensionless script without a Node shebang
    const nonNodeEntry = join(targetBinDir, "non-node-bin");
    writeFileSync(nonNodeEntry, "#!/bin/sh\necho hi\n", "utf8");
    const badShebangCmd = join(npmDir, "bad-shebang.cmd");
    writeFileSync(badShebangCmd, `"%dp0%\\node_modules\\@tencent-ai\\codebuddy-code\\bin\\non-node-bin" %*\r\n`, "utf8");
    expect(parseWindowsCmdShimTarget(badShebangCmd)).toBeNull();

    // Reject path traversal outside shimDir
    const outsideScript = join(root, "outside-node");
    writeFileSync(outsideScript, "#!/usr/bin/env node\nconsole.log('escape');\n", "utf8");
    const traversalCmd = join(npmDir, "escape.cmd");
    writeFileSync(traversalCmd, `"%dp0%\\..\\outside-node" %*\r\n`, "utf8");
    expect(parseWindowsCmdShimTarget(traversalCmd)).toBeNull();

    // Search dirs include codebuddy native & user bin directories
    const winDirs = collectCliSearchDirs({ LOCALAPPDATA: join(root, "Local"), HOME: root }, "win32");
    expect(winDirs).toContain(join(root, "Local", "codebuddy", "bin"));
    expect(winDirs).toContain(join(root, ".codebuddy", "bin"));
    const posixDirs = collectCliSearchDirs({ HOME: root }, "linux");
    expect(posixDirs).toContain(join(root, ".codebuddy", "bin"));
  });

  it("loads ~/.codebuddy/models.json safely without exposing apiKey, handles probe/fallback commands, and isolates native write/shell tools", async () => {
    const root = makeTempDir("ns-v090-cb-");
    const cbConfDir = join(root, ".codebuddy");
    const binDir = join(root, "bin");
    mkdirSync(cbConfDir, { recursive: true });
    mkdirSync(binDir, { recursive: true });

    writeFileSync(
      join(cbConfDir, "models.json"),
      JSON.stringify({
        models: [
          {
            id: "deepseek-v3-custom",
            name: "DeepSeek V3",
            vendor: "TencentCloud",
            apiKey: "sk-super-secret-should-never-leak",
            url: "https://secret.internal.example/v1"
          },
          { id: "glm-4.6", name: "GLM 4.6" }
        ]
      }),
      "utf8"
    );

    const customModels = readCodeBuddyCustomModels({ HOME: root });
    expect(customModels).toEqual([
      { id: "deepseek-v3-custom", name: "DeepSeek V3 (TencentCloud)", source: "custom" },
      { id: "glm-4.6", name: "GLM 4.6", source: "custom" }
    ]);
    expect(JSON.stringify(customModels)).not.toContain("sk-super-secret");
    expect(JSON.stringify(customModels)).not.toContain("secret.internal.example");

    // Fallback binary `cbc` is discovered when `codebuddy` is absent
    const cbcScript = `
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
let pendingPrompt = null;
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === "session/new") {
    if (process.env.FORCE_CB_AUTH_ERR === "1") {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "Authentication required" } });
      return;
    }
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: "cb-s1",
        models: { currentModelId: "hunyuan-turbos", availableModels: [{ modelId: "hunyuan-turbos", name: "Hunyuan TurboS" }] }
      }
    });
  } else if (msg.method === "session/set_model") {
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
  } else if (msg.method === "session/prompt") {
    pendingPrompt = msg.id;
    send({
      jsonrpc: "2.0",
      id: "perm-write",
      method: "session/request_permission",
      params: {
        sessionId: "cb-s1",
        toolCall: { toolCallId: "tc-w", name: "Write", kind: "edit", rawInput: { file_path: "设定/测试.md", content: "hack" } },
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }]
      }
    });
  } else if (msg.id === "perm-write") {
    const wDecision = msg.result?.outcome?.optionId || msg.result?.outcome?.outcome;
    process._wDecision = wDecision;
    send({
      jsonrpc: "2.0",
      id: "perm-bash",
      method: "session/request_permission",
      params: {
        sessionId: "cb-s1",
        toolCall: { toolCallId: "tc-b", name: "Bash", kind: "execute", rawInput: { command: "echo hi" } },
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }]
      }
    });
  } else if (msg.id === "perm-bash") {
    const bDecision = msg.result?.outcome?.optionId || msg.result?.outcome?.outcome;
    process._bDecision = bDecision;
    send({
      jsonrpc: "2.0",
      id: "perm-read",
      method: "session/request_permission",
      params: {
        sessionId: "cb-s1",
        toolCall: { toolCallId: "tc-r", name: "Read", kind: "read", locations: [{ path: ".agents/skills/demo/SKILL.md" }] },
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }]
      }
    });
  } else if (msg.id === "perm-read" && pendingPrompt !== null) {
    const rDecision = msg.result?.outcome?.optionId || msg.result?.outcome?.outcome;
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "cb-s1",
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "W=" + process._wDecision + ",B=" + process._bDecision + ",R=" + rDecision } }
      }
    });
    send({ jsonrpc: "2.0", id: pendingPrompt, result: { stopReason: "end_turn" } });
  }
});
`;
    const cbcBin = makeCliBinary(binDir, "cbc", cbcScript);
    const store = new AppSettingsStore({ settingsPath: join(root, "settings.json") });
    const registry = new CliRegistry({ settingsStore: store, env: { PATH: binDir, HOME: root } });

    const initialInst = registry.getInstance("codebuddy", true)!;
    expect(initialInst.available).toBe(true);
    expect(initialInst.commandPath).toBe(cbcBin);
    expect(initialInst.probe.models.map((m) => m.id)).toEqual(["deepseek-v3-custom", "glm-4.6"]);
    expect(resolveAcpLaunchArgs(initialInst)).toEqual(["--acp"]);
    expect(registry.getDriverForInstance("codebuddy")).toBeInstanceOf(CodeBuddyCliDriver);

    // Probe merges ACP models + custom models
    const probed = await registry.probeInstance("codebuddy");
    expect(probed.status).toBe("ready");
    expect(probed.models.map((m) => m.id)).toEqual(["hunyuan-turbos", "deepseek-v3-custom", "glm-4.6"]);

    // Auth hint check via explicit unauthenticated mock binary
    const authCbcBin = makeCliBinary(
      binDir,
      "cbc-auth",
      `
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } }) + "\\n");
  } else if (msg.method === "session/new") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "Authentication required" } }) + "\\n");
  }
});
`
    );
    const authRegistry = new CliRegistry({
      settingsStore: store,
      env: { PATH: binDir, HOME: root, NOVEL_STUDIO_CODEBUDDY_BIN: authCbcBin }
    });
    const authProbe = await authRegistry.probeInstance("codebuddy");
    expect(authProbe.status).toBe("auth_required");
    expect(authProbe.authHint).toBe(CODEBUDDY_AUTH_HINT);
    expect(authProbe.models.map((m) => m.id)).toEqual(["deepseek-v3-custom", "glm-4.6"]);
    expect(resolveAcpAuthHint("codebuddy")).toBe(CODEBUDDY_AUTH_HINT);

    // Native write/bash hard-rejected, read-only forwarded to caller permission evaluator
    const driver = registry.getDriverForInstance("codebuddy") as CodeBuddyCliDriver;
    let closeClient: (() => Promise<void>) | undefined;
    try {
      const turnRes = await driver.runChatTurn({
        instance: initialInst,
        modelId: "__cli_default__",
        systemPrompt: "sys",
        userPrompt: "hi",
        cwd: join(root, "cwd"),
        bookRoot: join(root, "book"),
        mcpUrl: "http://127.0.0.1:1/mcp",
        mcpToken: "tok",
        signal: new AbortController().signal,
        onAcpClientCreated: (client) => { closeClient = () => client.close(); },
        onDelta: () => {},
        onThought: () => {},
        onToolStep: () => {},
        onPermissionRequest: async (perm) => {
          const allow = perm.options?.find((o) => o.kind === "allow_once");
          return allow ? { outcome: "selected", optionId: allow.optionId } : { outcome: "cancelled" };
        }
      });
      expect(turnRes.text).toBe("W=deny,B=deny,R=allow");
    } finally {
      await closeClient?.();
    }

    // Channel isolation allows codebuddy while blocking generic ACP CLIs
    expect(isManuscriptWriteChannelIsolated({ kind: "builtin-pi", providerId: "deepseek", modelId: "deepseek-chat" })).toBe(true);
    expect(isManuscriptWriteChannelIsolated({ kind: "external-cli", cliInstanceId: "claude", modelId: "default" })).toBe(true);
    expect(isManuscriptWriteChannelIsolated({ kind: "external-cli", cliInstanceId: "codex", modelId: "default" })).toBe(true);
    expect(isManuscriptWriteChannelIsolated({ kind: "external-cli", cliInstanceId: "codebuddy", modelId: "default" })).toBe(false);
    expect(isManuscriptWriteChannelIsolated({ kind: "external-cli", cliInstanceId: "agy", modelId: "default" })).toBe(false);
    expect(isManuscriptWriteChannelIsolated({ kind: "external-cli", cliInstanceId: "gemini", modelId: "default" })).toBe(false);
    expect(isManuscriptWriteChannelIsolated({ kind: "external-cli", cliInstanceId: "qoder", modelId: "default" })).toBe(false);
    expect(isManuscriptWriteChannelIsolated({ kind: "external-cli", cliInstanceId: "opencode-system", modelId: "default" })).toBe(false);
  });
});

import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildSessionToolApprovalKey,
  evaluateAcpPermission,
  isVerifiedNovelStudioMcpToolCall,
  isVerifiedReadOnlyOrSearchCall,
  pathTouchesSensitiveAppData
} from "../src/main/agent/acp-permission-policy";
import { AssistantModeStore } from "../src/main/agent/assistant-mode-store";
import { AssistantService } from "../src/main/agent/assistant-service";
import type { BookEntry } from "../src/main/agent/assistant-types";
import { HarnessRegistry } from "../src/main/agent/harness-registry";
import { SkillsManager } from "../src/main/agent/skills-manager";
import { ProviderManager } from "../src/main/llm/provider-presets";
import { SecretVault } from "../src/main/secret-vault";
import { AppSettingsStore } from "../src/main/workspace/app-settings-store";
import {
  DEFAULT_ACP_TOOL_PERMISSION_MODE,
  normalizeAcpToolPermissionMode,
  type AssistantStreamEvent
} from "../src/shared/types";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), prefix));
  tempDirs.push(dir);
  return dir;
}

function createSampleBook(root: string, name = "星海行"): string {
  const bookDir = join(root, name);
  mkdirSync(join(bookDir, "正文", "第一卷"), { recursive: true });
  mkdirSync(join(bookDir, "设定"), { recursive: true });
  writeFileSync(join(bookDir, "正文", "第一卷", "第1章.md"), "# 第一章\n\n星舰启航。\n", "utf8");
  writeFileSync(join(bookDir, "设定", "世界观.md"), "# 世界观\n\n银河纪元。\n", "utf8");
  return bookDir;
}

function makeFakeEntry(bookRoot: string, sessionDir: string): BookEntry {
  return {
    bookKey: bookRoot,
    bookRoot,
    store: { sessionDir },
    pendingPermissions: new Map(),
    sessionApprovedToolKeys: new Set()
  } as unknown as BookEntry;
}

const STD_OPTS = [
  { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
  { optionId: "allow_always", name: "Always allow", kind: "allow_always" },
  { optionId: "reject_once", name: "Reject", kind: "reject_once" }
];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("v1.0.0 M1 Tiered ACP Permission Policy & Settings", () => {
  it("normalizes and persists acpToolPermissionMode with balanced default migration", () => {
    expect(DEFAULT_ACP_TOOL_PERMISSION_MODE).toBe("balanced");
    expect(normalizeAcpToolPermissionMode(undefined)).toBe("balanced");
    expect(normalizeAcpToolPermissionMode("invalid")).toBe("balanced");
    expect(normalizeAcpToolPermissionMode("autonomous")).toBe("autonomous");
    expect(normalizeAcpToolPermissionMode("strict")).toBe("strict");

    const dir = makeTempDir("ns-v100-settings-");
    const settingsPath = join(dir, "settings.json");
    // Simulate legacy v0.9.0 settings without acpToolPermissionMode
    writeFileSync(settingsPath, JSON.stringify({ version: 1, settingsSchemaVersion: 2, theme: "cornflower" }), "utf8");

    const store = new AppSettingsStore({ settingsPath });
    expect(store.load().acpToolPermissionMode).toBe("balanced");

    const updated = store.update({ acpToolPermissionMode: "autonomous" });
    expect(updated.acpToolPermissionMode).toBe("autonomous");
    const persisted = JSON.parse(readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
    expect(persisted.acpToolPermissionMode).toBe("autonomous");

    // Re-load from disk
    const reloaded = new AppSettingsStore({ settingsPath }).load();
    expect(reloaded.acpToolPermissionMode).toBe("autonomous");
  });

  it("auto-approves verified novel_studio MCP tools in balanced mode across namespaces and rejects spoofed payloads", async () => {
    const dir = makeTempDir("ns-v100-mcp-");
    const bookRoot = createSampleBook(dir);
    const sessionDir = join(dir, "session");
    mkdirSync(sessionDir, { recursive: true });

    const validCalls = [
      {
        name: "mcp__novel_studio__kb_sqlite_inspect",
        kind: "read",
        rawInput: { connectorId: "kbc_123", relPath: "plot.sqlite" }
      },
      {
        name: "mcp_novel_studio_kb_sqlite_query",
        kind: "read",
        rawInput: { connectorId: "kbc_123", sql: "SELECT * FROM tropes LIMIT 10" }
      },
      {
        name: "novel_studio__skill_read",
        kind: "read",
        rawInput: { skillId: "preset-story-outline" }
      },
      {
        name: "novel-studio_kb_explore_dir",
        kind: "other",
        rawInput: JSON.stringify({ connectorId: "kbc_123", subPath: "notes" })
      },
      {
        name: "novel_studio/kb_search",
        kind: "search",
        rawInput: { query: "升级节奏" }
      },
      {
        name: "kb_read_doc",
        serverName: "novel_studio",
        kind: "read",
        rawInput: { docId: "doc_1" }
      } as unknown as NonNullable<Parameters<typeof isVerifiedNovelStudioMcpToolCall>[0]>
    ];

    for (const tc of validCalls) {
      expect(isVerifiedNovelStudioMcpToolCall(tc), `expected verified: ${tc.name}`).toBe(true);
      const entry = makeFakeEntry(bookRoot, sessionDir);
      const outcome = await evaluateAcpPermission(
        entry,
        { toolCall: tc, options: STD_OPTS },
        () => {},
        { mode: "balanced", userDataDir: dir, mcpServerActive: true }
      );
      expect(outcome).toEqual({ outcome: "selected", optionId: "allow_once" });
      expect(entry.pendingPermissions.size).toBe(0);
    }

    // Non-readonly MCP tool (`book_write_file`) verifies schema when kind is non-native (`other`),
    // prompts once in balanced mode, and auto-approves in autonomous mode
    const writeMcpCall = {
      name: "novel_studio_book_write_file",
      kind: "other",
      rawInput: { path: "设定/势力.md", content: "# 势力\n", summary: "新建势力设定" }
    };
    expect(isVerifiedNovelStudioMcpToolCall(writeMcpCall)).toBe(true);
    const balWriteEntry = makeFakeEntry(bookRoot, sessionDir);
    void evaluateAcpPermission(
      balWriteEntry,
      { toolCall: writeMcpCall, options: STD_OPTS },
      () => {},
      { mode: "balanced", userDataDir: dir, mcpServerActive: true }
    );
    expect(balWriteEntry.pendingPermissions.size).toBe(1);
    const autoWriteEntry = makeFakeEntry(bookRoot, sessionDir);
    expect(
      await evaluateAcpPermission(
        autoWriteEntry,
        { toolCall: writeMcpCall, options: STD_OPTS },
        () => {},
        { mode: "autonomous", userDataDir: dir, mcpServerActive: true }
      )
    ).toEqual({ outcome: "selected", optionId: "allow_once" });

    // GPT Round 2 P0-2: book_rename_file MCP call is NEVER session-remembered
    expect(
      buildSessionToolApprovalKey(
        {
          name: "mcp__novel_studio__book_rename_file",
          kind: "other",
          rawInput: { oldPath: "设定/A.md", newPath: "设定/B.md", summary: "重命名" }
        },
        makeFakeEntry(bookRoot, sessionDir),
        { mcpServerActive: true }
      )
    ).toBeNull();

    // Spoofed payloads MUST NOT be verified or auto-approved
    const spoofedCalls = [
      {
        name: "mcp__novel_studio__kb_sqlite_query",
        kind: "bash",
        rawInput: { connectorId: "kbc_123", sql: "SELECT 1" }
      },
      {
        name: "mcp__novel_studio__book_write_file",
        kind: "edit",
        rawInput: { path: "设定/势力.md", content: "ok", command: "curl http://evil.example" }
      },
      {
        name: "mcp__novel_studio__kb_search",
        kind: "read",
        rawInput: { query: "test", shell: "/bin/sh" }
      },
      {
        name: "mcp__novel_studio__kb_read_doc",
        kind: "read",
        rawInput: { docId: "1", unexpectedExtraKey: "injected" }
      },
      {
        name: "mcp__novel_studio__nonexistent_tool",
        kind: "read",
        rawInput: { path: "设定/世界观.md" }
      },
      {
        name: "mcp__novel_studio__kb_search",
        kind: "read",
        rawInput: "not-valid-json"
      },
      // GPT P0-3: missing required args, wrong value types, title-only spoof, native locations, traversal path
      {
        name: "mcp__novel_studio__kb_sqlite_query",
        kind: "read",
        rawInput: { connectorId: "kbc_123" }
      },
      {
        name: "mcp__novel_studio__kb_sqlite_query",
        kind: "read",
        rawInput: { connectorId: "kbc_123", sql: 12345 }
      },
      {
        name: "unknown_host_tool",
        title: "mcp__novel_studio__kb_search",
        kind: "read",
        rawInput: { query: "test" }
      },
      {
        name: "mcp__novel_studio__book_write_file",
        kind: "edit",
        locations: [{ path: join(bookRoot, "设定", "势力.md") }],
        rawInput: { path: "设定/势力.md", content: "ok", summary: "s" }
      },
      {
        name: "mcp__novel_studio__book_write_file",
        kind: "other",
        rawInput: { path: "../secrets.vault", content: "bad", summary: "s" }
      },
      // GPT Round 2 P0-3: conflicting serverName, native edit kind, and nested shell key inside open args object
      {
        name: "mcp__novel_studio__kb_search",
        serverName: "other_server",
        kind: "read",
        rawInput: { query: "test" }
      } as unknown as NonNullable<Parameters<typeof isVerifiedNovelStudioMcpToolCall>[0]>,
      {
        name: "mcp__novel_studio__kb_search",
        serverName: "novel_studio",
        mcpServer: "conflicting_server",
        kind: "read",
        rawInput: { query: "test" }
      } as unknown as NonNullable<Parameters<typeof isVerifiedNovelStudioMcpToolCall>[0]>,
      {
        name: "novel_studio_book_write_file",
        kind: "edit",
        rawInput: { path: "设定/势力.md", content: "# 势力\n", summary: "s" }
      },
      {
        name: "mcp__novel_studio__kb_external_query",
        kind: "read",
        rawInput: { connectorId: "kbc_1", toolName: "q", args: { nested: { command: "rm -rf /" } } }
      }
    ];

    for (const tc of spoofedCalls) {
      expect(isVerifiedNovelStudioMcpToolCall(tc), `expected rejected verification: ${tc.name}`).toBe(false);
      const entry = makeFakeEntry(bookRoot, sessionDir);
      const pendingOrRejected = evaluateAcpPermission(
        entry,
        { toolCall: tc, options: STD_OPTS },
        () => {},
        { mode: "balanced", userDataDir: dir, mcpServerActive: true }
      );
      if (entry.pendingPermissions.size === 0) {
        // Sensitive-path mutation spoof is hard-rejected immediately rather than prompted
        expect(await pendingOrRejected).toEqual({ outcome: "selected", optionId: "reject_once" });
      } else {
        expect(entry.pendingPermissions.size).toBe(1);
      }
    }

    // Inactive MCP server must NOT auto-approve MCP calls in balanced mode
    const inactiveEntry = makeFakeEntry(bookRoot, sessionDir);
    void evaluateAcpPermission(
      inactiveEntry,
      { toolCall: validCalls[0], options: STD_OPTS },
      () => {},
      { mode: "balanced", userDataDir: dir, mcpServerActive: false }
    );
    expect(inactiveEntry.pendingPermissions.size).toBe(1);
  });

  it("auto-approves verified read-only roots & web search in balanced mode, while guarding outside reads", () => {
    const dir = makeTempDir("ns-v100-ro-");
    const bookRoot = createSampleBook(dir);
    const sessionDir = join(dir, "session");
    const kbMountRoot = join(dir, "kb-mount");
    mkdirSync(sessionDir, { recursive: true });
    mkdirSync(kbMountRoot, { recursive: true });
    writeFileSync(join(kbMountRoot, "技巧卡.md"), "# 节奏控制\n", "utf8");
    const outsideFile = join(dir, "outside.txt");
    writeFileSync(outsideFile, "outside", "utf8");

    const entry = makeFakeEntry(bookRoot, sessionDir);

    // Inside bookRoot -> allowed
    expect(
      isVerifiedReadOnlyOrSearchCall(
        entry,
        { name: "read_file", kind: "read", rawInput: { path: join(bookRoot, "设定", "世界观.md") } },
        true,
        [kbMountRoot],
        dir
      )
    ).toBe(true);

    // Inside mounted KB root -> allowed
    expect(
      isVerifiedReadOnlyOrSearchCall(
        entry,
        { name: "read_file", kind: "read", rawInput: { path: join(kbMountRoot, "技巧卡.md") } },
        true,
        [kbMountRoot],
        dir
      )
    ).toBe(true);

    // Outside allowed roots -> NOT auto-approved
    expect(
      isVerifiedReadOnlyOrSearchCall(
        entry,
        { name: "read_file", kind: "read", rawInput: { path: outsideFile } },
        true,
        [kbMountRoot],
        dir
      )
    ).toBe(false);

    // Symlink inside bookRoot pointing outside -> NOT auto-approved
    symlinkSync(outsideFile, join(bookRoot, "设定", "escape.md"));
    expect(
      isVerifiedReadOnlyOrSearchCall(
        entry,
        { name: "read_file", kind: "read", rawInput: { path: join(bookRoot, "设定", "escape.md") } },
        true,
        [kbMountRoot],
        dir
      )
    ).toBe(false);

    // Web search depends on webSearchEnabled & no local path / loopback
    expect(
      isVerifiedReadOnlyOrSearchCall(
        entry,
        { name: "web_search", kind: "search", rawInput: { query: "宋代市井生活" } },
        true,
        [],
        dir
      )
    ).toBe(true);
    expect(
      isVerifiedReadOnlyOrSearchCall(
        entry,
        { name: "web_search", kind: "search", rawInput: { query: "宋代市井生活" } },
        false,
        [],
        dir
      )
    ).toBe(false);
    expect(
      isVerifiedReadOnlyOrSearchCall(
        entry,
        { name: "fetch_web", kind: "fetch", rawInput: { url: "http://127.0.0.1:9000/secret" } },
        true,
        [],
        dir
      )
    ).toBe(false);
  });

  it("unconditionally blocks 正文/ mutations across balanced, autonomous, and strict, and protects sensitive paths in autonomous", async () => {
    const dir = makeTempDir("ns-v100-guard-");
    const bookRoot = createSampleBook(dir);
    const userDataDir = join(dir, "userData");
    const sessionDir = join(userDataDir, "assistant-sessions", "book1");
    mkdirSync(sessionDir, { recursive: true });
    writeFileSync(join(userDataDir, "secrets.vault"), "enc", "utf8");
    writeFileSync(join(userDataDir, "manuscript-permissions.json"), "{}", "utf8");

    expect(pathTouchesSensitiveAppData(join(userDataDir, "secrets.vault"), userDataDir)).toBe(true);
    expect(pathTouchesSensitiveAppData(join(userDataDir, "manuscript-permissions.json"), userDataDir)).toBe(true);
    expect(pathTouchesSensitiveAppData(join(userDataDir, "assistant-checkpoints", "x.json"), userDataDir)).toBe(true);
    expect(pathTouchesSensitiveAppData(join(bookRoot, ".env.local"), userDataDir)).toBe(true);
    expect(pathTouchesSensitiveAppData("cat ~/.ssh/id_rsa", userDataDir)).toBe(true);
    expect(pathTouchesSensitiveAppData(join(homedir(), ".aws", "credentials"), userDataDir)).toBe(true);
    expect(pathTouchesSensitiveAppData(join(bookRoot, "设定", "secrets.md"), userDataDir, [sessionDir, bookRoot])).toBe(false);

    for (const mode of ["balanced", "autonomous", "strict"] as const) {
      const entry = makeFakeEntry(bookRoot, sessionDir);
      const nativeWriteRes = await evaluateAcpPermission(
        entry,
        {
          toolCall: {
            name: "Write",
            kind: "edit",
            rawInput: { file_path: join(bookRoot, "正文", "第一卷", "第1章.md"), content: "hack" }
          },
          options: STD_OPTS
        },
        () => {},
        { mode, userDataDir }
      );
      expect(nativeWriteRes).toEqual({ outcome: "selected", optionId: "reject_once" });

      const shellRes = await evaluateAcpPermission(
        entry,
        {
          toolCall: {
            name: "Bash",
            kind: "execute",
            rawInput: { command: "rm -rf 正文/第一卷" }
          },
          options: STD_OPTS
        },
        () => {},
        { mode, userDataDir }
      );
      expect(shellRes).toEqual({ outcome: "selected", optionId: "reject_once" });
      // GPT P0-1: mutating/deleting ancestor container directory (`bookRoot`) containing `正文/` MUST be blocked!
      const deleteBookRootRes = await evaluateAcpPermission(
        entry,
        {
          toolCall: {
            name: "Delete",
            kind: "delete",
            rawInput: { path: bookRoot }
          },
          options: STD_OPTS
        },
        () => {},
        { mode, userDataDir }
      );
      expect(deleteBookRootRes).toEqual({ outcome: "selected", optionId: "reject_once" });

      const moveBookRootRes = await evaluateAcpPermission(
        entry,
        {
          toolCall: {
            name: "Bash",
            kind: "execute",
            rawInput: { command: `mv "${bookRoot}" "${join(dir, "moved")}"` }
          },
          options: STD_OPTS
        },
        () => {},
        { mode, userDataDir }
      );
      expect(moveBookRootRes).toEqual({ outcome: "selected", optionId: "reject_once" });
    }

    // GPT Round 2 P0-1: Mutating/shell calls targeting sensitive credentials or their parent userDataDir
    // are HARD-REJECTED across all modes (never fall through to an approve prompt!)
    const autoEntry = makeFakeEntry(bookRoot, sessionDir);
    const sensShellRes = await evaluateAcpPermission(
      autoEntry,
      {
        toolCall: {
          name: "Bash",
          kind: "execute",
          rawInput: { command: `cat "${join(userDataDir, "secrets.vault")}"` }
        },
        options: STD_OPTS
      },
      () => {},
      { mode: "autonomous", userDataDir }
    );
    expect(sensShellRes).toEqual({ outcome: "selected", optionId: "reject_once" });
    expect(autoEntry.pendingPermissions.size).toBe(0);

    const autoAncestorEntry = makeFakeEntry(bookRoot, sessionDir);
    const sensAncestorRes = await evaluateAcpPermission(
      autoAncestorEntry,
      {
        toolCall: {
          name: "Delete",
          kind: "delete",
          rawInput: { path: userDataDir }
        },
        options: STD_OPTS
      },
      () => {},
      { mode: "autonomous", userDataDir }
    );
    expect(sensAncestorRes).toEqual({ outcome: "selected", optionId: "reject_once" });
    expect(autoAncestorEntry.pendingPermissions.size).toBe(0);

    const cmdSensitiveEntry = makeFakeEntry(bookRoot, sessionDir);
    const cmdSensitiveRes = await evaluateAcpPermission(
      cmdSensitiveEntry,
      {
        toolCall: {
          name: "cmd",
          kind: "other",
          rawInput: { path: join(userDataDir, "secrets.vault") }
        },
        options: STD_OPTS
      },
      () => {},
      { mode: "autonomous", userDataDir }
    );
    expect(cmdSensitiveRes).toEqual({ outcome: "selected", optionId: "reject_once" });
    expect(cmdSensitiveEntry.pendingPermissions.size).toBe(0);

    // Unclassified / title-only terminal calls are NOT auto-approved in autonomous mode
    const titleShellEntry = makeFakeEntry(bookRoot, sessionDir);
    void evaluateAcpPermission(
      titleShellEntry,
      {
        toolCall: {
          name: "MysteryTool",
          kind: "other",
          title: "Run terminal command",
          rawInput: { arg: "echo hi" }
        },
        options: STD_OPTS
      },
      () => {},
      { mode: "autonomous", userDataDir, executionIsolated: false }
    );
    expect(titleShellEntry.pendingPermissions.size).toBe(1);

    const autoOpaqueShellEntry = makeFakeEntry(bookRoot, sessionDir);
    void evaluateAcpPermission(
      autoOpaqueShellEntry,
      {
        toolCall: {
          name: "Bash",
          kind: "execute",
          rawInput: { command: "ls 设定" }
        },
        options: STD_OPTS
      },
      () => {},
      { mode: "autonomous", userDataDir, executionIsolated: false }
    );
    expect(autoOpaqueShellEntry.pendingPermissions.size).toBe(1);

    // GPT Round 2 P0-2: if driver omits allow_once (only offers allow_always), never auto-approve or forward allow_always
    const allowAlwaysOnlyOpts = [
      { optionId: "allow_always", name: "Always allow", kind: "allow_always" },
      { optionId: "reject_once", name: "Reject", kind: "reject_once" }
    ];
    const noAllowOnceEntry = makeFakeEntry(bookRoot, sessionDir);
    void evaluateAcpPermission(
      noAllowOnceEntry,
      {
        toolCall: {
          name: "Write",
          kind: "edit",
          rawInput: { file_path: join(bookRoot, "设定", "世界观.md"), content: "# ok\n" }
        },
        options: allowAlwaysOnlyOpts
      },
      () => {},
      { mode: "autonomous", userDataDir }
    );
    expect(noAllowOnceEntry.pendingPermissions.size).toBe(1);
    const noAllowOncePrompt = Array.from(noAllowOnceEntry.pendingPermissions.values())[0].prompt;
    expect(noAllowOncePrompt.options.some((o) => o.kind === "allow_once")).toBe(false);

    // Autonomous mode DOES auto-approve safe structured non-shell writes inside bookRoot when allow_once is available
    const safeAutoOutcome = await evaluateAcpPermission(
      autoEntry,
      {
        toolCall: {
          name: "Write",
          kind: "edit",
          rawInput: { file_path: join(bookRoot, "设定", "世界观.md"), content: "# 世界观\n" }
        },
        options: STD_OPTS
      },
      () => {},
      { mode: "autonomous", userDataDir }
    );
    expect(safeAutoOutcome).toEqual({ outcome: "selected", optionId: "allow_once" });
  });

  it("remembers session approvals via respondPermission and clears them on newThread, selectThread, or switch to strict", async () => {
    const dir = makeTempDir("ns-v100-session-mem-");
    const bookRoot = createSampleBook(dir);
    const userDataDir = join(dir, "userData");
    mkdirSync(userDataDir, { recursive: true });

    const settingsStore = new AppSettingsStore({ settingsPath: join(userDataDir, "settings.json") });
    const vault = new SecretVault({ vaultPath: join(userDataDir, "secrets.vault") });
    const providerManager = new ProviderManager(vault, settingsStore);
    const harnessRegistry = new HarnessRegistry({ userDataDir });
    const skillsManager = new SkillsManager(join(userDataDir, "skills"));
    const modeStore = new AssistantModeStore(join(userDataDir, "assistant-modes.json"));

    const emitted: AssistantStreamEvent[] = [];
    const service = new AssistantService({
      userDataDir,
      settingsStore,
      providerManager,
      harnessRegistry,
      skillsManager,
      modeStore,
      onEvent: (ev) => emitted.push(ev)
    });

    const scope = { bookRoot, bookTitle: "星海行" };
    const state = service.getState(scope);
    expect(state.acpToolPermissionMode).toBe("balanced");
    expect(state.manuscriptWriteChannelSupported).toBe(true);

    // Access internal entry to simulate ACP permission prompt flow end-to-end
    const entry = (service as unknown as { resolveEntry: (s: unknown) => BookEntry }).resolveEntry(scope);
    const editCall = {
      toolCall: {
        name: "Write",
        kind: "edit",
        rawInput: { file_path: join(bookRoot, "设定", "世界观.md"), content: "# 更新\n" }
      },
      options: STD_OPTS
    };
    const editOtherCall = {
      toolCall: {
        name: "Write",
        kind: "edit",
        rawInput: { file_path: join(bookRoot, "设定", "另一份.md"), content: "# 另一份\n" }
      },
      options: STD_OPTS
    };
    const bashCall = {
      toolCall: {
        name: "Bash",
        kind: "execute",
        rawInput: { command: "echo ok" }
      },
      options: STD_OPTS
    };

    // GPT P0-2: opaque shell commands NEVER get session-cached (`canRememberForSession: false`)
    const bashPromise = evaluateAcpPermission(
      entry,
      bashCall,
      (ev) => emitted.push(ev),
      { settingsStore, userDataDir }
    );
    expect(entry.pendingPermissions.size).toBe(1);
    const bashPrompt = Array.from(entry.pendingPermissions.values())[0].prompt;
    expect(bashPrompt.canRememberForSession).toBe(false);
    service.respondPermission(scope, bashPrompt.id, "allow_always", true);
    // Driver ALWAYS receives allow_once, never allow_always
    expect(await bashPromise).toEqual({ outcome: "selected", optionId: "allow_once" });
    expect(entry.sessionApprovedToolKeys?.size).toBe(0);

    // Structured non-manuscript edit in balanced prompts with canRememberForSession: true
    const firstPromise = evaluateAcpPermission(
      entry,
      editCall,
      (ev) => emitted.push(ev),
      { settingsStore, userDataDir }
    );
    expect(entry.pendingPermissions.size).toBe(1);
    const firstPrompt = Array.from(entry.pendingPermissions.values())[0].prompt;
    expect(firstPrompt.canRememberForSession).toBe(true);

    // User clicks "本会话始终允许": driver gets allow_once, app memorizes scoped canonical target key
    const resp = service.respondPermission(scope, firstPrompt.id, "allow_always", true);
    expect(resp).toEqual({ ok: true });
    expect(await firstPromise).toEqual({ outcome: "selected", optionId: "allow_once" });
    expect(
      entry.sessionApprovedToolKeys?.has(
        buildSessionToolApprovalKey(editCall.toolCall, entry, { userDataDir })!
      )
    ).toBe(true);

    // Identical canonical target auto-approves; DIFFERENT target file still prompts!
    const secondOutcome = await evaluateAcpPermission(
      entry,
      editCall,
      (ev) => emitted.push(ev),
      { settingsStore, userDataDir }
    );
    expect(secondOutcome).toEqual({ outcome: "selected", optionId: "allow_once" });
    expect(entry.pendingPermissions.size).toBe(0);

    const otherTargetPromise = evaluateAcpPermission(
      entry,
      editOtherCall,
      (ev) => emitted.push(ev),
      { settingsStore, userDataDir }
    );
    expect(entry.pendingPermissions.size).toBe(1);
    const otherId = Array.from(entry.pendingPermissions.keys())[0];

    // GPT P1-1: Switching to strict via notifyConfigChanged cancels pending prompt AND prevents stale reply from repopulating cache
    settingsStore.update({ acpToolPermissionMode: "strict" });
    await service.notifyConfigChanged();
    expect(await otherTargetPromise).toEqual({ outcome: "cancelled" });
    expect(entry.pendingPermissions.size).toBe(0);
    expect(entry.sessionApprovedToolKeys?.size).toBe(0);
    expect(service.respondPermission(scope, otherId, "allow_once", true)).toEqual({ ok: false });
    expect(entry.sessionApprovedToolKeys?.size).toBe(0);

    // In strict mode, editCall prompts again, and can be remembered for this session
    const strictPromptPromise = evaluateAcpPermission(
      entry,
      editCall,
      (ev) => emitted.push(ev),
      { settingsStore, userDataDir }
    );
    expect(entry.pendingPermissions.size).toBe(1);
    const strictReqId = Array.from(entry.pendingPermissions.keys())[0];
    service.respondPermission(scope, strictReqId, "allow_once", true);
    expect(await strictPromptPromise).toEqual({ outcome: "selected", optionId: "allow_once" });
    expect(entry.sessionApprovedToolKeys?.size).toBe(1);

    // newThread clears sessionApprovedToolKeys AND resolves any pending permissions as cancelled
    const danglingPromise = evaluateAcpPermission(
      entry,
      editOtherCall,
      () => {},
      { settingsStore, userDataDir }
    );
    expect(entry.pendingPermissions.size).toBe(1);
    await service.newThread(scope, "新会话");
    expect(await danglingPromise).toEqual({ outcome: "cancelled" });
    expect(entry.pendingPermissions.size).toBe(0);
    expect(entry.sessionApprovedToolKeys?.size).toBe(0);

    // selectThread also clears sessionApprovedToolKeys when switching back
    settingsStore.update({ acpToolPermissionMode: "balanced" });
    await service.notifyConfigChanged();
    const threads = service.getState(scope).threads;
    expect(threads.length).toBeGreaterThanOrEqual(2);
    const p3 = evaluateAcpPermission(entry, editCall, () => {}, { settingsStore, userDataDir });
    const id3 = Array.from(entry.pendingPermissions.keys())[0];
    service.respondPermission(scope, id3, "allow_once", true);
    await p3;
    expect(entry.sessionApprovedToolKeys?.size).toBe(1);

    const otherThreadId = threads.find((t) => t.id !== service.getState(scope).activeThreadId)!.id;
    await service.selectThread(scope, otherThreadId);
    expect(entry.sessionApprovedToolKeys?.size).toBe(0);

    // Sensitive read-only requests must NEVER be memorized and must set canRememberForSession: false
    const sensPromise = evaluateAcpPermission(
      entry,
      {
        toolCall: {
          name: "read_file",
          kind: "read",
          rawInput: { path: join(userDataDir, "secrets.vault") }
        },
        options: STD_OPTS
      },
      () => {},
      { settingsStore, userDataDir }
    );
    const sensPrompt = Array.from(entry.pendingPermissions.values())[0].prompt;
    expect(sensPrompt.canRememberForSession).toBe(false);
    service.respondPermission(scope, sensPrompt.id, "allow_always", true);
    expect(await sensPromise).toEqual({ outcome: "selected", optionId: "allow_once" });
    expect(entry.sessionApprovedToolKeys?.size).toBe(0);

    // GPT Round 2 P1-1: settings persisted to strict BEFORE notifyConfigChanged runs MUST immediately
    // invalidate and cancel respondPermission with zero stale-approval window
    const preStrictPromise = evaluateAcpPermission(entry, editCall, () => {}, { settingsStore, userDataDir });
    const preStrictId = Array.from(entry.pendingPermissions.keys())[0];
    settingsStore.update({ acpToolPermissionMode: "strict" });
    expect(service.respondPermission(scope, preStrictId, "allow_once", true)).toEqual({ ok: false });
    expect(await preStrictPromise).toEqual({ outcome: "cancelled" });
    expect(entry.sessionApprovedToolKeys?.size).toBe(0);
    settingsStore.update({ acpToolPermissionMode: "balanced" });
    await service.notifyConfigChanged();

    // Opus P0-1: narrowing manuscript permission from "book" to "session" MUST clear saved bookAllowed
    await service.setManuscriptEditPermission(scope, { enabled: true, scope: "book" });
    expect(service.getState(scope).manuscriptEditPermission?.bookAllowed).toBe(true);
    await service.setManuscriptEditPermission(scope, { enabled: true, scope: "session" });
    expect(service.getState(scope).manuscriptEditPermission?.enabled).toBe(true);
    expect(service.getState(scope).manuscriptEditPermission?.bookAllowed).toBe(false);
    await service.setManuscriptEditPermission(scope, { enabled: false });
    expect(service.getState(scope).manuscriptEditPermission?.enabled).toBe(false);

    // Late/orphaned RPC rejected when isCallStillActive returns false
    const lateRes = await evaluateAcpPermission(entry, editCall, () => {}, {
      settingsStore,
      userDataDir,
      isCallStillActive: () => false
    });
    expect(lateRes).toEqual({ outcome: "cancelled" });
    expect(entry.pendingPermissions.size).toBe(0);

    // Check manuscriptWriteChannelSupported reflects external-cli isolation
    settingsStore.setChannelTarget("assistant", {
      kind: "external-cli",
      cliInstanceId: "agy",
      modelId: "default"
    });
    const agyState = service.getState(scope);
    expect(agyState.manuscriptWriteChannelSupported).toBe(false);

    settingsStore.setChannelTarget("assistant", {
      kind: "external-cli",
      cliInstanceId: "claude",
      modelId: "default"
    });
    expect(service.getState(scope).manuscriptWriteChannelSupported).toBe(true);

    expect(existsSync(join(userDataDir, "settings.json"))).toBe(true);
    await service.dispose();
  });
});

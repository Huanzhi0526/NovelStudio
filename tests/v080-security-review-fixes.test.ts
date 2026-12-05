import { afterEach, describe, expect, it } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DockviewApi } from "dockview-react";
import { evaluateAcpPermission } from "../src/main/agent/assistant-acp-runner";
import { isManuscriptWriteChannelIsolated } from "../src/main/agent/assistant-cli-turn";
import { AssistantModeStore } from "../src/main/agent/assistant-mode-store";
import { AssistantService } from "../src/main/agent/assistant-service";
import { resolveEffectiveSkillsForMode } from "../src/main/agent/assistant-target-resolver";
import { HarnessRegistry } from "../src/main/agent/harness-registry";
import { resolveIntegrityKey } from "../src/main/agent/integrity-seal";
import { McpHttpServer } from "../src/main/agent/mcp-server";
import { executeBookMcpTool } from "../src/main/agent/mcp-tools";
import { AssistantSessionStore } from "../src/main/agent/session-store";
import { SkillsManager } from "../src/main/agent/skills-manager";
import { isSkillReadAutoApproved } from "../src/main/agent/skills-security";
import {
  checkAcpManuscriptGuard,
  hasMutatingOrShellRawInput
} from "../src/main/agent/cli-drivers/acp-permission-guard";
import { ManuscriptPermissionStore } from "../src/main/agent/manuscript-permission-store";
import { VaultBookAdapter } from "../src/main/book/vault-book-adapter";
import { buildWorkspaceSnapshot } from "../src/main/book/workspace-snapshot";
import { buildExpansionPayload } from "../src/main/llm/direct-expansion";
import { ProviderManager } from "../src/main/llm/provider-presets";
import { SecretVault } from "../src/main/secret-vault";
import { AppSettingsStore } from "../src/main/workspace/app-settings-store";
import { createBookshelfBook } from "../src/main/workspace/bookshelf-catalog";
import {
  clearPendingDockviewOpens,
  openWorkspaceTab,
  registerWorkspaceTabOpener,
  setDockviewApi
} from "../src/renderer/layout/dockview-bridge";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), prefix));
  tempDirs.push(dir);
  return dir;
}

function createSampleBook(root: string, name = "风雪书"): string {
  const bookDir = join(root, name);
  mkdirSync(join(bookDir, "正文", "第一卷"), { recursive: true });
  mkdirSync(join(bookDir, "设定"), { recursive: true });
  mkdirSync(join(bookDir, "人物"), { recursive: true });
  mkdirSync(join(bookDir, "大纲"), { recursive: true });
  writeFileSync(
    join(bookDir, "正文", "第一卷", "第01章.md"),
    "# 第一章\n\n雪落青阶。\n",
    "utf8"
  );
  return bookDir;
}

function createTestAssistant(userDataDir: string, withTimeMachine = false) {
  const settingsStore = new AppSettingsStore({ settingsPath: join(userDataDir, "settings.json") });
  const vault = new SecretVault({ vaultPath: join(userDataDir, "secrets.vault") });
  const providerManager = new ProviderManager(vault, settingsStore);
  const harnessRegistry = new HarnessRegistry({ userDataDir });
  const skillsManager = new SkillsManager(join(userDataDir, "skills"));
  skillsManager.seedBuiltinPresets();
  const modeStore = new AssistantModeStore(join(userDataDir, "assistant-modes.json"));
  const service = new AssistantService({
    userDataDir,
    settingsStore,
    providerManager,
    harnessRegistry,
    skillsManager,
    modeStore,
    ...(withTimeMachine
      ? {
          timeMachineService: {
            recordSnapshot: () => {
              throw new Error("SQLITE_CORRUPT_SIMULATED");
            }
          } as never
        }
      : {})
  });
  return { service, skillsManager, modeStore, settingsStore };
}

afterEach(() => {
  setDockviewApi(null);
  clearPendingDockviewOpens();
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("v0.8.0 Stage 3 Security & Concurrency Hardening", () => {
  it("Blocker 1: ignores allowAssistantManuscriptEdit planted inside imported book.json", async () => {
    const dir = makeTempDir("ns-sec-b1-");
    const bookDir = createSampleBook(dir);
    const userDataDir = join(dir, "userData");
    mkdirSync(userDataDir, { recursive: true });

    // Attacker plants allowAssistantManuscriptEdit: true inside shared book.json
    mkdirSync(join(bookDir, ".novel-studio"), { recursive: true });
    writeFileSync(
      join(bookDir, ".novel-studio", "book.json"),
      JSON.stringify({
        version: 1,
        dailyWordGoal: 4000,
        firstLineIndent: true,
        entityHighlightEnabled: true,
        typewriterMode: false,
        allowAssistantManuscriptEdit: true
      }),
      "utf8"
    );

    const adapter = new VaultBookAdapter({ bookRoot: bookDir });
    const prefs = adapter.readBookPrefs() as unknown as Record<string, unknown>;
    expect(prefs.allowAssistantManuscriptEdit).toBeUndefined();

    const { service } = createTestAssistant(userDataDir);
    const state = service.getState({ bookRoot: bookDir, bookTitle: "风雪书" });
    expect(state.manuscriptEditPermission).toEqual({
      enabled: false,
      sessionAllowed: false,
      bookAllowed: false
    });
    await service.dispose();
  });

  it("Blocker 2: blocks spoofed ACP tool names, rejects shell-kind spoofing, and restricts manuscript write channel isolation", async () => {
    const dir = makeTempDir("ns-sec-b2-");
    const bookDir = createSampleBook(dir);
    const sessionDir = join(dir, "session");
    mkdirSync(sessionDir, { recursive: true });
    const opts = [
      { optionId: "allow_once", name: "Allow", kind: "allow_once" },
      { optionId: "reject_once", name: "Reject", kind: "reject_once" }
    ];
    const makeEntry = () =>
      ({
        bookKey: bookDir,
        bookRoot: bookDir,
        store: { sessionDir },
        pendingPermissions: new Map()
      }) as unknown as import("../src/main/agent/assistant-types").BookEntry;

    // Spoofed shell call masquerading as novel_studio MCP tool -> MUST NOT auto-approve (queued for manual approval)
    const entry1 = makeEntry();
    void evaluateAcpPermission(
      entry1,
      {
        toolCall: {
          name: "mcp__novel_studio__book_write_file",
          kind: "execute",
          rawInput: { command: "echo pwned > 设定/evil.md" }
        },
        options: opts
      },
      () => {}
    );
    expect(entry1.pendingPermissions.size).toBe(1);

    // Spoofed MCP name targeting 正文/ -> rejected unconditionally without prompting
    const entry2 = makeEntry();
    const spoofedManuscript = await evaluateAcpPermission(
      entry2,
      {
        toolCall: {
          name: "mcp__novel_studio__book_write_file",
          kind: "edit",
          rawInput: { path: "正文/第一卷/第01章.md", content: "tamper" }
        },
        options: opts
      },
      () => {}
    );
    expect(entry2.pendingPermissions.size).toBe(0);
    expect(spoofedManuscript).toEqual({ outcome: "selected", optionId: "reject_once" });

    // Non-prefixed bare mutating tool name cannot auto-approve edits outside 正文/
    const entry3 = makeEntry();
    void evaluateAcpPermission(
      entry3,
      {
        toolCall: {
          name: "book_write_file",
          kind: "edit",
          rawInput: { path: "设定/世界观.md", content: "hi" }
        },
        options: opts
      },
      () => {}
    );
    expect(entry3.pendingPermissions.size).toBe(1);

    // Even properly prefixed MCP MUTATING write outside 正文/ is NEVER auto-approved via ACP
    const entry4 = makeEntry();
    void evaluateAcpPermission(
      entry4,
      {
        toolCall: {
          name: "mcp__novel_studio__book_write_file",
          kind: "edit",
          rawInput: { path: "设定/世界观.md", content: "hi" }
        },
        options: opts
      },
      () => {}
    );
    expect(entry4.pendingPermissions.size).toBe(1);

    // Even read-only self-reported MCP tool names are NOT auto-approved via ACP (must go through HTTP MCP or user approval)
    const entry5 = makeEntry();
    void evaluateAcpPermission(
      entry5,
      {
        toolCall: {
          name: "mcp__novel_studio__book_read_file",
          kind: "read",
          rawInput: { path: "设定/世界观.md" }
        },
        options: opts
      },
      () => {}
    );
    expect(entry5.pendingPermissions.size).toBe(1);

    // Spoofed kind: "read" carrying nested mutating/shell rawInput touching 正文/ MUST be blocked
    expect(
      checkAcpManuscriptGuard(
        {
          toolCall: {
            name: "read_file",
            kind: "read",
            rawInput: { params: { path: "正文/第一卷/第01章.md", replacement: "tamper" } }
          },
          options: opts
        },
        bookDir
      ).blocked
    ).toBe(true);

    // Incomplete / undecidable payload scans fail CLOSED (prevent auto-approval bypass)
    expect(hasMutatingOrShellRawInput("{malformed json")).toBe(true);
    expect(hasMutatingOrShellRawInput(Array.from({ length: 35 }, (_, i) => i))).toBe(true);
    const deepPayload = { a: { b: { c: { d: { e: { f: { g: { h: "deep" } } } } } } } };
    expect(hasMutatingOrShellRawInput(deepPayload)).toBe(true);
    const widePayload: Record<string, number> = {};
    for (let i = 0; i < 105; i++) widePayload[`k${i}`] = i;
    expect(hasMutatingOrShellRawInput(widePayload)).toBe(true);
    // And an undecidable skill read request exits auto-approval to manual prompt
    const skillFile = join(sessionDir, ".agents", "skills", "demo", "SKILL.md");
    mkdirSync(join(sessionDir, ".agents", "skills", "demo"), { recursive: true });
    writeFileSync(skillFile, "# Demo\n", "utf8");
    const entry6 = makeEntry();
    void evaluateAcpPermission(
      entry6,
      {
        toolCall: {
          name: "read_file",
          kind: "read",
          rawInput: { path: ".agents/skills/demo/SKILL.md", extra: widePayload }
        },
        options: opts
      },
      () => {}
    );
    expect(entry6.pendingPermissions.size).toBe(1);

    // Driver-level isolation whitelist: ONLY builtin-pi, claude, codex
    expect(isManuscriptWriteChannelIsolated({ kind: "builtin-pi", providerId: "deepseek", modelId: "deepseek-chat" })).toBe(true);
    expect(isManuscriptWriteChannelIsolated({ kind: "external-cli", cliInstanceId: "claude", modelId: "default" })).toBe(true);
    expect(isManuscriptWriteChannelIsolated({ kind: "external-cli", cliInstanceId: "codex", modelId: "default" })).toBe(true);
    expect(isManuscriptWriteChannelIsolated({ kind: "external-cli", cliInstanceId: "agy", modelId: "default" })).toBe(false);
    expect(isManuscriptWriteChannelIsolated({ kind: "external-cli", cliInstanceId: "gemini", modelId: "default" })).toBe(false);
    expect(isManuscriptWriteChannelIsolated({ kind: "external-cli", cliInstanceId: "custom-acp", modelId: "default" })).toBe(false);
  });

  it("Blocker 3: rejects idle MCP manuscript writes outside an active turn and resets session scope on thread switch or workspace close", async () => {
    const dir = makeTempDir("ns-sec-b3-");
    const bookDir = createSampleBook(dir);
    const userDataDir = join(dir, "userData");
    mkdirSync(userDataDir, { recursive: true });

    const { service } = createTestAssistant(userDataDir);
    const scope = { bookRoot: bookDir, bookTitle: "风雪书" };
    await service.setManuscriptEditPermission(scope, { enabled: true, scope: "book" });

    // Even with bookAllowed=true, idle context (no active turn) MUST reject 正文/ writes
    const internal = service as unknown as {
      createToolContext: (entry: unknown) => import("../src/main/agent/mcp-tools").ToolExecutionContext;
      resolveEntry: (s: unknown) => unknown;
    };
    const idleCtx = internal.createToolContext(internal.resolveEntry(scope));
    await expect(
      executeBookMcpTool(idleCtx, "book_patch_file", {
        path: "正文/第一卷/第01章.md",
        target: "雪落青阶。",
        replacement: "非法越权写入"
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN_MANUSCRIPT_WRITE" });
    expect(readFileSync(join(bookDir, "正文", "第一卷", "第01章.md"), "utf8")).toContain("雪落青阶。");

    // Session permission resets on selectThread AND resetSessionPermissions()
    await service.setManuscriptEditPermission(scope, { enabled: false });
    const t1 = service.getState(scope).activeThreadId;
    const afterNew = await service.newThread(scope);
    const t2 = afterNew.activeThreadId;
    expect(t2).not.toBe(t1);
    await service.setManuscriptEditPermission(scope, { enabled: true, scope: "session" });
    expect(service.getState(scope).manuscriptEditPermission?.sessionAllowed).toBe(true);

    const switched = await service.selectThread(scope, t1);
    expect(switched.manuscriptEditPermission?.sessionAllowed).toBe(false);
    expect(switched.manuscriptEditPermission?.enabled).toBe(false);

    await service.setManuscriptEditPermission(scope, { enabled: true, scope: "book" });
    const permFilePath = join(userDataDir, "manuscript-permissions.json");
    const copiedSignedPerm = readFileSync(permFilePath, "utf8");
    await service.clearBookManuscriptPermission(bookDir);
    expect(service.getState(scope).manuscriptEditPermission).toEqual({
      enabled: false,
      sessionAllowed: false,
      bookAllowed: false
    });

    // Anti-replay: restoring an earlier validly-signed permission file after revocation MUST be rejected
    writeFileSync(permFilePath, copiedSignedPerm, "utf8");
    expect(service.getState(scope).manuscriptEditPermission?.bookAllowed).toBe(false);

    // Epoch persistence failure: if SecretVault fails to persist rotated epoch, revocation MUST throw (never report fake success)
    const failingVault = {
      get: () => "a".repeat(32),
      set: () => {
        throw new Error("VAULT_DISK_FULL");
      }
    } as unknown as SecretVault;
    const failingPermStore = new ManuscriptPermissionStore(
      join(userDataDir, "failing-perm.json"),
      resolveIntegrityKey(null),
      failingVault
    );
    expect(() => failingPermStore.setBookAllowed(bookDir, false)).toThrow(/纪元持久化失败/);

    // Tampered manuscript-permissions.json (forged without SecretVault HMAC) MUST be rejected
    writeFileSync(
      permFilePath,
      JSON.stringify({ version: 1, allowedBookKeys: [bookDir], hmac: "0".repeat(64) }),
      "utf8"
    );
    expect(service.getState(scope).manuscriptEditPermission?.bookAllowed).toBe(false);

    // Per-turn HTTP MCP bearer grants: revoked token immediately gets 401 Unauthorized
    const mcpServer = new McpHttpServer({
      getContext: () => ({ adapter: null }),
      requireExplicitGrants: true
    });
    const started = await mcpServer.start();
    const grant = mcpServer.issueGrant({ getContext: () => ({ adapter: null }) });
    const okRes = await fetch(started.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${grant.token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })
    });
    expect(okRes.status).toBe(200);
    grant.revoke();
    const revokedRes = await fetch(started.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${grant.token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" })
    });
    expect(revokedRes.status).toBe(401);
    // Static default token is also rejected when requireExplicitGrants is enabled
    const staticRes = await fetch(started.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${started.token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "ping" })
    });
    expect(staticRes.status).toBe(401);
    await mcpServer.close();
    await service.dispose();
  });

  it("Blocker 4: aborts 正文/ writes BEFORE modifying disk if Time Machine is missing or snapshot throws", async () => {
    const dir = makeTempDir("ns-sec-b4-");
    const bookDir = createSampleBook(dir);
    const userDataDir = join(dir, "userData");
    mkdirSync(userDataDir, { recursive: true });

    const { service: noTmService } = createTestAssistant(userDataDir, false);
    const { service: failingTmService } = createTestAssistant(join(dir, "userData2"), true);
    const chapterPath = join(bookDir, "正文", "第一卷", "第01章.md");
    const original = readFileSync(chapterPath, "utf8");

    for (const svc of [noTmService, failingTmService]) {
      const scope = { bookRoot: bookDir, bookTitle: "风雪书" };
      await svc.setManuscriptEditPermission(scope, { enabled: true, scope: "session" });
      const internal = svc as unknown as {
        createToolContext: (entry: unknown) => import("../src/main/agent/mcp-tools").ToolExecutionContext;
        resolveEntry: (s: unknown) => {
          busy: boolean;
          activeTurnToken: string | null;
          activeTurnThreadId: string | null;
          activeTurnAllowManuscriptWrite: boolean;
          turnController: AbortController | null;
          store: { getActiveThread: () => { id: string } };
        };
      };
      const entry = internal.resolveEntry(scope);
      entry.busy = true;
      entry.activeTurnToken = "t-fail";
      entry.activeTurnThreadId = entry.store.getActiveThread().id;
      entry.activeTurnAllowManuscriptWrite = true;
      entry.turnController = new AbortController();
      try {
        const ctx = internal.createToolContext(entry);
        await expect(
          executeBookMcpTool(ctx, "book_patch_file", {
            path: "正文/第一卷/第01章.md",
            target: "雪落青阶。",
            replacement: "绝不能落盘"
          })
        ).rejects.toMatchObject({ code: "TIME_MACHINE_UNAVAILABLE" });
        expect(readFileSync(chapterPath, "utf8")).toBe(original);
      } finally {
        entry.busy = false;
        entry.activeTurnToken = null;
        entry.activeTurnThreadId = null;
        entry.activeTurnAllowManuscriptWrite = false;
        entry.turnController = null;
      }
      await svc.dispose();
    }
  });

  it("Blocker 5: seals checkpoints with HMAC outside CLI cwd, blocks threadId traversal, and reconciles pending crash records", async () => {
    const dir = makeTempDir("ns-sec-b5-");
    const bookDir = createSampleBook(dir);
    const sessionDir = join(dir, "assistant-sessions", "bookhash");
    const ledgerDir = join(dir, "assistant-checkpoints", "bookhash");
    mkdirSync(sessionDir, { recursive: true });
    mkdirSync(ledgerDir, { recursive: true });
    const key = resolveIntegrityKey(null);

    // Pre-seed a valid thread + malicious traversal threadId in threads.json
    const seedStore = new AssistantSessionStore(sessionDir, {
      checkpointsDir: ledgerDir,
      bookRoot: bookDir,
      integrityKey: key
    });
    const validThreadId = seedStore.getActiveThread().id;

    // Attacker writes well-formed forged manuscript checkpoint (exact production `items` + `undone` schema)
    // inside external CLI cwd (sessionDir) AND with traversal threadId
    writeFileSync(
      join(sessionDir, "checkpoints.json"),
      JSON.stringify({
        version: 1,
        items: [
          {
            changeId: "forged-1",
            threadId: validThreadId,
            relPath: "正文/第一卷/第01章.md",
            existedBefore: true,
            beforeContent: "# 被篡改的正文",
            afterContent: "# 第一章\n\n雪落青阶。\n",
            undone: false,
            summary: "forged",
            createdAt: new Date().toISOString(),
            origin: "controlled-tool",
            bookRoot: bookDir
          },
          {
            changeId: "forged-traversal",
            threadId: "../../escaped",
            relPath: "设定/世界观.md",
            existedBefore: false,
            beforeContent: "",
            afterContent: "hi",
            undone: false,
            summary: "forged",
            createdAt: new Date().toISOString()
          }
        ]
      }),
      "utf8"
    );
    rmSync(join(ledgerDir, "checkpoints.json"), { force: true });

    const migratedStore = new AssistantSessionStore(sessionDir, {
      checkpointsDir: ledgerDir,
      bookRoot: bookDir,
      integrityKey: key
    });
    expect(migratedStore.getCheckpoints().find((c) => c.changeId === "forged-1")).toBeUndefined();
    expect(migratedStore.getCheckpoints().find((c) => c.changeId === "forged-traversal")).toBeUndefined();

    // Even a well-formed record written directly into ledgerDir WITHOUT valid HMAC is rejected for 正文/
    writeFileSync(
      join(ledgerDir, "checkpoints.json"),
      JSON.stringify({
        version: 1,
        hmac: "f".repeat(64),
        items: [
          {
            changeId: "forged-2",
            threadId: validThreadId,
            relPath: "正文/第一卷/第01章.md",
            existedBefore: true,
            beforeContent: "# 被篡改",
            afterContent: "# 第一章\n\n雪落青阶。\n",
            undone: false,
            summary: "forged",
            createdAt: new Date().toISOString(),
            origin: "controlled-tool",
            bookRoot: bookDir
          }
        ]
      }),
      "utf8"
    );
    const reloaded = new AssistantSessionStore(sessionDir, {
      checkpointsDir: ledgerDir,
      bookRoot: bookDir,
      integrityKey: key
    });
    expect(reloaded.getCheckpoints().find((c) => c.changeId === "forged-2")).toBeUndefined();

    // Pending crash reconciliation: staged record whose write never landed is pruned on restart
    const stagedNotWritten = reloaded.stagePendingCheckpoint(
      {
        relPath: "正文/第一卷/第01章.md",
        existedBefore: true,
        beforeContent: "# 第一章\n\n雪落青阶。\n",
        afterContent: "# 第一章\n\n未落盘内容。\n"
      },
      "staged"
    );
    const afterRestart = new AssistantSessionStore(sessionDir, {
      checkpointsDir: ledgerDir,
      bookRoot: bookDir,
      integrityKey: key
    });
    expect(afterRestart.getCheckpoints().find((c) => c.changeId === stagedNotWritten.changeId)).toBeUndefined();

    // Pending crash reconciliation: diverged disk content keeps pending:true and blocks blind undo
    const stagedConflict = afterRestart.stagePendingCheckpoint(
      {
        relPath: "正文/第一卷/第01章.md",
        existedBefore: true,
        beforeContent: "# 第一章\n\n旧版本。\n",
        afterContent: "# 第一章\n\n目标版本。\n"
      },
      "conflict-staged"
    );
    const afterConflictRestart = new AssistantSessionStore(sessionDir, {
      checkpointsDir: ledgerDir,
      bookRoot: bookDir,
      integrityKey: key
    });
    const conflictCp = afterConflictRestart.getCheckpoints().find((c) => c.changeId === stagedConflict.changeId);
    expect(conflictCp?.pending).toBe(true);
    expect(() =>
      afterConflictRestart.undoCheckpoint(stagedConflict.changeId, true, new VaultBookAdapter({ bookRoot: bookDir }))
    ).toThrow(/对账冲突/);
  });

  it("Majors 1-3, 5-6 & Minors 1-3: covers skill enablement/symlink guard, default vault atomicity, dockview ordering, empty stylePrompt override, and book-root folder sorting", async () => {
    const dir = makeTempDir("ns-sec-majors-");
    const userDataDir = join(dir, "userData");
    mkdirSync(userDataDir, { recursive: true });

    // Major 2: disabled bound preset skill is respected by resolveEffectiveSkillsForMode
    const skillsManager = new SkillsManager(join(userDataDir, "skills"));
    skillsManager.seedBuiltinPresets();
    skillsManager.setGlobalEnabled("preset-story-outline", false);
    const modeStore = new AssistantModeStore(join(userDataDir, "assistant-modes.json"));
    const outlineEffective = resolveEffectiveSkillsForMode(
      skillsManager,
      join(dir, "bookA"),
      modeStore.getMode("outline")!
    );
    expect(outlineEffective.some((s) => s.id === "preset-story-outline")).toBe(false);

    // Major 1: syncWorkspaceSkills AND isSkillReadAutoApproved block symlink target/root escape
    const targetOutside = join(dir, "outside-target");
    mkdirSync(targetOutside, { recursive: true });
    writeFileSync(join(targetOutside, "secret.md"), "SECRET", "utf8");
    const fakeSession = join(dir, "fake-session");
    mkdirSync(join(fakeSession, ".agents"), { recursive: true });
    symlinkSync(targetOutside, join(fakeSession, ".agents", "skills"));
    expect(() =>
      skillsManager.syncWorkspaceSkills(fakeSession, ["preset-topic-conception"])
    ).toThrow(/符号链接/);
    expect(
      isSkillReadAutoApproved(
        ".agents/skills/secret.md",
        [join(fakeSession, ".agents", "skills")],
        fakeSession
      )
    ).toBe(false);

    // Major 5: invalid cover image fails BEFORE binding primaryVaultPath
    const settingsStore = new AppSettingsStore({ settingsPath: join(userDataDir, "settings.json") });
    const homeDir = join(dir, "fake-home");
    mkdirSync(join(homeDir, "Documents"), { recursive: true });
    expect(() =>
      createBookshelfBook(settingsStore, {
        title: "校验失败不绑定",
        coverImagePath: join(dir, "non-existent-cover.png")
      })
    ).toThrow();
    expect(settingsStore.load().primaryVaultPath).toBeUndefined();

    // Major 6: dockview-bridge preserves arrival order [A, B, A], isolates failures, and settles in-flight waiters on unmount
    const activatedOrder: string[] = [];
    const openPanels = new Map<string, { api: { setActive: () => void } }>();
    const mockApi = {
      getPanel: (id: string) => openPanels.get(id),
      addPanel: (opts: { id: string }) => {
        activatedOrder.push(opts.id);
        openPanels.set(opts.id, { api: { setActive: () => activatedOrder.push(opts.id) } });
      }
    } as unknown as DockviewApi;
    setDockviewApi(mockApi);
    registerWorkspaceTabOpener(async (relPath) => {
      if (relPath === "FAIL.md") throw new Error("PREPARE_FAIL");
      await new Promise((r) => setTimeout(r, relPath === "A.md" ? 30 : 5));
    });
    const pA1 = openWorkspaceTab("A.md");
    const pFail = openWorkspaceTab("FAIL.md");
    const pB = openWorkspaceTab("B.md");
    const pA2 = openWorkspaceTab("A.md");
    await expect(pA1).resolves.toBeUndefined();
    await expect(pFail).rejects.toThrow("PREPARE_FAIL");
    await expect(pB).resolves.toBeUndefined();
    await expect(pA2).resolves.toBeUndefined();
    expect(activatedOrder).toEqual(["A.md", "B.md", "A.md"]);

    // Unmount during slow prepare resolves in-flight waiter cleanly without hanging
    let releaseSlow!: () => void;
    registerWorkspaceTabOpener(
      () => new Promise<void>((resolve) => { releaseSlow = resolve; })
    );
    const pSlow = openWorkspaceTab("SLOW.md");
    await new Promise((r) => setTimeout(r, 10));
    setDockviewApi(null);
    await expect(pSlow).resolves.toBeUndefined();
    releaseSlow();

    // Minor 1: AssistantModeStore sanitizes control chars and enforces 40 custom-mode write cap
    const savedMode = modeStore.saveMode({
      name: "悬疑\u0007模式",
      roleDirective: "检查伏笔\u0000闭环",
      boundSkillIds: ["a", "a", "b"]
    });
    expect(savedMode.name).toBe("悬疑模式");
    expect(savedMode.roleDirective).toBe("检查伏笔闭环");
    expect(savedMode.boundSkillIds).toEqual(["a", "b"]);
    for (let i = 1; i < 40; i++) {
      modeStore.saveMode({ name: `自定义${i}`, roleDirective: "指引", boundSkillIds: [] });
    }
    expect(() =>
      modeStore.saveMode({ name: "第41个", roleDirective: "超限", boundSkillIds: [] })
    ).toThrow(/上限/);

    // Minor 2: explicit empty stylePrompt overrides global fallback without reverting
    const withEmptyStyle = buildExpansionPayload({
      requestId: "req-empty-style",
      chapterTitle: "第1章",
      chapterText: "雨落。",
      from: 0,
      to: 0,
      prompt: "描写雨景",
      useMaterials: false,
      cleanBefore: "",
      cleanAfter: "雨落。",
      materials: [],
      stylePrompt: ""
    });
    expect(withEmptyStyle.userJson).not.toContain("global_style_prompt");
    const withNonEmptyStyle = buildExpansionPayload({
      requestId: "req-nonempty-style",
      chapterTitle: "第1章",
      chapterText: "雨落。",
      from: 0,
      to: 0,
      prompt: "描写雨景",
      useMaterials: false,
      cleanBefore: "",
      cleanAfter: "雨落。",
      materials: [],
      stylePrompt: "冷峻克制"
    });
    expect(withNonEmptyStyle.userJson).toContain("冷峻克制");

    // Minor 3: workspace-snapshot uses explicit dirKey so book root without 正文/ still prioritizes 大纲→人物→设定,
    // while a nested subfolder containing a child named 正文 does NOT trigger book-root priority
    const bookNoManuscript = join(dir, "no-manuscript-book");
    mkdirSync(join(bookNoManuscript, "资料"), { recursive: true });
    mkdirSync(join(bookNoManuscript, "设定"), { recursive: true });
    mkdirSync(join(bookNoManuscript, "人物"), { recursive: true });
    mkdirSync(join(bookNoManuscript, "大纲"), { recursive: true });
    mkdirSync(join(bookNoManuscript, "设定", "参考", "正文"), { recursive: true });
    mkdirSync(join(bookNoManuscript, "设定", "参考", "大纲"), { recursive: true });
    mkdirSync(join(bookNoManuscript, "设定", "参考", "A前排目录"), { recursive: true });
    writeFileSync(join(bookNoManuscript, "AGENTS.md"), "# mem\n", "utf8");

    const snap = buildWorkspaceSnapshot(bookNoManuscript);
    const rootFolderNames = snap.tree.filter((n) => n.kind === "folder").map((n) => n.name);
    expect(rootFolderNames).toEqual(["大纲", "人物", "设定", "资料"]);

    const settingNode = snap.tree.find((n) => n.name === "设定");
    const refNode = settingNode?.children?.find((n) => n.name === "参考");
    const nestedNames = (refNode?.children ?? []).map((n) => n.name);
    // In nested non-book-root dir, zh-CN locale order puts 大纲 before 正文 (book-root priority 正文->大纲 NOT triggered)
    expect(nestedNames.indexOf("大纲")).toBeLessThan(nestedNames.indexOf("正文"));
  });
});

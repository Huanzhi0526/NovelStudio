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
import { AssistantModeStore } from "../src/main/agent/assistant-mode-store";
import { AssistantService } from "../src/main/agent/assistant-service";
import { buildBookSystemPrompt } from "../src/main/agent/assistant-context";
import { resolveEffectiveSkillsForMode } from "../src/main/agent/assistant-target-resolver";
import { BUILTIN_PRESET_SKILLS } from "../src/main/agent/builtin-skills";
import { checkAcpManuscriptGuard } from "../src/main/agent/cli-drivers/acp-permission-guard";
import { CliRegistry } from "../src/main/agent/cli-drivers/cli-registry";
import type { CliDriver, CliDriverTurnInput } from "../src/main/agent/cli-drivers/types";
import { HarnessRegistry } from "../src/main/agent/harness-registry";
import { executeBookMcpTool } from "../src/main/agent/mcp-tools";
import { SkillsManager } from "../src/main/agent/skills-manager";
import { BookTimeMachineService } from "../src/main/book/time-machine";
import { VaultBookAdapter } from "../src/main/book/vault-book-adapter";
import { ProviderManager } from "../src/main/llm/provider-presets";
import { SecretVault } from "../src/main/secret-vault";
import { AppSettingsStore } from "../src/main/workspace/app-settings-store";
import { BUILTIN_PRESET_SKILL_IDS, DEFAULT_ASSISTANT_MODE_ID } from "../src/shared/types";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createSampleBook(root: string, name = "沧澜行"): string {
  const bookDir = join(root, name);
  mkdirSync(join(bookDir, "正文", "第一卷"), { recursive: true });
  mkdirSync(join(bookDir, "设定"), { recursive: true });
  mkdirSync(join(bookDir, "人物"), { recursive: true });
  mkdirSync(join(bookDir, "大纲"), { recursive: true });
  writeFileSync(
    join(bookDir, "正文", "第一卷", "第01章.md"),
    "# 第一章\n\n夜雨落青瓦，少年推开旧木门。\n",
    "utf8"
  );
  writeFileSync(
    join(bookDir, "AGENTS.md"),
    "# 创作记忆\n\n## 当前创作进度\n- 第一卷 第1章\n",
    "utf8"
  );
  return bookDir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("v0.8.0 Built-in Preset Skills, Assistant Modes, skill_read, and Manuscript Guardrails", () => {
  it("seeds 4 built-in preset skills once, preserves user edits/deletions, supports resetBuiltinPresets, and enforces skill_read sandbox", async () => {
    const dir = makeTempDir("ns-v080-skills-");
    const skillsDir = join(dir, "skills");
    const manager = new SkillsManager(skillsDir);

    // 1. First seed releases all 4 preset skills cleanly
    manager.seedBuiltinPresets();
    const initialOverview = manager.listSkills();
    const seededIds = initialOverview.skills.map((s) => s.id).sort();
    expect(seededIds).toEqual([...BUILTIN_PRESET_SKILL_IDS].sort());
    for (const skill of initialOverview.skills) {
      expect(skill.builtInPreset).toBe(true);
      expect(skill.customizedFromPreset).toBe(false);
      expect(skill.presetModeId).toBeTruthy();
      expect(skill.files).toContain("SKILL.md");
      expect(skill.files.some((f) => f.startsWith("references/"))).toBe(true);
    }

    // 2. User edits one preset and deletes another; re-seeding must NOT overwrite
    const topicMdPath = join(skillsDir, "preset-topic-conception", "SKILL.md");
    writeFileSync(topicMdPath, "---\nname: 用户自定义选题\ndescription: 我的魔改\n---\n# Custom\n", "utf8");
    expect(manager.deleteSkill("preset-plot-diagnosis")).toBe(true);

    manager.seedBuiltinPresets();
    const afterReseed = manager.listSkills();
    const topicAfter = afterReseed.skills.find((s) => s.id === "preset-topic-conception");
    expect(topicAfter?.name).toBe("用户自定义选题");
    expect(topicAfter?.customizedFromPreset).toBe(true);
    expect(afterReseed.skills.some((s) => s.id === "preset-plot-diagnosis")).toBe(false);

    // 3. Reset single preset vs reset all presets + re-enables global availability
    manager.setGlobalEnabled("preset-story-outline", false);
    manager.resetBuiltinPresets("preset-topic-conception");
    const afterSingleReset = manager.listSkills();
    expect(afterSingleReset.skills.find((s) => s.id === "preset-topic-conception")?.customizedFromPreset).toBe(false);
    expect(afterSingleReset.skills.some((s) => s.id === "preset-plot-diagnosis")).toBe(false);
    expect(afterSingleReset.skills.find((s) => s.id === "preset-story-outline")?.enabledGlobally).toBe(false);

    manager.resetBuiltinPresets();
    const afterAllReset = manager.listSkills();
    expect(afterAllReset.skills.map((s) => s.id).sort()).toEqual([...BUILTIN_PRESET_SKILL_IDS].sort());
    expect(afterAllReset.skills.every((s) => s.customizedFromPreset === false && s.enabledGlobally)).toBe(true);

    // 4. skill_read via executeBookMcpTool & readEnabledSkillFile security checks
    const enabled = ["preset-story-outline"];
    const readMain = (await executeBookMcpTool(
      {
        adapter: null,
        readSkillFile: (skillId, filePath) => manager.readEnabledSkillFile(enabled, skillId, filePath)
      },
      "skill_read",
      { skillId: "preset-story-outline" }
    )) as { skillId: string; filePath: string; content: string; files: string[] };
    expect(readMain.skillId).toBe("preset-story-outline");
    expect(readMain.filePath).toBe("SKILL.md");
    expect(readMain.content).toContain("L3");
    expect(readMain.files).toContain("references/hierarchy-and-three-act.md");

    const readRef = (await executeBookMcpTool(
      {
        adapter: null,
        readSkillFile: (skillId, filePath) => manager.readEnabledSkillFile(enabled, skillId, filePath)
      },
      "skill_read",
      { skillId: "preset-story-outline", filePath: "references/unit-payoff-and-7step-loop.md" }
    )) as { content: string };
    expect(readRef.content).toContain("收获四步曲");

    // Disabled skill must be rejected
    await expect(
      executeBookMcpTool(
        {
          adapter: null,
          readSkillFile: (skillId, filePath) => manager.readEnabledSkillFile(enabled, skillId, filePath)
        },
        "skill_read",
        { skillId: "preset-topic-conception" }
      )
    ).rejects.toThrow(/未在当前模式或会话中启用/);

    // Traversal & symlink escapes must be blocked
    expect(() => manager.readEnabledSkillFile(enabled, "preset-story-outline", "../preset-topic-conception/SKILL.md")).toThrow();
    expect(() => manager.readEnabledSkillFile(enabled, "preset-story-outline", "/etc/passwd")).toThrow();
    const outsideSecret = join(dir, "secret.md");
    writeFileSync(outsideSecret, "TOP_SECRET", "utf8");
    symlinkSync(outsideSecret, join(skillsDir, "preset-story-outline", "leak.md"));
    expect(() => manager.readEnabledSkillFile(enabled, "preset-story-outline", "leak.md")).toThrow(/符号链接/);

    // 32,000 character truncation cap
    const hugeContent = "字".repeat(40_000);
    writeFileSync(join(skillsDir, "preset-story-outline", "references", "huge.md"), hugeContent, "utf8");
    const truncatedRes = manager.readEnabledSkillFile(enabled, "preset-story-outline", "references/huge.md");
    expect(truncatedRes.content.length).toBe(32_000);

    // Ensure built-in seed hash matches reset state
    expect(BUILTIN_PRESET_SKILLS).toHaveLength(4);
  });

  it("manages 5 built-in modes + custom modes CRUD, isolates effective skills by mode, and syncs ACP launchFingerprint", async () => {
    const dir = makeTempDir("ns-v080-modes-");
    const bookDir = createSampleBook(dir);
    const userDataDir = join(dir, "userData");
    mkdirSync(userDataDir, { recursive: true });

    const settingsStore = new AppSettingsStore({ settingsPath: join(userDataDir, "settings.json") });
    const vault = new SecretVault({ vaultPath: join(userDataDir, "secrets.vault") });
    const providerManager = new ProviderManager(vault, settingsStore);
    const harnessRegistry = new HarnessRegistry({ userDataDir });
    const skillsManager = new SkillsManager(join(userDataDir, "skills"));
    skillsManager.seedBuiltinPresets();

    // Import a custom user skill (globally enabled)
    const customSkillSrc = join(dir, "my-world-rules");
    mkdirSync(customSkillSrc, { recursive: true });
    writeFileSync(
      join(customSkillSrc, "SKILL.md"),
      "---\nname: 自定文风规范\ndescription: 全书文风统一\n---\n# Style\n",
      "utf8"
    );
    skillsManager.importFolder(customSkillSrc);

    const modeStore = new AssistantModeStore(join(userDataDir, "assistant-modes.json"));
    const defaultModes = modeStore.listModes();
    expect(defaultModes.map((m) => m.id)).toEqual(["free", "topic", "outline", "character", "plot"]);
    for (const m of defaultModes) {
      expect(m.builtIn).toBe(true);
      expect(m.starterPrompts).toHaveLength(3);
    }

    // Free mode only gets custom skills, NOT the 4 built-in preset skills
    const freeSkills = resolveEffectiveSkillsForMode(skillsManager, bookDir, modeStore.getMode("free")!);
    expect(freeSkills.map((s) => s.id)).toEqual(["my-world-rules"]);

    // Character mode gets preset-character-design + enabled custom skill (NOT topic/outline/plot)
    const charSkills = resolveEffectiveSkillsForMode(skillsManager, bookDir, modeStore.getMode("character")!);
    expect(charSkills.map((s) => s.id)).toEqual(["preset-character-design", "my-world-rules"]);

    // Custom mode CRUD + rebinding + built-in mode delete protection + reset
    const customMode = modeStore.saveMode({
      name: "悬疑精修",
      icon: "feather",
      description: "专攻悬疑线索",
      roleDirective: "重点排查线索链与反转合理性",
      boundSkillIds: ["preset-plot-diagnosis", "my-world-rules"],
      starterPrompts: ["检查本章线索是否闭环"]
    });
    expect(customMode.builtIn).toBe(false);
    expect(modeStore.listModes()).toHaveLength(6);
    expect(() => modeStore.deleteCustomMode("outline")).toThrow(/内置/);

    // Edit built-in outline mode to swap bound skill, then reset
    modeStore.saveMode({
      id: "outline",
      name: "大纲构建",
      roleDirective: "自定义大纲指引",
      boundSkillIds: ["my-world-rules"]
    });
    expect(modeStore.getMode("outline")?.boundSkillIds).toEqual(["my-world-rules"]);
    modeStore.resetBuiltinMode("outline");
    expect(modeStore.getMode("outline")?.boundSkillIds).toEqual(["preset-story-outline"]);

    // Test AssistantService mode switching & ACP launchFingerprint invalidation on mode/permission change
    const seenTurns: Array<{
      reusedClient: boolean;
      systemPrompt: string;
    }> = [];
    let closeCalls = 0;
    const fakeDriver: CliDriver = {
      probe: async (inst) => ({
        cliId: inst.id,
        status: "ready",
        available: true,
        models: [],
        commandPath: inst.commandPath
      }),
      runChatTurn: async (input: CliDriverTurnInput) => {
        seenTurns.push({
          reusedClient: Boolean(input.existingClient),
          systemPrompt: input.systemPrompt
        });
        const fakeClient = {
          isRunning: true,
          close: async () => {
            closeCalls += 1;
          }
        } as unknown as import("../src/main/agent/acp-client").AcpClient;
        if (!input.existingClient) {
          input.onAcpClientCreated?.(fakeClient, `sess-${seenTurns.length}`);
        }
        return { text: "收到", thought: "" };
      },
      runExpansion: async () => ({ text: "" })
    };

    const cliRegistry = new CliRegistry({ settingsStore });
    cliRegistry.saveCustomCli({
      id: "mock-acp",
      name: "Mock ACP",
      command: process.execPath,
      args: ["-e", "process.exit(0)"],
      protocol: "acp-stdio",
      customModels: []
    });
    (cliRegistry as unknown as { acpGenericDriver: CliDriver }).acpGenericDriver = fakeDriver;
    settingsStore.setChannelTarget("assistant", {
      kind: "external-cli",
      cliInstanceId: "mock-acp",
      modelId: "default"
    });

    const assistant = new AssistantService({
      userDataDir,
      settingsStore,
      providerManager,
      harnessRegistry,
      cliRegistry,
      skillsManager,
      modeStore
    });

    const initialState = assistant.getState({ bookRoot: bookDir, bookTitle: "沧澜行" });
    expect(initialState.activeModeId).toBe(DEFAULT_ASSISTANT_MODE_ID);
    expect(initialState.modes?.length).toBe(6);

    // Turn 1 in free mode
    const t1 = await assistant.send({ bookRoot: bookDir, text: "先聊聊核心概念" });
    expect(t1.lastError).toBeNull();
    expect(seenTurns[0].reusedClient).toBe(false);
    expect(seenTurns[0].systemPrompt).toContain("自由协作");
    expect(seenTurns[0].systemPrompt).not.toContain("preset-character-design");

    // Turn 2 in same free mode & permissions -> reuses ACP session
    await assistant.send({ bookRoot: bookDir, text: "继续展开" });
    expect(seenTurns[1].reusedClient).toBe(true);

    // Switch mode to character -> closes old ACP, injects preset-character-design & skill_read guidance
    await assistant.setMode({ bookRoot: bookDir }, "character");
    await assistant.send({ bookRoot: bookDir, text: "设计主角与反派关系" });
    expect(seenTurns[2].reusedClient).toBe(false);
    expect(closeCalls).toBeGreaterThanOrEqual(1);
    expect(seenTurns[2].systemPrompt).toContain("人设关系");
    expect(seenTurns[2].systemPrompt).toContain("preset-character-design");
    expect(seenTurns[2].systemPrompt).toContain("skill_read");
    expect(seenTurns[2].systemPrompt).not.toContain("preset-outline");

    // Toggle manuscript write permission -> generic ACP CLI lacks native sandbox isolation,
    // so it stays read-only on 正文/ and tells the model honestly while invalidating launchFingerprint
    await assistant.setManuscriptEditPermission({ bookRoot: bookDir }, { enabled: true, scope: "session" });
    await assistant.send({ bookRoot: bookDir, text: "润色第一章开头" });
    expect(seenTurns[3].reusedClient).toBe(false);
    expect(seenTurns[3].systemPrompt).toContain("维持 `正文/` 只读");
    expect(seenTurns[3].systemPrompt).toContain("外部泛型 ACP 通道");

    // Meanwhile isolated channels (built-in Pi / Claude / Codex) get the opt-in prompt
    const isolatedPrompt = buildBookSystemPrompt({
      bookTitle: "沧澜行",
      adapter: new VaultBookAdapter({ bookRoot: bookDir }),
      enabledSkills: [],
      manuscriptWriteEnabled: true
    });
    expect(isolatedPrompt).toContain("受控正文改写已授权");

    await assistant.dispose();
  });

  it("enforces 5-layer manuscript edit guardrails: opt-in scope, Time Machine ai_before_write, undo after lock-back, and ACP native block", async () => {
    const dir = makeTempDir("ns-v080-manuscript-");
    const bookDir = createSampleBook(dir);
    const userDataDir = join(dir, "userData");
    mkdirSync(userDataDir, { recursive: true });

    const settingsStore = new AppSettingsStore({ settingsPath: join(userDataDir, "settings.json") });
    const vault = new SecretVault({ vaultPath: join(userDataDir, "secrets.vault") });
    const providerManager = new ProviderManager(vault, settingsStore);
    const harnessRegistry = new HarnessRegistry({ userDataDir });
    const skillsManager = new SkillsManager(join(userDataDir, "skills"));
    const modeStore = new AssistantModeStore(join(userDataDir, "assistant-modes.json"));
    const timeMachine = new BookTimeMachineService({ storageDir: join(userDataDir, "tm") });

    const service = new AssistantService({
      userDataDir,
      settingsStore,
      providerManager,
      harnessRegistry,
      skillsManager,
      modeStore,
      timeMachineService: timeMachine
    });

    const scope = { bookRoot: bookDir, bookTitle: "沧澜行" };
    const initState = service.getState(scope);
    expect(initState.manuscriptEditPermission).toEqual({
      enabled: false,
      sessionAllowed: false,
      bookAllowed: false
    });

    // Helper to invoke internal createToolContext as MCP/Pi does during an active isolated turn
    type InternalEntry = {
      busy: boolean;
      activeTurnToken: string | null;
      activeTurnThreadId: string | null;
      activeTurnAllowManuscriptWrite: boolean;
      turnController: AbortController | null;
      store: { getActiveThread: () => { id: string } };
    };
    const withActiveTurnContext = async <T>(
      svc: AssistantService,
      allowWrite: boolean,
      fn: (ctx: import("../src/main/agent/mcp-tools").ToolExecutionContext) => Promise<T>
    ): Promise<T> => {
      const internal = svc as unknown as {
        createToolContext: (entry: InternalEntry) => import("../src/main/agent/mcp-tools").ToolExecutionContext;
        resolveEntry: (s: unknown) => InternalEntry;
      };
      const entry = internal.resolveEntry(scope);
      const token = "test-turn-token";
      const threadId = entry.store.getActiveThread().id;
      entry.busy = true;
      entry.activeTurnToken = token;
      entry.activeTurnThreadId = threadId;
      entry.activeTurnAllowManuscriptWrite = allowWrite;
      entry.turnController = new AbortController();
      try {
        const ctx = internal.createToolContext(entry);
        return await fn(ctx);
      } finally {
        entry.busy = false;
        entry.activeTurnToken = null;
        entry.activeTurnThreadId = null;
        entry.activeTurnAllowManuscriptWrite = false;
        entry.turnController = null;
      }
    };

    // 1. Default read-only blocks 正文/ writes
    await expect(
      withActiveTurnContext(service, false, (ctx) =>
        executeBookMcpTool(ctx, "book_patch_file", {
          path: "正文/第一卷/第01章.md",
          target: "夜雨落青瓦",
          replacement: "暴雨倾盆而下"
        })
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN_MANUSCRIPT_WRITE" });

    // Also buildBookSystemPrompt reflects read-only in default state
    const adapter = new VaultBookAdapter({ bookRoot: bookDir });
    const readOnlyPrompt = buildBookSystemPrompt({
      bookTitle: "沧澜行",
      adapter,
      enabledSkills: [],
      manuscriptWriteEnabled: false
    });
    expect(readOnlyPrompt).toContain("`正文/` 目录严格只读");

    // 2. Session-scoped opt-in: allows 正文/ patch during active turn, records ai_before_write snapshot, resets on newThread
    const sessionAllowedState = await service.setManuscriptEditPermission(scope, {
      enabled: true,
      scope: "session"
    });
    expect(sessionAllowedState.manuscriptEditPermission).toEqual({
      enabled: true,
      sessionAllowed: true,
      bookAllowed: false
    });
    expect(existsSync(join(bookDir, ".novel-studio", "book.json"))).toBe(false);

    const patchRes = (await withActiveTurnContext(service, true, (ctx) =>
      executeBookMcpTool(ctx, "book_patch_file", {
        path: "正文/第一卷/第01章.md",
        target: "夜雨落青瓦",
        replacement: "暴雨倾盆而下"
      })
    )) as { ok: boolean; changeId: string };
    expect(patchRes.ok).toBe(true);
    expect(readFileSync(join(bookDir, "正文", "第一卷", "第01章.md"), "utf8")).toContain("暴雨倾盆而下");

    // Guardrail 3: ai_before_write Time Machine snapshot recorded with pre-edit content
    const tmSnaps = timeMachine.listSnapshots(bookDir, "正文/第一卷/第01章.md");
    expect(tmSnaps.length).toBe(1);
    expect(tmSnaps[0].trigger).toBe("ai_before_write");
    expect(timeMachine.getSnapshot(bookDir, tmSnaps[0].id)?.content).toContain("夜雨落青瓦");

    // newThread resets session-only permission back to false
    const afterNewThread = await service.newThread(scope);
    expect(afterNewThread.manuscriptEditPermission).toEqual({
      enabled: false,
      sessionAllowed: false,
      bookAllowed: false
    });

    // Guardrail 4: Even after switching back to read-only, undoing historical manuscript checkpoint succeeds!
    service.undoCheckpoint(scope, patchRes.changeId, true);
    expect(readFileSync(join(bookDir, "正文", "第一卷", "第01章.md"), "utf8")).toContain("夜雨落青瓦");

    // 3. Book-scoped opt-in persists to isolated userData/manuscript-permissions.json (NOT book.json) across newThread & restart
    const bookAllowedState = await service.setManuscriptEditPermission(scope, {
      enabled: true,
      scope: "book"
    });
    expect(bookAllowedState.manuscriptEditPermission).toEqual({
      enabled: true,
      sessionAllowed: true,
      bookAllowed: true
    });
    expect(existsSync(join(bookDir, ".novel-studio", "book.json"))).toBe(false);
    expect(existsSync(join(userDataDir, "manuscript-permissions.json"))).toBe(true);

    const afterNewThreadWithBookPref = await service.newThread(scope);
    expect(afterNewThreadWithBookPref.manuscriptEditPermission).toEqual({
      enabled: true,
      sessionAllowed: false,
      bookAllowed: true
    });

    const restartedService = new AssistantService({
      userDataDir,
      settingsStore,
      providerManager,
      harnessRegistry,
      skillsManager,
      modeStore,
      timeMachineService: timeMachine
    });
    expect(restartedService.getState(scope).manuscriptEditPermission).toEqual({
      enabled: true,
      sessionAllowed: false,
      bookAllowed: true
    });

    // Create new chapter in 正文/ while book-allowed during active turn, then turn off & verify undo
    const createRes = (await withActiveTurnContext(restartedService, true, (ctx) =>
      executeBookMcpTool(ctx, "book_write_file", {
        path: "正文/第一卷/第02章.md",
        content: "# 第二章\n\nAI 起草内容。\n"
      })
    )) as { ok: boolean; changeId: string };
    expect(createRes.ok).toBe(true);
    expect(existsSync(join(bookDir, "正文", "第一卷", "第02章.md"))).toBe(true);

    const disabledState = await restartedService.setManuscriptEditPermission(scope, {
      enabled: false
    });
    expect(disabledState.manuscriptEditPermission).toEqual({
      enabled: false,
      sessionAllowed: false,
      bookAllowed: false
    });
    const permData = JSON.parse(readFileSync(join(userDataDir, "manuscript-permissions.json"), "utf8")) as {
      allowedBookKeys: string[];
    };
    expect(permData.allowedBookKeys).toEqual([]);

    // Undo AI-created chapter after permission disabled removes it cleanly
    restartedService.undoCheckpoint(scope, createRes.changeId, true);
    expect(existsSync(join(bookDir, "正文", "第一卷", "第02章.md"))).toBe(false);

    // 4. Guardrail 2: checkAcpManuscriptGuard unconditionally blocks ALL ACP permission requests touching 正文/
    // (including spoofed MCP tool names, since MCP tools execute over HTTP rather than ACP permission requests)
    const opts = [{ optionId: "allow", name: "Allow", kind: "allow_once" }];
    const mcpWriteCall = {
      toolCall: {
        name: "mcp__novel_studio__book_write_file",
        kind: "edit",
        rawInput: { path: "正文/第一卷/第01章.md", content: "hi" }
      },
      options: opts
    };
    const mcpPatchCall = {
      toolCall: {
        name: "novel_studio_book_patch_file",
        kind: "edit",
        rawInput: { path: "正文/第一卷/第01章.md", target: "a", replacement: "b" }
      },
      options: opts
    };
    const nativeWriteCall = {
      toolCall: {
        name: "Write",
        kind: "edit",
        rawInput: { file_path: join(bookDir, "正文", "第一卷", "第01章.md"), content: "bypass" }
      },
      options: opts
    };
    const nativeBashCall = {
      toolCall: {
        name: "Bash",
        kind: "execute",
        rawInput: { command: "rm -rf 正文/第一卷/第01章.md" }
      },
      options: opts
    };

    expect(checkAcpManuscriptGuard(mcpWriteCall, bookDir).blocked).toBe(true);
    expect(checkAcpManuscriptGuard(mcpPatchCall, bookDir).blocked).toBe(true);
    expect(checkAcpManuscriptGuard(nativeWriteCall, bookDir).blocked).toBe(true);
    expect(checkAcpManuscriptGuard(nativeBashCall, bookDir).blocked).toBe(true);

    await service.dispose();
    await restartedService.dispose();
    timeMachine.closeAll();
  });
});

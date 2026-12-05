import { afterEach, describe, expect, it } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type Usage
} from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { buildUserTurnPrompt } from "../src/main/agent/assistant-context";
import { AssistantService } from "../src/main/agent/assistant-service";
import { checkAcpManuscriptGuard } from "../src/main/agent/cli-drivers/acp-permission-guard";
import { parseWindowsCmdShimTarget } from "../src/main/agent/cli-drivers/binary-discovery";
import { parseClaudeStreamJsonLine } from "../src/main/agent/cli-drivers/claude-driver";
import { CliRegistry } from "../src/main/agent/cli-drivers/cli-registry";
import { parseCodexJsonlLine } from "../src/main/agent/cli-drivers/codex-driver";
import { HarnessRegistry } from "../src/main/agent/harness-registry";
import { SkillsManager } from "../src/main/agent/skills-manager";
import { ProviderManager } from "../src/main/llm/provider-presets";
import { StatelessExpansionRunner } from "../src/main/llm/stateless-expansion-runner";
import { SecretVault } from "../src/main/secret-vault";
import { AppSettingsStore } from "../src/main/workspace/app-settings-store";
import { CLI_DEFAULT_MODEL_ID, getChannelSafetyBadge } from "../src/shared/types";

const tempDirs: string[] = [];

const ZERO_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
};

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeNodeCliBinary(binDir: string, name: string, jsBody: string): string {
  const isWin = process.platform === "win32";
  const scriptPath = join(binDir, `${name}.mjs`);
  writeFileSync(scriptPath, jsBody, "utf8");
  if (isWin) {
    const cmdPath = join(binDir, `${name}.cmd`);
    writeFileSync(cmdPath, `@echo off\r\nset "dp0=%~dp0"\r\n"${process.execPath}" "%dp0%\\${name}.mjs" %*\r\n`, "utf8");
    return cmdPath;
  }
  const shPath = join(binDir, name);
  writeFileSync(shPath, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, "utf8");
  chmodSync(shPath, 0o755);
  return shPath;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("Milestone 3: Decoupled Channels, Multi-Protocol CLI Registry & Stateless Expansion", () => {
  it("migrates v0.1.0 settings, isolates assistantTarget vs expansionTarget, and never leaks deepseek-chat into external CLIs", () => {
    const dir = makeTempDir("ns-m3-settings-");
    const settingsPath = join(dir, "settings.json");

    writeFileSync(
      settingsPath,
      JSON.stringify({
        version: 1,
        activeProviderId: "deepseek",
        providerConfigs: { deepseek: { model: "deepseek-chat" } },
        activeHarnessId: "agy"
      }),
      "utf8"
    );

    const store = new AppSettingsStore({ settingsPath });
    const migrated = store.load();
    expect(migrated.assistantTarget).toEqual({
      kind: "external-cli",
      cliInstanceId: "agy",
      modelId: CLI_DEFAULT_MODEL_ID
    });
    expect(migrated.expansionTarget).toEqual({
      kind: "builtin-pi",
      providerId: "deepseek",
      modelId: "deepseek-chat"
    });
    expect(migrated.assistantModelByChannel?.["external-cli:agy"]).toBe(CLI_DEFAULT_MODEL_ID);
    expect(migrated.assistantModelByChannel?.["external-cli:codex"]).toBeUndefined();

    // Changing assistantTarget NEVER touches expansionTarget, and vice versa
    store.setChannelTarget("assistant", {
      kind: "external-cli",
      cliInstanceId: "codex",
      modelId: "gpt-5.4"
    });
    const afterAsst = store.load();
    expect(afterAsst.assistantTarget).toEqual({
      kind: "external-cli",
      cliInstanceId: "codex",
      modelId: "gpt-5.4"
    });
    expect(afterAsst.expansionTarget).toEqual({
      kind: "builtin-pi",
      providerId: "deepseek",
      modelId: "deepseek-chat"
    });

    // Changing expansionTarget to external CLI with empty modelId recalls only expansion's own default (never deepseek-chat)
    store.setChannelTarget("expansion", {
      kind: "external-cli",
      cliInstanceId: "claude",
      modelId: ""
    });
    const afterExp = store.load();
    expect(afterExp.expansionTarget).toEqual({
      kind: "external-cli",
      cliInstanceId: "claude",
      modelId: CLI_DEFAULT_MODEL_ID
    });
    expect(afterExp.assistantTarget?.cliInstanceId).toBe("codex");
    expect(afterExp.assistantTarget?.modelId).toBe("gpt-5.4");
    expect(afterExp.expansionModelByChannel?.["external-cli:claude"]).toBe(CLI_DEFAULT_MODEL_ID);
  });

  it("enforces acp-permission-guard on 正文/ writes/edits/shell while allowing non-manuscript & read-only tools", () => {
    const bookRoot = join(makeTempDir("ns-m3-guard-"), "my-book");

    const blockedWrite = checkAcpManuscriptGuard(
      {
        toolCall: {
          name: "edit_file",
          kind: "edit",
          locations: [{ path: "正文/第01章.md" }]
        },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "deny", name: "Deny", kind: "reject_once" }
        ]
      },
      bookRoot
    );
    expect(blockedWrite.blocked).toBe(true);
    expect(blockedWrite.outcome).toEqual({ outcome: "selected", optionId: "deny" });

    const blockedShell = checkAcpManuscriptGuard(
      {
        toolCall: {
          name: "bash",
          kind: "execute",
          rawInput: { command: "echo hijack > 正文/第02章.md" }
        },
        options: [{ optionId: "reject", name: "Reject", kind: "reject_always" }]
      },
      bookRoot
    );
    expect(blockedShell.blocked).toBe(true);
    expect(blockedShell.outcome).toEqual({ outcome: "selected", optionId: "reject" });

    const blockedMove = checkAcpManuscriptGuard(
      {
        toolCall: {
          name: "mv",
          kind: "move",
          locations: [{ path: "正文/第01章.md" }]
        },
        options: [{ optionId: "deny", name: "Deny", kind: "reject_once" }]
      },
      bookRoot
    );
    expect(blockedMove.blocked).toBe(true);

    const blockedTightShell = checkAcpManuscriptGuard(
      {
        toolCall: {
          name: "bash",
          kind: "execute",
          rawInput: { command: "echo hijack>正文/a.md" }
        },
        options: [{ optionId: "reject", name: "Reject", kind: "reject_always" }]
      },
      bookRoot
    );
    expect(blockedTightShell.blocked).toBe(true);

    // Symlink pointing into 正文/ must also be blocked via realpath resolution
    mkdirSync(join(bookRoot, "正文"), { recursive: true });
    symlinkSync(join(bookRoot, "正文"), join(bookRoot, "快捷方式"));
    const blockedSymlink = checkAcpManuscriptGuard(
      {
        toolCall: {
          name: "write_file",
          kind: "edit",
          locations: [{ path: "快捷方式/第01章.md" }]
        },
        options: [{ optionId: "deny", name: "Deny", kind: "reject_once" }]
      },
      bookRoot
    );
    expect(blockedSymlink.blocked).toBe(true);

    const allowedRead = checkAcpManuscriptGuard(
      {
        toolCall: {
          name: "read_file",
          kind: "read",
          locations: [{ path: "正文/第01章.md" }]
        },
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }]
      },
      bookRoot
    );
    expect(allowedRead.blocked).toBe(false);

    const allowedLoreWrite = checkAcpManuscriptGuard(
      {
        toolCall: {
          name: "write_file",
          kind: "edit",
          locations: [{ path: "设定/主角小传.md" }]
        },
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }]
      },
      bookRoot
    );
    expect(allowedLoreWrite.blocked).toBe(false);
  });

  it("parses codex JSONL, claude stream-json, and detects agy -32000 Authentication required", async () => {
    expect(parseCodexJsonlLine(JSON.stringify({ type: "reasoning", delta: "分析节奏" })).thoughtDelta).toBe(
      "分析节奏"
    );
    expect(
      parseCodexJsonlLine(
        JSON.stringify({
          type: "item.completed",
          item: { id: "m1", type: "agent_message", text: "成文建议" }
        })
      ).snapshotText
    ).toBe("成文建议");
    expect(
      parseCodexJsonlLine(
        JSON.stringify({ type: "error", message: "Reconnecting... 1/5" })
      ).transientError
    ).toContain("Reconnecting");
    expect(
      parseCodexJsonlLine(
        JSON.stringify({ type: "turn.failed", error: { message: "quota exceeded" } })
      ).error
    ).toBe("quota exceeded");

    expect(
      parseClaudeStreamJsonLine(
        JSON.stringify({
          type: "user",
          message: { content: [{ type: "tool_result", tool_use_id: "tu-1", is_error: false }] }
        })
      ).toolResult
    ).toEqual({ id: "tu-1", isError: false });

    expect(
      parseClaudeStreamJsonLine(
        JSON.stringify({
          type: "content_block_delta",
          delta: { type: "text_delta", text: "流式片段" }
        })
      ).textDelta
    ).toBe("流式片段");
    expect(
      parseClaudeStreamJsonLine(
        JSON.stringify({
          type: "assistant",
          message: { content: [{ type: "thinking", thinking: "推敲冲突" }, { type: "text", text: "完整段落" }] }
        })
      )
    ).toMatchObject({ thoughtDelta: "推敲冲突", snapshotText: "完整段落" });
    expect(
      parseClaudeStreamJsonLine(
        JSON.stringify({ type: "result", is_error: true, result: "Authentication required" })
      ).error
    ).toBe("Authentication required");

    // Mock agy returning -32000 Authentication required on session/new
    const dir = makeTempDir("ns-m3-agy-auth-");
    const binDir = join(dir, "bin");
    mkdirSync(binDir, { recursive: true });
    makeNodeCliBinary(
      binDir,
      "agy",
      `
import { createInterface } from "node:readline";
if (process.argv[2] === "models") { process.exit(1); }
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { version: "1.2.3" } } }) + "\\n");
  } else if (msg.method === "session/new") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "Authentication required" } }) + "\\n");
  }
});
`
    );

    const store = new AppSettingsStore({ settingsPath: join(dir, "settings.json") });
    const registry = new CliRegistry({
      settingsStore: store,
      env: { PATH: binDir, HOME: dir }
    });
    const probe = await registry.probeInstance("agy");
    expect(probe.status).toBe("auth_required");
    expect(probe.authHint).toBe("请在终端运行 agy 完成登录后重试");
  });

  it("supports custom CLI CRUD, safe shell:false headless execution, and ACP model probing + session/set_model", async () => {
    const dir = makeTempDir("ns-m3-custom-cli-");
    const binDir = join(dir, "bin");
    mkdirSync(binDir, { recursive: true });

    // Custom headless CLI mock verifying shell:false (does NOT evaluate $(echo INJECTED))
    const customHeadlessBin = makeNodeCliBinary(
      binDir,
      "my-headless",
      `
const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log("my-headless 0.9.0");
  process.exit(0);
}
console.log(JSON.stringify({ delta: "HEADLESS_OK:" + args.join("|") }));
`
    );

    // Custom ACP CLI mock supporting availableModels + session/set_model
    const kiroBin = makeNodeCliBinary(
      binDir,
      "kiro",
      `
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
let selectedModel = "default-kiro";
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { version: "2.0.0" } } });
  } else if (msg.method === "session/new") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: "kiro-s1",
        models: {
          currentModelId: "kiro-fast",
          availableModels: [
            { modelId: "kiro-fast", name: "Kiro Fast" },
            { modelId: "kiro-pro", name: "Kiro Pro" }
          ]
        }
      }
    });
  } else if (msg.method === "session/set_model") {
    selectedModel = msg.params?.modelId || selectedModel;
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
  } else if (msg.method === "session/prompt") {
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "kiro-s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "MODEL=" + selectedModel } } }
    });
    send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
  }
});
`
    );

    const store = new AppSettingsStore({ settingsPath: join(dir, "settings.json") });
    const registry = new CliRegistry({
      settingsStore: store,
      env: { PATH: binDir, HOME: dir }
    });

    // Reject preset ID collision
    expect(() =>
      registry.saveCustomCli({
        id: "agy",
        name: "Fake Agy",
        command: customHeadlessBin,
        protocol: "headless-cli",
        args: [],
        customModels: []
      })
    ).toThrow();

    registry.saveCustomCli({
      id: "my-headless",
      name: "My Headless CLI",
      command: customHeadlessBin,
      protocol: "headless-cli",
      args: ["-m", "{{model}}", "-p", "{{prompt}}"],
      customModels: ["mh-pro"],
      defaultModel: "mh-pro"
    });
    registry.saveCustomCli({
      id: "kiro",
      name: "Kiro CLI",
      command: kiroBin,
      protocol: "acp-stdio",
      args: ["--acp"],
      customModels: []
    });

    const kiroProbe = await registry.probeInstance("kiro");
    expect(kiroProbe.status).toBe("ready");
    expect(kiroProbe.models.map((m) => m.id)).toEqual(["kiro-fast", "kiro-pro"]);
    expect(kiroProbe.defaultModelId).toBe("kiro-fast");

    // Test headless execution with shell metacharacters preserved literally (shell:false)
    const mhInstance = registry.getInstance("my-headless", true)!;
    expect(mhInstance.available).toBe(true);
    const mhDriver = registry.getDriverForInstance("my-headless");
    let streamed = "";
    const mhRes = await mhDriver.runExpansion({
      instance: mhInstance,
      modelId: "mh-pro",
      systemPrompt: "sys",
      userPayloadJson: "$(echo SHELL_INJECTED)",
      scratchCwd: join(dir, "scratch"),
      signal: new AbortController().signal,
      onChunk: (c) => (streamed += c)
    });
    expect(mhRes.text).toContain("$(echo SHELL_INJECTED)");
    expect(mhRes.text).toContain("-m|mh-pro|-p|");
    expect(streamed).toContain("HEADLESS_OK");

    // Test ACP custom CLI model selection via session/set_model
    const kiroInstance = registry.getInstance("kiro", true)!;
    const kiroDriver = registry.getDriverForInstance("kiro");
    const kiroRes = await kiroDriver.runExpansion({
      instance: kiroInstance,
      modelId: "kiro-pro",
      systemPrompt: "sys",
      userPayloadJson: "{}",
      scratchCwd: join(dir, "scratch-kiro"),
      signal: new AbortController().signal,
      onChunk: () => {}
    });
    expect(kiroRes.text).toBe("MODEL=kiro-pro");

    // Delete custom CLI falls back cleanly
    store.setChannelTarget("assistant", { kind: "external-cli", cliInstanceId: "my-headless", modelId: "mh-pro" });
    registry.deleteCustomCli("my-headless");
    expect(registry.getInstance("my-headless")).toBeNull();
    expect(store.load().assistantTarget?.kind).toBe("builtin-pi");
  });

  it("runs StatelessExpansionRunner via builtin-pi or external-cli independently of AssistantService", async () => {
    const dir = makeTempDir("ns-m3-exp-runner-");
    const binDir = join(dir, "bin");
    mkdirSync(binDir, { recursive: true });

    const agyBin = makeNodeCliBinary(
      binDir,
      "agy",
      `
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
if (args[0] !== "acp") {
  console.error("Expected acp subcommand, got: " + JSON.stringify(args));
  process.exit(2);
}
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
let chosenModel = "";
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === "session/new") {
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "agy-exp-s1" } });
  } else if (msg.method === "session/set_model") {
    chosenModel = msg.params?.modelId || "";
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
  } else if (msg.method === "session/prompt") {
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "agy-exp-s1",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "AGY_ACP_EXPAND:" + chosenModel + ":" + args.join(" ") }
        }
      }
    });
    send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
  }
});
`
    );

    const store = new AppSettingsStore({ settingsPath: join(dir, "settings.json") });
    const vault = new SecretVault({ vaultPath: join(dir, "secrets.vault") });
    const providerManager = new ProviderManager(vault, store);
    providerManager.saveProfile({
      providerId: "openai",
      apiKey: "sk-exp-key",
      model: "gpt-4o",
      applyTo: "expansion"
    });

    // Assistant points to something completely different (e.g., unavailable codex)
    store.setChannelTarget("assistant", {
      kind: "external-cli",
      cliInstanceId: "codex",
      modelId: "gpt-5.4"
    });

    const registry = new CliRegistry({
      settingsStore: store,
      env: { PATH: binDir, HOME: dir, NOVEL_STUDIO_AGY_BIN: agyBin }
    });

    const mockStreamFn: StreamFn = (model) => {
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        const msg: AssistantMessage = {
          role: "assistant",
          content: [{ type: "text", text: `PI_EXPAND(${model.id})` }],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: ZERO_USAGE,
          stopReason: "stop",
          timestamp: Date.now()
        };
        stream.push({ type: "start", partial: msg });
        stream.push({ type: "text_delta", contentIndex: 0, delta: `PI_EXPAND(${model.id})`, partial: msg });
        stream.push({ type: "done", reason: "stop", message: msg });
      });
      return stream;
    };

    const runner = new StatelessExpansionRunner({
      settingsStore: store,
      providerManager,
      cliRegistry: registry,
      userDataDir: dir,
      streamFn: mockStreamFn
    });

    // 1. Builtin-Pi expansion succeeds even though assistantTarget is on an unavailable CLI
    const piOut = await runner.generate(
      {
        requestId: "exp-1",
        chapterTitle: "第01章",
        chapterText: "(AI: 扩写环境)",
        from: 0,
        to: 10,
        prompt: "扩写环境",
        useMaterials: false,
        cleanBefore: "",
        cleanAfter: "",
        materials: []
      },
      new AbortController().signal
    );
    expect(piOut.text).toBe("PI_EXPAND(gpt-4o)");

    // 2. Switch expansionTarget to agy -> runs isolated `agy acp --sandbox --include-default-customizations=false`
    store.setChannelTarget("expansion", {
      kind: "external-cli",
      cliInstanceId: "agy",
      modelId: "gemini-2.5-pro"
    });
    const agyOut = await runner.generate(
      {
        requestId: "exp-2",
        chapterTitle: "第01章",
        chapterText: "(AI: 扩写动作)",
        from: 0,
        to: 10,
        prompt: "扩写动作",
        useMaterials: false,
        cleanBefore: "",
        cleanAfter: "",
        materials: []
      },
      new AbortController().signal
    );
    expect(agyOut.text).toBe(
      "AGY_ACP_EXPAND:gemini-2.5-pro:acp --sandbox --include-default-customizations=false"
    );
    expect(existsSync(join(dir, "expansion-scratch"))).toBe(true);
    // Assistant target stayed untouched
    expect(store.load().assistantTarget?.cliInstanceId).toBe("codex");
  });

  it("injects bounded activeDocument context excerpt in buildUserTurnPrompt, resolves Windows cmd shims, and differentiates safety tiers", () => {
    const shimDir = makeTempDir("ns-win-shim-");
    mkdirSync(join(shimDir, "node_modules", "demo-cli"), { recursive: true });
    const realEntry = join(shimDir, "node_modules", "demo-cli", "index.js");
    writeFileSync(realEntry, "console.log('ok');", "utf8");
    const cmdShim = join(shimDir, "demo.cmd");
    writeFileSync(cmdShim, '@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe" "%dp0%\\node_modules\\demo-cli\\index.js" %*\r\n)\r\n', "utf8");
    expect(parseWindowsCmdShimTarget(cmdShim)).toBe(realEntry);

    const lines = Array.from({ length: 120 }, (_, i) => `第${i + 1}行：夜色笼罩着雾港长街与老式煤气灯。`);
    const prompt = buildUserTurnPrompt(null, {
      text: "请帮我检查这段节奏",
      activeDocument: {
        relPath: "正文/第03章.md",
        content: lines.join("\n"),
        cursorLine: 60,
        dirty: true
      }
    });

    expect(prompt).toContain("【当前打开文档：正文/第03章.md");
    expect(prompt).toContain("未保存缓冲区");
    expect(prompt).toContain("第60行：");
    expect(prompt.length).toBeLessThan(3400);

    const strictBadge = getChannelSafetyBadge({ kind: "builtin-pi" });
    const extBadge = getChannelSafetyBadge({ kind: "external-cli", cliInstanceId: "agy" }, "acp-stdio");
    const codexBadge = getChannelSafetyBadge({ kind: "external-cli", cliInstanceId: "codex" }, "headless-cli");
    const headlessBadge = getChannelSafetyBadge({ kind: "external-cli", cliInstanceId: "codebuddy" }, "headless-cli");
    expect(strictBadge.tier).toBe("sandbox-strict");
    expect(strictBadge.badgeLabel).toContain("正文只读");
    expect(extBadge.tier).toBe("external-cli");
    expect(extBadge.badgeLabel).toContain("外部工具协同");
    expect(codexBadge.detail).toContain("正文只读保护");
    expect(headlessBadge.tier).toBe("external-cli");
    expect(headlessBadge.badgeLabel).toContain("自定义命令行工具");

    // Verify AssistantService reports accurate activeModel (no deepseek-chat leakage)
    const dir = makeTempDir("ns-m3-asst-state-");
    const store = new AppSettingsStore({ settingsPath: join(dir, "settings.json") });
    store.setChannelTarget("assistant", {
      kind: "external-cli",
      cliInstanceId: "agy",
      modelId: CLI_DEFAULT_MODEL_ID
    });
    const svc = new AssistantService({
      userDataDir: dir,
      settingsStore: store,
      providerManager: new ProviderManager(new SecretVault({ vaultPath: join(dir, "v.vault") }), store),
      harnessRegistry: new HarnessRegistry({ userDataDir: dir }),
      cliRegistry: new CliRegistry({ settingsStore: store, env: { PATH: "", HOME: dir } }),
      skillsManager: new SkillsManager(join(dir, "skills"))
    });
    const state = svc.getState();
    expect(state.activeModel).toBe("CLI 默认模型");
    expect(state.activeModel).not.toContain("deepseek");
    expect(state.activeTarget?.cliInstanceId).toBe("agy");
  });
});

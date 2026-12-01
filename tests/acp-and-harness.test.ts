import { afterEach, describe, expect, it } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AcpClient, buildAcpChildEnv } from "../src/main/agent/acp-client";
import { HarnessRegistry } from "../src/main/agent/harness-registry";
import { AppSettingsStore } from "../src/main/workspace/app-settings-store";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("ACP Client & Cross-Platform Harness Registry", () => {
  it("completes ACP handshake, streaming text/thought/tool updates, permission routing, and cancellation", async () => {
    const dir = makeTempDir("ns-m3-acp-");
    const mockScript = join(dir, "mock-acp.mjs");
    writeFileSync(
      mockScript,
      `
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
let activeCancel = false;

rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
  } else if (msg.method === "session/new") {
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "sess-1" } });
  } else if (msg.method === "session/cancel") {
    activeCancel = true;
  } else if (msg.method === "session/prompt") {
    const text = msg.params?.prompt?.[0]?.text || "";
    if (text.includes("SLOW_TURN")) {
      activeCancel = false;
      const timer = setInterval(() => {
        if (activeCancel) {
          clearInterval(timer);
          send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "cancelled" } });
        }
      }, 20);
      return;
    }
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "sess-1", update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "思考中..." } } }
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "sess-1", update: { sessionUpdate: "tool_call", toolCallId: "tc-1", title: "读取设定", kind: "read", status: "in_progress" } }
    });
    send({
      jsonrpc: "2.0",
      id: 9001,
      method: "session/request_permission",
      params: {
        sessionId: "sess-1",
        toolCall: { toolCallId: "tc-1", name: "book_read_file", kind: "read" },
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }]
      }
    });
    // Wait briefly then inspect permission reply via global listener
    process._pendingPromptId = msg.id;
  } else if (!msg.method && msg.id === 9001) {
    const promptId = process._pendingPromptId;
    const outcome = msg.result?.outcome?.outcome;
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "sess-1", update: { sessionUpdate: "tool_call_update", toolCallId: "tc-1", title: "读取设定", status: outcome === "selected" ? "completed" : "failed" } }
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "结果:" + outcome } } }
    });
    send({ jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn" } });
  }
});
`,
      "utf8"
    );

    const updates: string[] = [];
    let allowPermission = true;

    const client = new AcpClient({
      command: process.execPath,
      args: [mockScript],
      cwd: join(dir, "cwd"),
      onUpdate: (_sid, upd) => {
        if (upd.sessionUpdate) updates.push(upd.sessionUpdate);
      },
      onPermissionRequest: async (params) => {
        const opt = allowPermission
          ? params.options?.find((o) => o.kind === "allow_once")
          : params.options?.find((o) => o.kind === "reject_once");
        return opt ? { outcome: "selected", optionId: opt.optionId } : { outcome: "cancelled" };
      }
    });

    try {
      await client.initialize();
      expect(client.capabilities.loadSession).toBe(true);
      const { sessionId } = await client.newSession({});
      expect(sessionId).toBe("sess-1");

      const res1 = await client.prompt(sessionId, "Hello");
      expect(res1.thought).toBe("思考中...");
      expect(res1.text).toBe("结果:selected");
      expect(updates).toContain("agent_thought_chunk");
      expect(updates).toContain("tool_call");
      expect(updates).toContain("tool_call_update");
      expect(updates).toContain("agent_message_chunk");

      allowPermission = false;
      const res2 = await client.prompt(sessionId, "Hello again");
      expect(res2.text).toBe("结果:selected");

      // Test AbortSignal cancellation on slow turn
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 50);
      await expect(client.prompt(sessionId, "SLOW_TURN", { signal: ac.signal })).rejects.toThrow();
    } finally {
      await client.close();
      expect(client.isRunning).toBe(false);
    }
  });

  it("generates isolated opencode.json with env placeholders and probes PATH binaries without bundled opencode", () => {
    const dir = makeTempDir("ns-m3-harness-");
    const userDataDir = join(dir, "userData");
    const pathBinDir = join(dir, "path-bin");
    mkdirSync(pathBinDir, { recursive: true });

    const makeExec = (folder: string, name: string, windowsExtension = ".cmd") => {
      const isWindows = process.platform === "win32";
      const file = join(folder, isWindows ? `${name}${windowsExtension}` : name);
      writeFileSync(file, "", "utf8");
      if (!isWindows) chmodSync(file, 0o755);
      return file;
    };

    const geminiBin = makeExec(pathBinDir, "gemini");
    const claudeBin = makeExec(pathBinDir, "claude");
    const codexBin = makeExec(pathBinDir, "codex");
    const agyBin = makeExec(pathBinDir, "agy");

    const registry = new HarnessRegistry({
      userDataDir,
      env: { PATH: pathBinDir, HOME: dir }
    });

    const detected = registry.detectAll(true);
    expect(detected.find((d) => d.id === "builtin-pi")?.available).toBe(true);
    expect(detected.find((d) => d.id === "builtin-pi")?.source).toBe("builtin-pi");
    expect((detected as Array<{ id: string }>).some((d) => d.id === "opencode-bundled")).toBe(false);
    expect((detected as Array<{ id: string }>).some((d) => d.id === "direct")).toBe(false);
    expect(detected.find((d) => d.id === "gemini")?.commandPath).toBe(geminiBin);
    expect(detected.find((d) => d.id === "claude")?.commandPath).toBe(claudeBin);
    expect(detected.find((d) => d.id === "codex")?.commandPath).toBe(codexBin);
    expect(detected.find((d) => d.id === "agy")?.commandPath).toBe(agyBin);

    const isolated = registry.writeIsolatedOpencodeConfig({
      providerId: "deepseek",
      protocol: "openai",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      hasApiKey: true,
      apiKey: "sk-super-secret-plaintext",
      mcpUrl: "http://127.0.0.1:45678",
      mcpToken: "secret-mcp-token"
    });

    expect(existsSync(isolated.configPath)).toBe(true);
    const configRaw = readFileSync(isolated.configPath, "utf8");
    expect(configRaw).toContain("{env:NOVEL_STUDIO_PROVIDER_KEY}");
    expect(configRaw).toContain("{env:NOVEL_STUDIO_MCP_TOKEN}");
    expect(configRaw).not.toContain("sk-super-secret-plaintext");
    expect(configRaw).not.toContain("secret-mcp-token");
    expect(isolated.envVars.OPENCODE_CONFIG_DIR).toBe(isolated.configDir);
    expect(isolated.envVars.OPENCODE_CONFIG).toBe(isolated.configPath);
    expect(isolated.envVars.OPENCODE_PURE).toBe("1");
    expect(isolated.envVars.OPENCODE_DISABLE_PROJECT_CONFIG).toBe("1");
    expect(isolated.envVars.OPENCODE_DISABLE_AUTOUPDATE).toBe("1");
    expect(isolated.envVars.HOME).toBe(isolated.envVars.USERPROFILE);
    expect(isolated.envVars.XDG_CONFIG_HOME).toBe(isolated.configDir);
    expect(isolated.envVars.APPDATA).toBe(isolated.configDir);
    expect(isolated.envVars.XDG_DATA_HOME).toBeTruthy();
    expect(isolated.envVars.LOCALAPPDATA).toBe(isolated.envVars.XDG_DATA_HOME);
    expect(isolated.envVars.XDG_STATE_HOME).toBeTruthy();
    expect(isolated.envVars.XDG_CACHE_HOME).toBeTruthy();
    expect(isolated.envVars.OPENCODE_CONFIG_CONTENT).toContain("{env:NOVEL_STUDIO_PROVIDER_KEY}");
    expect(isolated.envVars.OPENCODE_CONFIG_CONTENT).toContain("{env:NOVEL_STUDIO_MCP_TOKEN}");
    expect(isolated.envVars.OPENCODE_CONFIG_CONTENT).not.toContain("sk-super-secret-plaintext");
    expect(isolated.envVars.OPENCODE_CONFIG_CONTENT).not.toContain("secret-mcp-token");
    expect(isolated.envVars.OPENCODE_PERMISSION).toBeTruthy();
    expect(isolated.envVars.NOVEL_STUDIO_PROVIDER_KEY).toBe("sk-super-secret-plaintext");
    expect(isolated.envVars.NOVEL_STUDIO_MCP_TOKEN).toBe("secret-mcp-token");

    // C1: chat mode locks down built-in write/exec/network tools and allows MCP + skills
    const skillsDir = join(dir, "session-skills");
    const chatIsolated = registry.writeIsolatedOpencodeConfig({
      providerId: "deepseek",
      protocol: "openai",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      hasApiKey: true,
      apiKey: "sk-chat",
      mcpUrl: "http://127.0.0.1:45678",
      mcpToken: "tok",
      mode: "chat",
      readOnlySkillsDir: skillsDir
    });
    const chatCfg = JSON.parse(readFileSync(chatIsolated.configPath, "utf8")) as {
      permission: Record<string, unknown>;
      mcp?: Record<string, unknown>;
    };
    expect(chatCfg.permission["*"]).toBe("deny");
    expect(chatCfg.permission.edit).toBe("deny");
    expect(chatCfg.permission.write).toBe("deny");
    expect(chatCfg.permission.bash).toBe("deny");
    expect(chatCfg.permission["novel-studio_*"]).toBe("allow");
    expect(chatCfg.permission.skill).toBe("allow");
    const readPerm = chatCfg.permission.read as Record<string, string>;
    expect(readPerm["*"]).toBe("deny");
    expect(Object.values(readPerm)).toContain("allow");

    // C1: expansion mode locks all permissions ("*": "deny") and registers no MCP
    const expIsolated = registry.writeIsolatedOpencodeConfig({
      providerId: "deepseek",
      protocol: "openai",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      hasApiKey: true,
      apiKey: "sk-exp",
      mcpUrl: "http://127.0.0.1:45678",
      mcpToken: "tok",
      mode: "expansion"
    });
    const expCfg = JSON.parse(readFileSync(expIsolated.configPath, "utf8")) as {
      permission: Record<string, unknown>;
      mcp?: Record<string, unknown>;
    };
    expect(expCfg.permission).toEqual({ "*": "deny" });
    expect(expCfg.mcp).toBeUndefined();

    // Auto resolves to builtin-pi regardless of key state and NEVER auto-selects 3rd-party CLI
    expect(registry.resolveHarness("auto", true)).toBe("builtin-pi");
    expect(registry.resolveHarness("auto", false)).toBe("builtin-pi");
    expect(registry.resolveFirstAvailableAcpHarness()).toBeNull();

    const thirdPartyOnlyDir = makeTempDir("ns-m3-3p-only-");
    const tpBinDir = join(thirdPartyOnlyDir, "bin");
    mkdirSync(tpBinDir, { recursive: true });
    makeExec(tpBinDir, "claude");
    makeExec(tpBinDir, "codex");
    makeExec(tpBinDir, "gemini");
    makeExec(tpBinDir, "agy");
    const tpRegistry = new HarnessRegistry({
      userDataDir: join(thirdPartyOnlyDir, "ud"),
      env: { PATH: tpBinDir, HOME: thirdPartyOnlyDir }
    });
    expect(tpRegistry.resolveHarness("auto", false)).toBe("builtin-pi");
    expect(tpRegistry.resolveFirstAvailableAcpHarness()).toBeNull();
    // Explicit manual selection of third-party CLI remains allowed
    expect(tpRegistry.resolveHarness("claude", false)).toBe("claude");

    // Auto NEVER auto-selects opencode-system; strips OPENCODE_* from parent env
    const sysOnlyDir = makeTempDir("ns-m3-sys-only-");
    const sysBinDir = join(sysOnlyDir, "bin");
    mkdirSync(sysBinDir, { recursive: true });
    makeExec(sysBinDir, "opencode");
    const sysRegistry = new HarnessRegistry({
      userDataDir: join(sysOnlyDir, "ud"),
      env: { PATH: sysBinDir, HOME: sysOnlyDir }
    });
    expect(sysRegistry.resolveHarness("auto", false)).toBe("builtin-pi");
    expect(sysRegistry.resolveFirstAvailableAcpHarness()).toBeNull();
    expect(sysRegistry.resolveHarness("opencode-system", false)).toBe("opencode-system");

    // Legacy v0.1.0 settings activeHarnessId ("direct" / "opencode-bundled") migrate cleanly to "auto"
    const settingsPath = join(dir, "legacy-settings.json");
    writeFileSync(settingsPath, JSON.stringify({ version: 1, activeHarnessId: "direct" }), "utf8");
    const settingsStore = new AppSettingsStore({ settingsPath });
    expect(settingsStore.load().activeHarnessId).toBe("auto");
    writeFileSync(settingsPath, JSON.stringify({ version: 1, activeHarnessId: "opencode-bundled" }), "utf8");
    expect(settingsStore.load().activeHarnessId).toBe("auto");
    settingsStore.update({ activeHarnessId: "builtin-pi" });
    expect(settingsStore.load().activeHarnessId).toBe("builtin-pi");

    const launchSpec = sysRegistry.buildAcpLaunchSpec("opencode-system", {
      providerId: "deepseek",
      protocol: "openai",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      hasApiKey: true,
      apiKey: "sk-sys",
      mode: "chat"
    });
    expect(launchSpec?.stripEnvPrefixes).toEqual(["OPENCODE_"]);

    const childEnv = buildAcpChildEnv(
      {
        PATH: "/usr/bin",
        OPENCODE_CONFIG: "/leaked/user/opencode.json",
        opencode_custom: "leaked",
        OPENCODE_API_KEY: "leaked-key",
        ELECTRON_RUN_AS_NODE: "1"
      },
      launchSpec?.envVars,
      launchSpec?.stripEnvPrefixes
    );
    expect(childEnv.opencode_custom).toBeUndefined();
    expect(childEnv.OPENCODE_API_KEY).toBeUndefined();
    expect(childEnv.OPENCODE_CONFIG).toBe(launchSpec?.envVars.OPENCODE_CONFIG);
    expect(childEnv.ELECTRON_RUN_AS_NODE).toBeUndefined();
  });
});

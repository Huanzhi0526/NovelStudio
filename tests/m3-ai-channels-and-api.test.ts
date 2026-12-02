import { afterEach, describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type SimpleStreamOptions,
  type Usage
} from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { CliRegistry } from "../src/main/agent/cli-drivers/cli-registry";
import {
  normalizeCliModels,
  resolveEffectiveCliModelAndEffort,
  resolveNormalizedSelectionForUi
} from "../src/main/agent/cli-drivers/model-normalizer";
import { ApiConnectionManager } from "../src/main/llm/api-connection-manager";
import { createPiModelFromConnection } from "../src/main/llm/pi-model-factory";
import { ProviderManager } from "../src/main/llm/provider-presets";
import { StatelessExpansionRunner } from "../src/main/llm/stateless-expansion-runner";
import { SecretVault } from "../src/main/secret-vault";
import { AppSettingsStore } from "../src/main/workspace/app-settings-store";
import { sanitizeExpansionPrefs } from "../src/main/workspace/settings-migration";
import type { CliModelOption } from "../src/shared/types";

const tempDirs: string[] = [];
const openServers: Server[] = [];

const ZERO_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
};

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeNodeCliBinary(binDir: string, name: string, jsBody: string): string {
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

afterEach(async () => {
  while (openServers.length > 0) {
    const srv = openServers.pop()!;
    srv.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("v0.3.0 Milestone 3: Model Normalizer, agy-driver, ApiConnectionManager & Effort Passthrough", () => {
  it("normalizes agy model×effort cartesian variants into single base models and resolves back accurately", () => {
    const rawAgy: CliModelOption[] = [
      { id: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)", source: "probed" },
      { id: "gemini-4-neon-medium", name: "Gemini 4 Neon (Medium)", source: "probed" },
      { id: "gemini-4-neon-high", name: "Gemini 4 Neon (High)", source: "probed" },
      { id: "gemini-4-neon-xhigh", name: "Gemini 4 Neon (XHigh)", source: "probed" },
      { id: "gemini-2.5-flash", name: "Gemini 2.5 Flash", source: "probed" }
    ];

    const normalized = normalizeCliModels("agy", rawAgy);
    expect(normalized).toHaveLength(2);
    expect(normalized[0]).toEqual({
      id: "gemini-4-neon",
      name: "Gemini 4 Neon",
      supportedEfforts: ["low", "medium", "high", "xhigh"],
      variantIdByEffort: {
        low: "gemini-4-neon-low",
        medium: "gemini-4-neon-medium",
        high: "gemini-4-neon-high",
        xhigh: "gemini-4-neon-xhigh"
      }
    });
    expect(normalized[1].id).toBe("gemini-2.5-flash");
    expect(normalized[1].supportedEfforts).toEqual(["off", "low", "medium", "high"]);

    expect(
      resolveEffectiveCliModelAndEffort("agy", rawAgy, "gemini-4-neon", "xhigh")
    ).toEqual({ effectiveModelId: "gemini-4-neon-xhigh" });

    expect(
      resolveEffectiveCliModelAndEffort("agy", rawAgy, "gemini-4-neon", "default")
    ).toEqual({ effectiveModelId: "gemini-4-neon-medium" });

    // Legacy saved variant ID maps back to base + effort in UI
    expect(
      resolveNormalizedSelectionForUi(normalized, "gemini-4-neon-high")
    ).toEqual({ baseModelId: "gemini-4-neon", effort: "high" });

    // Non-variant base model passes --effort through
    const baseOnly: CliModelOption[] = [{ id: "gemini-2.5-pro", name: "Gemini 2.5 Pro", source: "probed" }];
    expect(
      resolveEffectiveCliModelAndEffort("agy", baseOnly, "gemini-2.5-pro", "high")
    ).toEqual({ effectiveModelId: "gemini-2.5-pro", effectiveEffort: "high" });

    // Codex models get standard low/medium/high efforts
    const codexNormalized = normalizeCliModels("codex", [
      { id: "gpt-5.4", name: "GPT-5.4", source: "curated" }
    ]);
    expect(codexNormalized[0].supportedEfforts).toEqual(["low", "medium", "high"]);
  });

  it("routes agy-driver expansion through isolated ACP with model/effort passthrough and zero MCP tools", async () => {
    const dir = makeTempDir("ns-m3-agy-driver-");
    const binDir = join(dir, "bin");
    mkdirSync(binDir, { recursive: true });

    const agyBin = makeNodeCliBinary(
      binDir,
      "agy",
      `
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
if (args[0] !== "acp") {
  console.error("Unexpected non-ACP agy invocation: " + JSON.stringify(args));
  process.exit(2);
}
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
let chosenModel = "";
let chosenEffort = "";
let mcpCount = -1;
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === "session/new") {
    mcpCount = Array.isArray(msg.params?.mcpServers) ? msg.params.mcpServers.length : -1;
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: "agy-s1",
        models: {
          availableModels: [
            { id: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)" },
            { id: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" }
          ]
        },
        configOptions: [
          {
            id: "thought_level",
            currentValue: "high",
            options: [{ value: "low" }, { value: "medium" }, { value: "high" }, { value: "xhigh" }]
          }
        ]
      }
    });
  } else if (msg.method === "session/set_model") {
    chosenModel = msg.params?.modelId || "";
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
  } else if (msg.method === "session/set_config_option") {
    if (msg.params?.configId === "thought_level") {
      chosenEffort = msg.params?.value || "";
    }
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
  } else if (msg.method === "session/prompt") {
    const promptLen = (msg.params?.prompt?.[0]?.text || "").length;
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "agy-s1",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: {
            type: "text",
            text: "ACP_OK:" + chosenModel + ":" + chosenEffort + ":mcp=" + mcpCount + ":len=" + promptLen
          }
        }
      }
    });
    send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
  }
});
`
    );

    const store = new AppSettingsStore({ settingsPath: join(dir, "settings.json") });
    const registry = new CliRegistry({
      settingsStore: store,
      env: { PATH: binDir, HOME: dir, NOVEL_STUDIO_AGY_BIN: agyBin }
    });

    // Probe populates raw variant models
    const probe = await registry.probeInstance("agy");
    expect(probe.status).toBe("ready");
    expect(probe.models.map((m) => m.id)).toEqual(["gemini-4-neon-low", "gemini-4-neon-high"]);

    const instance = registry.getInstance("agy", false)!;
    const driver = registry.getDriverForInstance("agy");

    // 1. Short prompt with variant match -> resolves gemini-4-neon + high => session/set_model gemini-4-neon-high
    const shortRes = await driver.runExpansion({
      instance,
      modelId: "gemini-4-neon",
      reasoningEffort: "high",
      systemPrompt: "SYS",
      userPayloadJson: JSON.stringify({ task: "写风声" }),
      scratchCwd: join(dir, "scratch-1"),
      signal: new AbortController().signal,
      onChunk: () => {}
    });
    expect(shortRes.text).toMatch(/^ACP_OK:gemini-4-neon-high::mcp=0:len=/);

    // 2. Non-variant model with explicit effort -> passes thought_level=medium via session/set_config_option
    const effortRes = await driver.runExpansion({
      instance,
      modelId: "gemini-2.5-pro",
      reasoningEffort: "medium",
      systemPrompt: "SYS",
      userPayloadJson: JSON.stringify({ task: "写夜景" }),
      scratchCwd: join(dir, "scratch-2"),
      signal: new AbortController().signal,
      onChunk: () => {}
    });
    expect(effortRes.text).toMatch(/^ACP_OK:gemini-2\.5-pro:medium:mcp=0:len=/);

    // 3. Long prompt (> 6000 chars) also runs cleanly over isolated ACP
    const longRes = await driver.runExpansion({
      instance,
      modelId: "gemini-4-neon",
      reasoningEffort: "low",
      systemPrompt: "SYS",
      userPayloadJson: "字".repeat(6200),
      scratchCwd: join(dir, "scratch-3"),
      signal: new AbortController().signal,
      onChunk: () => {}
    });
    expect(longRes.text).toMatch(/^ACP_OK:gemini-4-neon-low::mcp=0:len=6\d{3}$/);

    // 4. Codex driver forwards -c model_reasoning_effort=<level>
    const codexBin = makeNodeCliBinary(
      binDir,
      "codex",
      `
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("codex 1.0"); process.exit(0); }
console.log(JSON.stringify({ type: "agent_message", delta: "CODEX_ARGS=" + args.join(" ") }));
`
    );
    const codexRegistry = new CliRegistry({
      settingsStore: store,
      env: { PATH: binDir, HOME: dir, OPENAI_API_KEY: "sk-codex-test" }
    });
    const codexInst = codexRegistry.getInstance("codex", true)!;
    expect(codexInst.commandPath).toBe(codexBin);
    const codexRes = await codexRegistry.getDriverForInstance("codex").runExpansion({
      instance: codexInst,
      modelId: "gpt-5.4",
      reasoningEffort: "high",
      systemPrompt: "SYS",
      userPayloadJson: "{}",
      scratchCwd: join(dir, "scratch-codex"),
      signal: new AbortController().signal,
      onChunk: () => {}
    });
    expect(codexRes.text).toContain("-m gpt-5.4 -c model_reasoning_effort=high");
  });

  it("migrates only configured v0.2.0 presets, fetches live /v1/models & Ollama tags, and tests connections", async () => {
    const dir = makeTempDir("ns-m3-api-conn-");
    const settingsPath = join(dir, "settings.json");
    const vaultPath = join(dir, "secrets.vault");

    // Seed legacy v0.2.0 config: deepseek customized + openai key saved (remaining 8 presets untouched)
    writeFileSync(
      settingsPath,
      JSON.stringify({
        version: 1,
        activeProviderId: "deepseek",
        providerConfigs: {
          deepseek: { model: "deepseek-reasoner" }
        },
        activeHarnessId: "builtin-pi",
        assistantTarget: {
          kind: "builtin-pi",
          providerId: "deepseek",
          modelId: "deepseek-reasoner"
        }
      }),
      "utf8"
    );
    const vault = new SecretVault({ vaultPath });
    vault.set("provider:openai:apiKey", "sk-legacy-openai-123456");

    const store = new AppSettingsStore({ settingsPath });
    const manager = new ApiConnectionManager(vault, store);

    const migrated = manager.listConnections();
    expect(migrated.map((c) => c.id)).toEqual(["deepseek", "openai"]);
    expect(migrated.find((c) => c.id === "openai")?.hasApiKey).toBe(true);
    expect(migrated.find((c) => c.id === "openai")?.maskedApiKey).toBe("sk-l***3456");
    expect(migrated.find((c) => c.id === "deepseek")?.defaultModel).toBe("deepseek-reasoner");
    // Unconfigured presets (kimi, zhipu, siliconflow, etc.) are NOT generated
    expect(migrated).toHaveLength(2);
    expect(store.load().assistantTarget?.connectionId).toBe("deepseek");

    // Brand new empty user migrates to [] (zero cards)
    const emptyDir = makeTempDir("ns-m3-api-empty-");
    const emptyMgr = new ApiConnectionManager(
      new SecretVault({ vaultPath: join(emptyDir, "v.vault") }),
      new AppSettingsStore({ settingsPath: join(emptyDir, "s.json") })
    );
    expect(emptyMgr.listConnections()).toEqual([]);

    // Mock HTTP server for OpenAI / Anthropic / Ollama model fetching & chat test
    const server = createServer((req, res) => {
      if (req.method === "GET" && req.url === "/v1/models") {
        if (req.headers["x-api-key"] === "sk-ant-valid" && req.headers["anthropic-version"] === "2023-06-01") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              data: [{ id: "claude-opus-4-1" }, { id: "claude-sonnet-4-5" }]
            })
          );
          return;
        }
        if (req.headers.authorization === "Bearer sk-openai-valid") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              data: [{ id: "o3" }, { id: "gpt-4.1" }, { id: "o3" }]
            })
          );
          return;
        }
        res.writeHead(404).end();
        return;
      }

      if (req.method === "GET" && req.url === "/api/tags") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            models: [{ name: "qwen2.5:14b" }, { name: "llama3.3:70b" }]
          })
        );
        return;
      }

      if (req.method === "POST" && req.url === "/v1/chat/completions") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: "OK" } }]
          })
        );
        return;
      }

      res.writeHead(404).end();
    });
    openServers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as AddressInfo).port;

    // 1. OpenAI-compatible fetchModels
    const openaiModels = await manager.fetchModels({
      protocol: "openai",
      baseUrl: `http://127.0.0.1:${port}`,
      apiKey: "sk-openai-valid"
    });
    expect(openaiModels.models).toEqual(["gpt-4.1", "o3"]);

    // 2. Anthropic fetchModels
    const antModels = await manager.fetchModels({
      protocol: "anthropic",
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: "sk-ant-valid"
    });
    expect(antModels.models).toEqual(["claude-opus-4-1", "claude-sonnet-4-5"]);

    // 3. Ollama fallback to /api/tags when /v1/models returns 404
    const ollamaModels = await manager.fetchModels({
      protocol: "ollama",
      baseUrl: `http://127.0.0.1:${port}/v1`
    });
    expect(ollamaModels.models).toEqual(["llama3.3:70b", "qwen2.5:14b"]);

    // 4. Reject insecure remote HTTP URL
    await expect(
      manager.fetchModels({
        protocol: "openai",
        baseUrl: "http://remote.example.com/v1",
        apiKey: "sk-123"
      })
    ).rejects.toThrow(/HTTPS/);

    // 5. Save connection, verify secret isolation, testConnection, and deleteConnection
    const afterSave = manager.saveConnection({
      name: "本地代理",
      protocol: "openai",
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: "sk-secret-never-in-settings",
      enabledModels: ["gpt-4.1", "o3"],
      defaultModel: "o3",
      applyTo: "expansion"
    });
    const customConn = afterSave.find((c) => c.name === "本地代理")!;
    expect(customConn.hasApiKey).toBe(true);
    expect(readFileSync(settingsPath, "utf8")).not.toContain("sk-secret-never-in-settings");

    const testRes = await manager.testConnection({
      id: customConn.id,
      protocol: "openai",
      baseUrl: customConn.baseUrl,
      model: "o3"
    });
    expect(testRes.ok).toBe(true);

    const afterDelete = manager.deleteConnection(customConn.id);
    expect(afterDelete.some((c) => c.id === customConn.id)).toBe(false);
  });

  it("maps explicit reasoningEffort to Pi ThinkingLevel and passes it through StatelessExpansionRunner, with double-bracket default", async () => {
    // 1. Default expansionSyntax is "double"
    expect(sanitizeExpansionPrefs({})?.syntax).toBe("double");

    // 2. Pi ThinkingLevel mapping
    const baseConn = {
      id: "ds",
      name: "DeepSeek",
      protocol: "openai" as const,
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-reasoner",
      apiKey: "sk-ds",
      hasApiKey: true
    };
    expect(createPiModelFromConnection(baseConn, "default").thinkingLevel).toBe("medium");
    expect(createPiModelFromConnection(baseConn, "off").thinkingLevel).toBe("off");
    // Pi SDK requires model.reasoning === true to emit explicit disable parameters when thinkingLevel === "off".
    expect(createPiModelFromConnection(baseConn, "off").model.reasoning).toBe(true);
    expect(createPiModelFromConnection(baseConn, "xhigh").thinkingLevel).toBe("xhigh");

    const nonReasonConn = { ...baseConn, model: "gpt-4o" };
    expect(createPiModelFromConnection(nonReasonConn, undefined).thinkingLevel).toBe("off");
    expect(createPiModelFromConnection(nonReasonConn, "high").thinkingLevel).toBe("high");
    expect(createPiModelFromConnection(nonReasonConn, "high").model.reasoning).toBe(true);

    // 3. StatelessExpansionRunner passes reasoningEffort to Pi StreamFn
    const dir = makeTempDir("ns-m3-exp-effort-");
    const store = new AppSettingsStore({ settingsPath: join(dir, "settings.json") });
    const vault = new SecretVault({ vaultPath: join(dir, "v.vault") });
    const providerManager = new ProviderManager(vault, store);
    const apiConnManager = new ApiConnectionManager(vault, store);
    apiConnManager.saveConnection({
      id: "custom-openai",
      name: "Custom OpenAI",
      protocol: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-exp",
      enabledModels: ["o3"],
      defaultModel: "o3",
      applyTo: "expansion"
    });
    store.setChannelTarget("expansion", {
      kind: "builtin-pi",
      connectionId: "custom-openai",
      modelId: "o3",
      reasoningEffort: "high"
    });

    let capturedOptions: SimpleStreamOptions | undefined;
    const mockStreamFn: StreamFn = (model, _ctx, opts) => {
      capturedOptions = opts;
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        const msg: AssistantMessage = {
          role: "assistant",
          content: [{ type: "text", text: "风声穿过石缝，寒意渐起。" }],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: ZERO_USAGE,
          stopReason: "stop",
          timestamp: Date.now()
        };
        stream.push({ type: "start", partial: msg });
        stream.push({
          type: "text_delta",
          contentIndex: 0,
          delta: "风声穿过石缝，寒意渐起。",
          partial: msg
        });
        stream.push({ type: "done", reason: "stop", message: msg });
      });
      return stream;
    };

    const runner = new StatelessExpansionRunner({
      settingsStore: store,
      providerManager,
      apiConnectionManager: apiConnManager,
      cliRegistry: new CliRegistry({ settingsStore: store, env: { PATH: "", HOME: dir } }),
      userDataDir: dir,
      streamFn: mockStreamFn
    });

    const out = await runner.generate(
      {
        requestId: "req-effort",
        chapterTitle: "第01章",
        chapterText: "((描写风声))",
        from: 0,
        to: 8,
        prompt: "描写风声",
        useMaterials: false,
        cleanBefore: "",
        cleanAfter: "",
        materials: []
      },
      new AbortController().signal
    );
    expect(out.text).toBe("风声穿过石缝，寒意渐起。");
    expect(capturedOptions?.reasoning).toBe("high");
  });
});

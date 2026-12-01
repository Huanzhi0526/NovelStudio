import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type Usage
} from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { BOOK_MCP_TOOLS } from "../src/main/agent/mcp-tools";
import {
  buildSandboxedBookAgentTools,
  runPiAssistantTurn
} from "../src/main/agent/pi-assistant-runner";
import { AssistantSessionStore } from "../src/main/agent/session-store";
import { VaultBookAdapter } from "../src/main/book/vault-book-adapter";
import {
  createPiModelFromConnection,
  normalizePiBaseUrl
} from "../src/main/llm/pi-model-factory";
import {
  PROVIDER_PRESETS,
  ProviderManager,
  type ResolvedProviderConnection
} from "../src/main/llm/provider-presets";
import { SecretVault } from "../src/main/secret-vault";
import { AppSettingsStore } from "../src/main/workspace/app-settings-store";
import type { AssistantToolStep } from "../src/shared/types";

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

function makeBookWorkspace(root: string): {
  adapter: VaultBookAdapter;
  sessionStore: AssistantSessionStore;
} {
  mkdirSync(join(root, "正文"), { recursive: true });
  mkdirSync(join(root, "设定"), { recursive: true });
  writeFileSync(join(root, "正文", "第01章.md"), "# 第01章\n\n原始正文。", "utf8");
  const sessionDir = join(root, ".test-sessions");
  mkdirSync(sessionDir, { recursive: true });
  return {
    adapter: new VaultBookAdapter({ bookRoot: root }),
    sessionStore: new AssistantSessionStore(sessionDir)
  };
}

function makeMockConn(
  overrides: Partial<ResolvedProviderConnection> = {}
): ResolvedProviderConnection {
  const preset = overrides.preset ?? PROVIDER_PRESETS[0];
  return {
    preset,
    protocol: preset.protocol,
    baseUrl: preset.defaultBaseUrl,
    model: preset.defaultModel,
    apiKey: "sk-test-key",
    hasApiKey: true,
    ...overrides
  };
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

describe("pi-model-factory & PiAssistantRunner", () => {
  it("maps all 10 provider presets, normalizes OpenAI/Anthropic baseUrls, handles Ollama, and guards invalid URLs", () => {
    for (const preset of PROVIDER_PRESETS) {
      const conn = makeMockConn({
        preset,
        protocol: preset.protocol,
        baseUrl: preset.defaultBaseUrl,
        model: preset.defaultModel,
        apiKey: preset.apiKeyOptional ? "" : "sk-valid",
        hasApiKey: !preset.apiKeyOptional
      });
      const built = createPiModelFromConnection(conn);
      expect(built.model.id).toBe(preset.defaultModel);
      expect(built.model.api).toBe(
        preset.protocol === "anthropic" ? "anthropic-messages" : "openai-completions"
      );
      if (preset.apiKeyOptional) {
        expect(built.apiKey.length).toBeGreaterThan(0);
      }
    }

    // Base URL normalization
    expect(normalizePiBaseUrl("https://api.openai.com/", "openai")).toBe("https://api.openai.com/v1");
    expect(normalizePiBaseUrl("https://api.openai.com/v1/chat/completions", "openai")).toBe(
      "https://api.openai.com/v1"
    );
    expect(normalizePiBaseUrl("https://dashscope.aliyuncs.com/compatible-mode/v1/", "openai")).toBe(
      "https://dashscope.aliyuncs.com/compatible-mode/v1"
    );
    expect(normalizePiBaseUrl("https://open.bigmodel.cn/api/paas/v4", "openai")).toBe(
      "https://open.bigmodel.cn/api/paas/v4"
    );
    expect(normalizePiBaseUrl("http://127.0.0.1:11434", "openai")).toBe("http://127.0.0.1:11434/v1");

    // Anthropic: strip /v1 or /v1/messages so @anthropic-ai/sdk never sends /v1/v1/messages
    expect(normalizePiBaseUrl("https://api.anthropic.com", "anthropic")).toBe(
      "https://api.anthropic.com"
    );
    expect(normalizePiBaseUrl("https://api.anthropic.com/v1", "anthropic")).toBe(
      "https://api.anthropic.com"
    );
    expect(normalizePiBaseUrl("https://api.anthropic.com/v1/messages", "anthropic")).toBe(
      "https://api.anthropic.com"
    );
    expect(normalizePiBaseUrl("https://proxy.example.com/claude/v1/", "anthropic")).toBe(
      "https://proxy.example.com/claude"
    );

    // Invalid / SSRF URLs rejected
    expect(() => normalizePiBaseUrl("http://example.com/v1", "openai")).toThrow(/Base URL 无效/);
    expect(() => normalizePiBaseUrl("http://169.254.169.254/latest", "openai")).toThrow(/Base URL 无效/);
    expect(() => normalizePiBaseUrl("file:///etc/passwd", "openai")).toThrow(/Base URL 无效/);

    // Missing key on non-optional provider throws
    expect(() =>
      createPiModelFromConnection(
        makeMockConn({
          preset: PROVIDER_PRESETS[0],
          apiKey: "",
          hasApiKey: false
        })
      )
    ).toThrow(/尚未配置/);

    // Reasoning model activates thinking level
    const reasonerCfg = createPiModelFromConnection(
      makeMockConn({
        preset: PROVIDER_PRESETS[0],
        model: "deepseek-reasoner"
      })
    );
    expect(reasonerCfg.model.reasoning).toBe(true);
    expect(reasonerCfg.thinkingLevel).toBe("medium");
  });

  it("wraps all BOOK_MCP_TOOLS, streams thought/text, records Checkpoints + undo, and blocks 正文/ writes", async () => {
    const dir = makeTempDir("ns-pi-agent-");
    const { adapter, sessionStore } = makeBookWorkspace(dir);
    const tools = buildSandboxedBookAgentTools({ adapter });
    expect(tools).toHaveLength(BOOK_MCP_TOOLS.length);

    let callRound = 0;
    const mockStreamFn: StreamFn = (model) => {
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        callRound += 1;
        if (callRound === 1) {
          const msg: AssistantMessage = {
            role: "assistant",
            content: [
              { type: "thinking", thinking: "先检查并尝试写入设定和正文" },
              {
                type: "toolCall",
                id: "tc-write-material",
                name: "book_write_file",
                arguments: {
                  path: "设定/主角.md",
                  content: "---\naliases: [林渊]\n---\n\n# 林渊\n主角设定。",
                  summary: "创建主角设定"
                }
              },
              {
                type: "toolCall",
                id: "tc-write-manuscript",
                name: "book_write_file",
                arguments: {
                  path: "正文/第01章.md",
                  content: "非法覆盖正文"
                }
              }
            ],
            api: model.api,
            provider: model.provider,
            model: model.id,
            usage: ZERO_USAGE,
            stopReason: "toolUse",
            timestamp: Date.now()
          };
          stream.push({ type: "start", partial: msg });
          stream.push({
            type: "thinking_delta",
            contentIndex: 0,
            delta: "先检查并尝试写入设定和正文",
            partial: msg
          });
          stream.push({ type: "done", reason: "toolUse", message: msg });
          stream.end();
        } else {
          const msg: AssistantMessage = {
            role: "assistant",
            content: [{ type: "text", text: "已更新主角设定，正文目录保持只读。" }],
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
            delta: "已更新主角设定，",
            partial: msg
          });
          stream.push({
            type: "text_delta",
            contentIndex: 0,
            delta: "正文目录保持只读。",
            partial: msg
          });
          stream.push({ type: "done", reason: "stop", message: msg });
          stream.end();
        }
      });
      return stream;
    };

    const deltas: string[] = [];
    const thoughts: string[] = [];
    const steps: AssistantToolStep[] = [];
    const recordedCheckpoints: string[] = [];

    const res = await runPiAssistantTurn({
      connection: makeMockConn(),
      systemPrompt: "sys",
      historyMessages: [{ role: "user", content: "早安" }, { role: "assistant", content: "你好" }],
      userPrompt: "创建主角设定并尝试修改正文",
      toolContext: {
        adapter,
        onWriteSnapshot: (snap, summary) => {
          const { fileChange } = sessionStore.recordCheckpoint(snap, summary);
          recordedCheckpoints.push(fileChange.changeId);
          return { changeId: fileChange.changeId };
        }
      },
      signal: new AbortController().signal,
      streamFn: mockStreamFn,
      onDelta: (d) => deltas.push(d),
      onThought: (t) => thoughts.push(t),
      onToolStep: (s) => steps.push(s)
    });

    expect(res.thought).toBe("先检查并尝试写入设定和正文");
    expect(thoughts).toEqual(["先检查并尝试写入设定和正文"]);
    expect(res.text).toBe("已更新主角设定，正文目录保持只读。");
    expect(deltas.join("")).toBe("已更新主角设定，正文目录保持只读。");

    // Material file written + Checkpoint recorded + undo works
    const charPath = join(dir, "设定", "主角.md");
    expect(existsSync(charPath)).toBe(true);
    expect(readFileSync(charPath, "utf8")).toContain("# 林渊");
    expect(recordedCheckpoints).toHaveLength(1);

    // 正文/ untouched and rejected with FORBIDDEN_MANUSCRIPT_WRITE
    expect(readFileSync(join(dir, "正文", "第01章.md"), "utf8")).toBe("# 第01章\n\n原始正文。");
    expect(
      steps.some(
        (s) =>
          s.tool === "book_write_file" &&
          s.status === "error" &&
          s.detail?.includes("FORBIDDEN_MANUSCRIPT_WRITE")
      )
    ).toBe(true);
    expect(
      steps.some(
        (s) =>
          s.tool === "book_write_file" &&
          s.status === "done" &&
          s.targetPath === "设定/主角.md"
      )
    ).toBe(true);

    // Reverse undo restores disk state cleanly
    sessionStore.undoCheckpoint(recordedCheckpoints[0], false, adapter);
    expect(existsSync(charPath)).toBe(false);
  });

  it("supports AbortSignal cancellation and maxToolRounds guard", async () => {
    const dir = makeTempDir("ns-pi-abort-");
    const { adapter } = makeBookWorkspace(dir);

    // 1. AbortSignal cancellation mid-stream
    const slowStreamFn: StreamFn = (model, _ctx, options) => {
      const stream = createAssistantMessageEventStream();
      const partial: AssistantMessage = {
        role: "assistant",
        content: [{ type: "text", text: "" }],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: ZERO_USAGE,
        stopReason: "pending",
        timestamp: Date.now()
      };
      stream.push({ type: "start", partial });
      const timer = setTimeout(() => {
        const abortedMsg: AssistantMessage = {
          ...partial,
          stopReason: "aborted",
          errorMessage: "Aborted"
        };
        stream.push({ type: "error", reason: "aborted", error: abortedMsg });
        stream.end();
      }, 5000);
      options?.signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          const abortedMsg: AssistantMessage = {
            ...partial,
            stopReason: "aborted",
            errorMessage: "Request was aborted"
          };
          stream.push({ type: "error", reason: "aborted", error: abortedMsg });
          stream.end();
        },
        { once: true }
      );
      return stream;
    };

    const ac = new AbortController();
    setTimeout(() => ac.abort(new Error("用户已取消")), 30);
    await expect(
      runPiAssistantTurn({
        connection: makeMockConn(),
        systemPrompt: "sys",
        historyMessages: [],
        userPrompt: "slow",
        toolContext: { adapter },
        signal: ac.signal,
        streamFn: slowStreamFn,
        onDelta: () => {},
        onThought: () => {},
        onToolStep: () => {}
      })
    ).rejects.toThrow();

    // 2. Max tool rounds guard stops infinite tool loops
    let loopCalls = 0;
    const infiniteToolStream: StreamFn = (model) => {
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        loopCalls += 1;
        const msg: AssistantMessage = {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: `tc-${loopCalls}`,
              name: "book_list_files",
              arguments: {}
            }
          ],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: ZERO_USAGE,
          stopReason: "toolUse",
          timestamp: Date.now()
        };
        stream.push({ type: "start", partial: msg });
        stream.push({ type: "done", reason: "toolUse", message: msg });
        stream.end();
      });
      return stream;
    };

    const guardedRes = await runPiAssistantTurn({
      connection: makeMockConn(),
      systemPrompt: "sys",
      historyMessages: [],
      userPrompt: "loop",
      toolContext: { adapter },
      signal: new AbortController().signal,
      maxToolRounds: 3,
      streamFn: infiniteToolStream,
      onDelta: () => {},
      onThought: () => {},
      onToolStep: () => {}
    });
    expect(loopCalls).toBe(3);
    expect(guardedRes.text).toContain("已达到单轮工具调用上限");
  });

  it("serializes real OpenAI-compatible & Anthropic-compatible HTTP SSE requests via Pi SDK", async () => {
    const dir = makeTempDir("ns-pi-http-");
    const { adapter } = makeBookWorkspace(dir);
    const vault = new SecretVault({ vaultPath: join(dir, "secrets.vault") });
    const settingsStore = new AppSettingsStore({ settingsPath: join(dir, "settings.json") });
    const providerManager = new ProviderManager(vault, settingsStore);

    const observedPaths: string[] = [];
    const observedOpenAiBodies: Array<Record<string, unknown>> = [];
    let openAiRound = 0;
    let anthropicRound = 0;

    const srv = createServer((req, res) => {
      let bodyStr = "";
      req.on("data", (c) => (bodyStr += c));
      req.on("end", () => {
        const rawUrl = req.url || "/";
        const pathname = new URL(rawUrl, "http://127.0.0.1").pathname;
        observedPaths.push(pathname);
        const parsedBody = bodyStr ? (JSON.parse(bodyStr) as Record<string, unknown>) : {};

        if (pathname === "/v1/chat/completions") {
          observedOpenAiBodies.push(parsedBody);
          openAiRound += 1;
          res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
          res.flushHeaders();
          if (openAiRound === 1) {
            res.write(
              `data: ${JSON.stringify({
                id: "chatcmpl-1",
                choices: [{ index: 0, delta: { reasoning_content: "深度思考中…" } }]
              })}\n\n`
            );
            res.write(
              `data: ${JSON.stringify({
                id: "chatcmpl-1",
                choices: [
                  {
                    index: 0,
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: "call_1",
                          type: "function",
                          function: {
                            name: "book_write_file",
                            arguments: JSON.stringify({
                              path: "设定/世界观.md",
                              content: "# 雾港世界观"
                            })
                          }
                        }
                      ]
                    },
                    finish_reason: "tool_calls"
                  }
                ]
              })}\n\n`
            );
            res.write("data: [DONE]\n\n");
            res.end();
          } else {
            res.write(
              `data: ${JSON.stringify({
                id: "chatcmpl-2",
                choices: [{ index: 0, delta: { content: "HTTP 工具写入成功" }, finish_reason: "stop" }]
              })}\n\n`
            );
            res.write("data: [DONE]\n\n");
            res.end();
          }
          return;
        }

        if (pathname === "/v1/messages") {
          anthropicRound += 1;
          res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
          res.flushHeaders();
          if (anthropicRound === 1) {
            res.write(
              `event: message_start\ndata: ${JSON.stringify({
                type: "message_start",
                message: {
                  id: "msg_1",
                  type: "message",
                  role: "assistant",
                  content: [],
                  model: "claude-test",
                  stop_reason: null,
                  usage: { input_tokens: 10, output_tokens: 1 }
                }
              })}\n\n`
            );
            res.write(
              `event: content_block_start\ndata: ${JSON.stringify({
                type: "content_block_start",
                index: 0,
                content_block: { type: "thinking", thinking: "" }
              })}\n\n`
            );
            res.write(
              `event: content_block_delta\ndata: ${JSON.stringify({
                type: "content_block_delta",
                index: 0,
                delta: { type: "thinking_delta", thinking: "Claude 思考" }
              })}\n\n`
            );
            res.write(
              `event: content_block_stop\ndata: ${JSON.stringify({
                type: "content_block_stop",
                index: 0
              })}\n\n`
            );
            res.write(
              `event: content_block_start\ndata: ${JSON.stringify({
                type: "content_block_start",
                index: 1,
                content_block: { type: "tool_use", id: "tu_1", name: "book_list_files", input: {} }
              })}\n\n`
            );
            res.write(
              `event: content_block_stop\ndata: ${JSON.stringify({
                type: "content_block_stop",
                index: 1
              })}\n\n`
            );
            res.write(
              `event: message_delta\ndata: ${JSON.stringify({
                type: "message_delta",
                delta: { stop_reason: "tool_use" },
                usage: { output_tokens: 12 }
              })}\n\n`
            );
            res.write(`event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`);
            res.end();
          } else {
            res.write(
              `event: message_start\ndata: ${JSON.stringify({
                type: "message_start",
                message: {
                  id: "msg_2",
                  type: "message",
                  role: "assistant",
                  content: [],
                  model: "claude-test",
                  stop_reason: null,
                  usage: { input_tokens: 20, output_tokens: 1 }
                }
              })}\n\n`
            );
            res.write(
              `event: content_block_start\ndata: ${JSON.stringify({
                type: "content_block_start",
                index: 0,
                content_block: { type: "text", text: "" }
              })}\n\n`
            );
            res.write(
              `event: content_block_delta\ndata: ${JSON.stringify({
                type: "content_block_delta",
                index: 0,
                delta: { type: "text_delta", text: "Anthropic 列表完成" }
              })}\n\n`
            );
            res.write(
              `event: content_block_stop\ndata: ${JSON.stringify({
                type: "content_block_stop",
                index: 0
              })}\n\n`
            );
            res.write(
              `event: message_delta\ndata: ${JSON.stringify({
                type: "message_delta",
                delta: { stop_reason: "end_turn" },
                usage: { output_tokens: 8 }
              })}\n\n`
            );
            res.write(`event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`);
            res.end();
          }
          return;
        }

        res.writeHead(404).end();
      });
    });
    openServers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
    const port = (srv.address() as AddressInfo).port;

    // 1. OpenAI-compatible (DeepSeek Reasoner) real HTTP flow
    providerManager.saveProfile({
      providerId: "deepseek",
      apiKey: "sk-ds-test",
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: "deepseek-reasoner",
      setActive: true
    });
    const dsConn = providerManager.resolveConnection("deepseek");
    const dsRes = await runPiAssistantTurn({
      connection: dsConn,
      systemPrompt: "sys",
      historyMessages: [],
      userPrompt: "写入世界观",
      toolContext: { adapter },
      signal: new AbortController().signal,
      onDelta: () => {},
      onThought: () => {},
      onToolStep: () => {}
    });
    expect(dsRes.thought).toBe("深度思考中…");
    expect(dsRes.text).toBe("HTTP 工具写入成功");
    expect(readFileSync(join(dir, "设定", "世界观.md"), "utf8")).toBe("# 雾港世界观");
    expect(Array.isArray(observedOpenAiBodies[0]?.tools)).toBe(true);
    expect((observedOpenAiBodies[0]?.tools as unknown[]).length).toBe(BOOK_MCP_TOOLS.length);
    // DeepSeek Reasoner replays reasoning_content on tool-call assistant turn
    const secondRoundMsgs = observedOpenAiBodies[1]?.messages as Array<Record<string, unknown>>;
    expect(secondRoundMsgs.some((m) => m.role === "assistant" && m.reasoning_content === "深度思考中…")).toBe(
      true
    );

    // 2. Anthropic-compatible with /v1 suffix must NOT produce /v1/v1/messages
    providerManager.saveProfile({
      providerId: "anthropic",
      apiKey: "sk-ant-test",
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: "claude-sonnet-4-20250514",
      setActive: true
    });
    const antConn = providerManager.resolveConnection("anthropic");
    const antRes = await runPiAssistantTurn({
      connection: antConn,
      systemPrompt: "sys",
      historyMessages: [],
      userPrompt: "列出文件",
      toolContext: { adapter },
      signal: new AbortController().signal,
      onDelta: () => {},
      onThought: () => {},
      onToolStep: () => {}
    });
    expect(antRes.thought).toBe("Claude 思考");
    expect(antRes.text).toBe("Anthropic 列表完成");
    expect(observedPaths.filter((p) => p === "/v1/messages")).toHaveLength(2);
    expect(observedPaths.some((p) => p.includes("/v1/v1/"))).toBe(false);
  });
});

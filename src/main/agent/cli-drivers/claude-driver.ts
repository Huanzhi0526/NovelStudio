import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  CLI_DEFAULT_MODEL_ID,
  type CliInstanceInfo,
  type CliModelOption,
  type CliProbeResult
} from "../../../shared/types";
import { resolveEffectiveCliModelAndEffort } from "../../../shared/model-normalizer";
import { buildModelsEndpointUrl } from "../../llm/api-connection-http";
import { isValidEndpointBaseUrl } from "../../llm/provider-presets";
import { mergeModelOptions } from "./acp-generic-driver";
import {
  CLAUDE_AUTH_HINT,
  executeClaudeStream,
  parseClaudeStreamJsonLine,
  type ClaudeParsedEvent
} from "./claude-stream-parser";
import { streamCliProcess } from "./subprocess-runner";
import {
  assertSafeCliModelId,
  buildExternalCliEnv,
  formatExternalCliPrompt,
  type CliDriver,
  type CliDriverExpansionInput,
  type CliDriverTurnInput
} from "./types";

export { parseClaudeStreamJsonLine, type ClaudeParsedEvent };

const CLAUDE_MODELS_TIMEOUT_MS = 6_000;

function readClaudeSettingsModel(env: NodeJS.ProcessEnv): string | undefined {
  const home = env.HOME || env.USERPROFILE || homedir();
  const settingsFile = join(home, ".claude", "settings.json");
  if (!existsSync(settingsFile)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(settingsFile, "utf8")) as Record<string, unknown>;
    const rawModel = typeof parsed.model === "string" ? parsed.model.trim() : "";
    if (!rawModel || rawModel.length > 160 || rawModel.startsWith("-") || /[\x00-\x1f\x7f\s]/.test(rawModel)) {
      return undefined;
    }
    return rawModel;
  } catch {
    return undefined;
  }
}

export async function probeClaudeModels(
  env: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal
): Promise<CliModelOption[]> {
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  const configuredModel = readClaudeSettingsModel(env);

  if (apiKey && !signal?.aborted) {
    const rawBaseUrl = env.ANTHROPIC_BASE_URL?.trim() || "https://api.anthropic.com";
    if (isValidEndpointBaseUrl(rawBaseUrl)) {
      try {
        const url = buildModelsEndpointUrl(rawBaseUrl, "anthropic");
        const timeoutSig = AbortSignal.timeout(CLAUDE_MODELS_TIMEOUT_MS);
        const fetchSignal = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
        const res = await fetch(url, {
          method: "GET",
          redirect: "error",
          headers: {
            "x-api-key": apiKey,
            "anthropic-version": "2023-06-01",
            accept: "application/json"
          },
          signal: fetchSignal
        });
        if (res.ok) {
          const rawText = await res.text();
          if (Buffer.byteLength(rawText, "utf8") > 512 * 1024) {
            throw new Error("Claude models response exceeded size limit");
          }
          const json = JSON.parse(rawText) as { data?: unknown[] };
          const list = Array.isArray(json?.data) ? json.data.slice(0, 200) : [];
          const out: CliModelOption[] = [];
          for (const item of list) {
            if (!item || typeof item !== "object") continue;
            const rec = item as Record<string, unknown>;
            const id = typeof rec.id === "string" ? rec.id.trim() : "";
            if (!id || id.startsWith("-") || /[\x00-\x1f\x7f\s]/.test(id)) continue;
            if (out.some((m) => m.id === id)) continue;
            const displayName =
              typeof rec.display_name === "string" && rec.display_name.trim()
                ? rec.display_name.trim()
                : id;
            out.push({
              id,
              name: displayName,
              ...(configuredModel === id ? { isDefault: true } : {}),
              source: "probed"
            });
          }
          if (out.length > 0) return out;
        }
      } catch {
        // fallback cleanly to settings.json or empty probed list
      }
    }
  }

  if (configuredModel) {
    return [{ id: configuredModel, name: configuredModel, isDefault: true, source: "probed" }];
  }
  return [];
}

export function hasClaudeAuth(
  env: NodeJS.ProcessEnv = process.env,
  plat: NodeJS.Platform = process.platform
): boolean {
  if (env.ANTHROPIC_API_KEY?.trim() || env.CLAUDE_CODE_OAUTH_TOKEN?.trim()) return true;
  const home = env.HOME || env.USERPROFILE || homedir();
  if (existsSync(join(home, ".claude", ".credentials.json"))) return true;
  const claudeJson = join(home, ".claude.json");
  if (existsSync(claudeJson)) {
    try {
      const parsed = JSON.parse(readFileSync(claudeJson, "utf8")) as Record<string, unknown>;
      if (parsed.oauthAccount || parsed.primaryApiKey || parsed.hasCompletedOnboarding === true) {
        return true;
      }
    } catch {
      // ignore invalid file
    }
  }
  // On macOS, Claude Code stores OAuth tokens in Keychain rather than ~/.claude/.credentials.json
  if (plat === "darwin") return true;
  return false;
}

export class ClaudeCliDriver implements CliDriver {
  private readonly env: NodeJS.ProcessEnv;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    this.env = env;
  }

  async probe(instance: CliInstanceInfo, signal?: AbortSignal): Promise<CliProbeResult> {
    const customOnlyModels = mergeModelOptions([], instance.customConfig?.customModels);
    if (!instance.available || !instance.commandPath) {
      return {
        cliId: instance.id,
        status: "not_installed",
        available: false,
        models: customOnlyModels,
        defaultModelId: instance.customConfig?.defaultModel ?? customOnlyModels[0]?.id,
        commandPath: null,
        message: "未检测到 claude CLI"
      };
    }

    const effectiveEnv = buildExternalCliEnv(this.env, instance.customConfig?.envVars);
    let version: string | undefined;
    try {
      const res = await streamCliProcess(instance.commandPath, ["--version"], {
        cwd: tmpdir(),
        env: effectiveEnv,
        signal,
        timeoutMs: 6_000
      });
      if (res.exitCode !== 0 && !res.stdout.trim()) {
        return {
          cliId: instance.id,
          status: "error",
          available: true,
          models: customOnlyModels,
          commandPath: instance.commandPath,
          message: res.stderr.trim() || `claude --version 退出码 ${res.exitCode}`,
          probedAt: new Date().toISOString()
        };
      }
      version = res.stdout.trim().split(/\r?\n/)[0]?.slice(0, 64) || undefined;
    } catch (err) {
      return {
        cliId: instance.id,
        status: "error",
        available: true,
        models: customOnlyModels,
        commandPath: instance.commandPath,
        message: err instanceof Error ? err.message : String(err),
        probedAt: new Date().toISOString()
      };
    }

    if (!hasClaudeAuth(effectiveEnv)) {
      return {
        cliId: instance.id,
        status: "auth_required",
        available: true,
        authHint: CLAUDE_AUTH_HINT,
        models: customOnlyModels,
        defaultModelId: instance.customConfig?.defaultModel ?? customOnlyModels[0]?.id,
        version,
        commandPath: instance.commandPath,
        message: "已安装 Claude Code CLI，但尚未检测到登录态",
        probedAt: new Date().toISOString()
      };
    }

    const probedModels = await probeClaudeModels(effectiveEnv, signal);
    const models = mergeModelOptions(probedModels, instance.customConfig?.customModels);
    const probedDefault = probedModels.find((m) => m.isDefault)?.id;

    return {
      cliId: instance.id,
      status: "ready",
      available: true,
      models,
      defaultModelId: instance.customConfig?.defaultModel ?? probedDefault ?? models[0]?.id,
      version,
      commandPath: instance.commandPath,
      message:
        models.length > 0
          ? `已就绪 · ${models.length} 个模型`
          : "已就绪（使用 CLI 默认模型）",
      probedAt: new Date().toISOString()
    };
  }

  async runChatTurn(input: CliDriverTurnInput): Promise<{ text: string; thought: string }> {
    if (!input.instance.commandPath) {
      throw new Error("未检测到 claude 可执行文件");
    }
    mkdirSync(input.cwd, { recursive: true });

    // Store bearer-token MCP config in a private OS temp dir with 0600 permissions (never inside the book/session dir)
    const tempDir = mkdtempSync(join(tmpdir(), "ns-claude-mcp-"));
    try {
      chmodSync(tempDir, 0o700);
    } catch {
      // Windows ignores POSIX mode bits
    }
    const mcpConfigPath = join(tempDir, "mcp-config.json");
    writeFileSync(
      mcpConfigPath,
      JSON.stringify(
        {
          mcpServers: {
            novel_studio: {
              type: "http",
              url: input.mcpUrl,
              headers: { Authorization: `Bearer ${input.mcpToken}` }
            }
          }
        },
        null,
        2
      ),
      { encoding: "utf8", mode: 0o600 }
    );

    const args = [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--mcp-config",
      mcpConfigPath,
      "--strict-mcp-config",
      "--allowedTools",
      "mcp__novel_studio",
      "--permission-mode",
      "default",
      "--disallowedTools",
      "Write,Edit,MultiEdit,NotebookEdit,Bash"
    ];
    const { effectiveModelId, effectiveEffort } = resolveEffectiveCliModelAndEffort(
      "claude",
      input.instance.probe.models,
      input.modelId,
      input.reasoningEffort
    );
    const explicitModel =
      effectiveModelId && effectiveModelId !== CLI_DEFAULT_MODEL_ID
        ? assertSafeCliModelId(effectiveModelId)
        : "";
    if (explicitModel) {
      args.push("--model", explicitModel);
    }
    if (effectiveEffort && effectiveEffort !== "off") {
      const claudeEffort =
        effectiveEffort === "xhigh"
          ? "high"
          : effectiveEffort === "ultra"
            ? "max"
            : effectiveEffort;
      args.push("--effort", claudeEffort);
    }

    const prompt = formatExternalCliPrompt({
      systemPrompt: input.systemPrompt,
      historyMessages: input.historyMessages,
      userPrompt: input.userPrompt
    });

    try {
      return await executeClaudeStream({
        command: input.instance.commandPath,
        args,
        cwd: input.cwd,
        env: buildExternalCliEnv(this.env, input.instance.customConfig?.envVars),
        prompt,
        signal: input.signal,
        timeoutMs: 180_000,
        onDelta: input.onDelta,
        onThought: input.onThought,
        onToolStep: input.onToolStep
      });
    } finally {
      try {
        rmSync(tempDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup failure
      }
    }
  }

  async runExpansion(
    input: CliDriverExpansionInput
  ): Promise<{ text: string; model?: string; provider?: string }> {
    if (!input.instance.commandPath) {
      throw new Error("未检测到 claude 可执行文件");
    }
    mkdirSync(input.scratchCwd, { recursive: true });

    const args = [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--tools",
      "",
      "--strict-mcp-config",
      "--no-session-persistence"
    ];
    const { effectiveModelId, effectiveEffort } = resolveEffectiveCliModelAndEffort(
      "claude",
      input.instance.probe.models,
      input.modelId,
      input.reasoningEffort
    );
    const explicitModel =
      effectiveModelId && effectiveModelId !== CLI_DEFAULT_MODEL_ID
        ? assertSafeCliModelId(effectiveModelId)
        : "";
    if (explicitModel) {
      args.push("--model", explicitModel);
    }
    if (effectiveEffort && effectiveEffort !== "off") {
      const claudeEffort =
        effectiveEffort === "xhigh"
          ? "high"
          : effectiveEffort === "ultra"
            ? "max"
            : effectiveEffort;
      args.push("--effort", claudeEffort);
    }

    const prompt = `${input.systemPrompt}\n\n严禁调用任何工具或修改文件，只输出扩写正文。\n\n${input.userPayloadJson}`;
    const res = await executeClaudeStream({
      command: input.instance.commandPath,
      args,
      cwd: input.scratchCwd,
      env: buildExternalCliEnv(this.env, input.instance.customConfig?.envVars),
      prompt,
      signal: input.signal,
      timeoutMs: 90_000,
      onDelta: input.onChunk
    });

    return {
      text: res.text,
      model: explicitModel && explicitModel !== CLI_DEFAULT_MODEL_ID ? explicitModel : undefined,
      provider: input.instance.id
    };
  }
}

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { normalizeContext } from "@earendil-works/pi-ai";
import {
  getDefaultModelForProvider,
  type AiChannelTarget,
  type ExpansionGenerateRequest,
  type ExpansionGenerateResponse
} from "../../shared/types";
import { trimRepeatedContext } from "../../shared/materials-rank";
import type { CliRegistry } from "../agent/cli-drivers/cli-registry";
import type { HarnessRegistry } from "../agent/harness-registry";
import type { AppSettingsStore } from "../workspace/app-settings-store";
import { buildExpansionPayload, EXPANSION_SYSTEM_PROMPT } from "./direct-expansion";
import { ExpansionContractError, type ExpansionChunkCallback } from "./expansion-contract";
import { createPiModelFromConnection, createPiStreamFn } from "./pi-model-factory";
import { isValidEndpointBaseUrl, type ProviderManager } from "./provider-presets";

export interface StatelessExpansionRunnerOptions {
  settingsStore: AppSettingsStore;
  providerManager: ProviderManager;
  cliRegistry: CliRegistry;
  harnessRegistry?: HarnessRegistry;
  userDataDir: string;
  timeoutMs?: number;
  streamFn?: StreamFn;
}

function mapPiExpansionError(raw: string, providerName: string): ExpansionContractError {
  const clean = raw.trim() || "未知模型错误";
  if (/\b401\b|\b403\b|unauthorized|invalid.*api.?key|authentication/i.test(clean)) {
    return new ExpansionContractError(
      "EXPAND_AUTH",
      `${providerName} 鉴权失败（401/403），请检查 API Key 是否有效。`
    );
  }
  if (/\b402\b|insufficient.?balance|payment required/i.test(clean)) {
    return new ExpansionContractError("EXPAND_BILLING", `${providerName} 账户余额不足（HTTP 402）。`);
  }
  if (/\b429\b|rate.?limit/i.test(clean)) {
    return new ExpansionContractError(
      "EXPAND_RATE_LIMIT",
      `${providerName} 请求过于频繁或触发限流（HTTP 429），请稍后重试。`
    );
  }
  return new ExpansionContractError("EXPAND_NETWORK", `${providerName} 扩写失败：${clean.slice(0, 240)}`);
}

/**
 * Completely stateless, zero-tool AI expansion runner.
 * Reads ONLY `settings.expansionTarget` (never `assistantTarget`, never `AssistantSessionStore`).
 */
export class StatelessExpansionRunner {
  private readonly settingsStore: AppSettingsStore;
  private readonly providerManager: ProviderManager;
  private readonly cliRegistry: CliRegistry;
  private readonly harnessRegistry?: HarnessRegistry;
  private readonly scratchDir: string;
  private readonly timeoutMs: number;
  private readonly streamFn: StreamFn;

  constructor(options: StatelessExpansionRunnerOptions) {
    this.settingsStore = options.settingsStore;
    this.providerManager = options.providerManager;
    this.cliRegistry = options.cliRegistry;
    this.harnessRegistry = options.harnessRegistry;
    this.scratchDir = join(resolve(options.userDataDir), "expansion-scratch");
    this.timeoutMs = options.timeoutMs ?? 90_000;
    this.streamFn = options.streamFn ?? createPiStreamFn();
  }

  async generate(
    request: ExpansionGenerateRequest,
    signal: AbortSignal,
    onChunk?: ExpansionChunkCallback
  ): Promise<ExpansionGenerateResponse> {
    if (signal.aborted) {
      throw new ExpansionContractError("CANCELLED", "扩写请求已取消");
    }

    const { userJson, context, maxTokens } = buildExpansionPayload(request);
    const settings = this.settingsStore.load();
    const fallbackProvider = settings.activeProviderId ?? "deepseek";
    const target: AiChannelTarget = settings.expansionTarget ?? {
      kind: "builtin-pi",
      providerId: fallbackProvider,
      modelId:
        settings.providerConfigs[fallbackProvider]?.model?.trim() ||
        getDefaultModelForProvider(fallbackProvider)
    };

    let accumulated = "";
    const emitDelta = (delta: string) => {
      if (!delta) return;
      accumulated += delta;
      onChunk?.({
        requestId: request.requestId,
        chunk: delta,
        accumulated
      });
    };

    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    const combinedSignal = AbortSignal.any([signal, timeoutSignal]);

    let rawText = "";
    let usedModel: string | undefined;
    let usedProvider: string | undefined;

    if (target.kind === "external-cli") {
      const cliId = target.cliInstanceId?.trim() || "agy";
      const instance =
        this.cliRegistry.getInstance(cliId, false) ?? this.cliRegistry.getInstance(cliId, true);
      if (!instance || !instance.available) {
        throw new ExpansionContractError(
          "EXPAND_NOT_CONFIGURED",
          `AI 扩写选定的外部 CLI（${instance?.name ?? cliId}）当前不可用或未安装，请在扩写通道菜单切换模型或检查设置。`
        );
      }

      mkdirSync(this.scratchDir, { recursive: true });
      const requestScratchDir = mkdtempSync(join(this.scratchDir, "req-"));
      let opencodeEnvVars: Record<string, string> | undefined;
      if (instance.id === "opencode-system" && this.harnessRegistry) {
        const conn = this.providerManager.resolveConnection(
          fallbackProvider,
          target.modelId && target.modelId !== "__cli_default__" ? target.modelId : undefined
        );
        opencodeEnvVars = this.harnessRegistry.writeIsolatedOpencodeConfig({
          providerId: conn.preset.id,
          protocol: conn.protocol,
          baseUrl: conn.baseUrl,
          model: conn.model,
          hasApiKey: conn.hasApiKey,
          apiKey: conn.apiKey,
          mode: "expansion"
        }).envVars;
      }

      const driver = this.cliRegistry.getDriverForInstance(instance.id);
      try {
        const res = await driver.runExpansion({
          instance,
          modelId: target.modelId,
          systemPrompt: EXPANSION_SYSTEM_PROMPT,
          userPayloadJson: userJson,
          scratchCwd: requestScratchDir,
          signal: combinedSignal,
          onChunk: emitDelta,
          opencodeEnvVars
        });
        rawText = res.text || accumulated;
        usedModel = res.model;
        usedProvider = res.provider ?? instance.id;
      } catch (err) {
        if (signal.aborted) {
          throw new ExpansionContractError("CANCELLED", "扩写请求已取消");
        }
        if (timeoutSignal.aborted) {
          throw new ExpansionContractError("EXPAND_TIMEOUT", "外部 CLI 扩写请求超时，请重试。");
        }
        if (err instanceof ExpansionContractError) throw err;
        throw new ExpansionContractError(
          "EXPAND_NETWORK",
          err instanceof Error ? err.message : String(err)
        );
      } finally {
        try {
          rmSync(requestScratchDir, { recursive: true, force: true });
        } catch {
          // ignore cleanup failure
        }
      }
    } else {
      const providerId = target.providerId ?? fallbackProvider;
      const conn = this.providerManager.resolveConnection(providerId, target.modelId);
      if (!conn.hasApiKey && !conn.preset.apiKeyOptional) {
        throw new ExpansionContractError(
          "EXPAND_NOT_CONFIGURED",
          `扩写通道 ${conn.preset.name} 尚未配置 API Key，请在「设置 → 模型与密钥」配置，或在扩写通道中切换为已就绪的本机 CLI。`
        );
      }
      if (!isValidEndpointBaseUrl(conn.baseUrl)) {
        throw new ExpansionContractError("EXPAND_CONFIG_INVALID", "当前模型平台的 Base URL 无效。");
      }

      const resolved = createPiModelFromConnection(conn);
      // Avoid burning tight expansion token budgets on chain-of-thought reasoning
      const effectiveMaxTokens = resolved.model.reasoning ? Math.max(maxTokens, 4096) : maxTokens;
      const transcript = normalizeContext({
        systemPrompt: EXPANSION_SYSTEM_PROMPT,
        messages: [{ role: "user", content: userJson, timestamp: Date.now() }]
      });

      try {
        const eventStream = await this.streamFn(resolved.model, transcript, {
          apiKey: resolved.apiKey,
          maxTokens: effectiveMaxTokens,
          signal: combinedSignal
        });

        for await (const ev of eventStream) {
          if (combinedSignal.aborted) {
            if (signal.aborted) throw new ExpansionContractError("CANCELLED", "扩写请求已取消");
            throw new ExpansionContractError("EXPAND_TIMEOUT", "扩写请求超时，请检查网络后重试。");
          }
          if (ev.type === "text_delta" && ev.delta) {
            rawText += ev.delta;
            emitDelta(ev.delta);
          } else if (ev.type === "error") {
            const msg = ev.error?.errorMessage || "流式扩写失败";
            if (ev.reason === "aborted") {
              if (signal.aborted) throw new ExpansionContractError("CANCELLED", "扩写请求已取消");
              throw new ExpansionContractError("EXPAND_TIMEOUT", "扩写请求超时，请检查网络后重试。");
            }
            throw mapPiExpansionError(msg, conn.preset.name);
          }
        }
        if (signal.aborted) {
          throw new ExpansionContractError("CANCELLED", "扩写请求已取消");
        }
        if (timeoutSignal.aborted) {
          throw new ExpansionContractError("EXPAND_TIMEOUT", "扩写请求超时，请检查网络后重试。");
        }
      } catch (err) {
        if (signal.aborted) {
          throw new ExpansionContractError("CANCELLED", "扩写请求已取消");
        }
        if (timeoutSignal.aborted) {
          throw new ExpansionContractError("EXPAND_TIMEOUT", "扩写请求超时，请检查网络后重试。");
        }
        if (err instanceof ExpansionContractError) throw err;
        throw mapPiExpansionError(err instanceof Error ? err.message : String(err), conn.preset.name);
      }

      usedModel = conn.model;
      usedProvider = conn.preset.id;
    }

    const normalized = rawText.replace(/\r\n?/g, "\n").trim();
    const trimmed = trimRepeatedContext(normalized, context);
    if (!trimmed) {
      throw new ExpansionContractError("EXPAND_EMPTY_RESPONSE", "扩写未返回有效正文（或仅返回重复上下文），请重试。");
    }

    onChunk?.({ requestId: request.requestId, chunk: "", accumulated: trimmed, done: true });
    return {
      requestId: request.requestId,
      text: trimmed,
      ...(usedModel ? { model: usedModel } : {}),
      ...(usedProvider ? { provider: usedProvider } : {})
    };
  }
}

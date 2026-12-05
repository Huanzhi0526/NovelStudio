import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  AssistantToolStep,
  CliInstanceInfo,
  CliProbeResult
} from "../../../shared/types";
import { AcpClient, type AcpPermissionParams } from "../acp-client";
import { checkAcpManuscriptGuard, selectRejectOutcome } from "./acp-permission-guard";
import {
  applyAcpModelAndEffort,
  buildAcpLaunchSpec,
  extractAcpSessionMetadata,
  forwardAcpUpdate,
  isAcpAuthError,
  mergeModelOptions,
  resolveAcpAuthHint,
  resolveAcpLaunchArgs,
  type AcpSessionMetadata
} from "./acp-driver-helpers";
import {
  formatExternalCliPrompt,
  type CliDriver,
  type CliDriverExpansionInput,
  type CliDriverTurnInput
} from "./types";

export {
  extractAcpSessionMetadata,
  forwardAcpUpdate,
  isAcpAuthError,
  mergeModelOptions,
  resolveAcpAuthHint,
  resolveAcpLaunchArgs,
  type AcpSessionMetadata
};

const acpClientConfigOptionsCache = new WeakMap<
  AcpClient,
  AcpSessionMetadata["configOptions"]
>();

export class AcpGenericDriver implements CliDriver {
  private readonly defaultAuthHint: string;

  constructor(defaultAuthHint = "请在终端先完成对应 CLI 的登录认证后重试。") {
    this.defaultAuthHint = defaultAuthHint;
  }

  protected buildLaunchSpec(
    instance: CliInstanceInfo,
    opencodeEnvVars?: Record<string, string>
  ): {
    command: string;
    args: string[];
    env: NodeJS.ProcessEnv;
    stripPrefixes?: string[];
  } {
    return buildAcpLaunchSpec(instance, opencodeEnvVars);
  }

  async probe(instance: CliInstanceInfo, signal?: AbortSignal): Promise<CliProbeResult> {
    if (!instance.available || !instance.commandPath) {
      return {
        cliId: instance.id,
        status: "not_installed",
        available: false,
        models: mergeModelOptions([], instance.customConfig?.customModels),
        defaultModelId: instance.customConfig?.defaultModel,
        commandPath: null,
        message: `未检测到 ${instance.command}`
      };
    }

    const spec = this.buildLaunchSpec(instance);
    const probeDir = mkdtempSync(join(tmpdir(), "ns-acp-probe-"));
    const client = new AcpClient({
      command: spec.command,
      args: spec.args,
      cwd: probeDir,
      env: spec.env,
      useExactEnv: true,
      stripEnvPrefixes: spec.stripPrefixes,
      initializeTimeoutMs: 12_000,
      requestTimeoutMs: 12_000,
      onPermissionRequest: async (params) => selectRejectOutcome(params.options)
    });

    try {
      const initRes = await client.initialize(signal);
      const sess = await client.newSession({ cwd: probeDir, mcpServers: [], signal });
      const meta = extractAcpSessionMetadata(sess.raw);
      const models = mergeModelOptions(meta.models, instance.customConfig?.customModels);
      const agentInfo = initRes.agentInfo as Record<string, unknown> | undefined;
      const version =
        typeof agentInfo?.version === "string" ? agentInfo.version : undefined;

      return {
        cliId: instance.id,
        status: "ready",
        available: true,
        models,
        defaultModelId: meta.defaultModelId ?? instance.customConfig?.defaultModel ?? models[0]?.id,
        version,
        commandPath: instance.commandPath,
        message: models.length > 0 ? `已就绪 · ${models.length} 个模型` : "已就绪",
        probedAt: new Date().toISOString()
      };
    } catch (err) {
      const stderr = client.lastStderr;
      if (isAcpAuthError(err, stderr)) {
        return {
          cliId: instance.id,
          status: "auth_required",
          available: true,
          authHint: resolveAcpAuthHint(instance.id, this.defaultAuthHint, instance.commandPath),
          models: mergeModelOptions([], instance.customConfig?.customModels),
          defaultModelId: instance.customConfig?.defaultModel,
          commandPath: instance.commandPath,
          message: err instanceof Error ? err.message : "需要完成登录认证",
          probedAt: new Date().toISOString()
        };
      }
      return {
        cliId: instance.id,
        status: "error",
        available: true,
        models: mergeModelOptions([], instance.customConfig?.customModels),
        defaultModelId: instance.customConfig?.defaultModel,
        commandPath: instance.commandPath,
        message: err instanceof Error ? err.message : String(err),
        probedAt: new Date().toISOString()
      };
    } finally {
      await client.close();
      try {
        rmSync(probeDir, { recursive: true, force: true });
      } catch {
        // ignore temp cleanup failure
      }
    }
  }

  async runChatTurn(input: CliDriverTurnInput): Promise<{ text: string; thought: string }> {
    const spec = this.buildLaunchSpec(input.instance, input.opencodeEnvVars);
    const stepsById = new Map<string, AssistantToolStep>();
    const mcpServers = [
      {
        type: "http" as const,
        name: "novel_studio",
        url: input.mcpUrl,
        headers: [{ name: "Authorization", value: `Bearer ${input.mcpToken}` }]
      }
    ];

    const guardedPermission = async (params: AcpPermissionParams) => {
      const guard = checkAcpManuscriptGuard(params, input.bookRoot);
      if (guard.blocked) {
        return guard.outcome ?? { outcome: "cancelled" };
      }
      return input.onPermissionRequest(params);
    };

    let client = input.existingClient ?? null;
    let sessionId = input.existingSessionId ?? null;
    let reusedSession = false;
    let sessionConfigOptions: AcpSessionMetadata["configOptions"] = [];

    if (client && client.isRunning && sessionId) {
      reusedSession = true;
      sessionConfigOptions = acpClientConfigOptionsCache.get(client) ?? [];
      client.setHandlers({
        onUpdate: (_sid, upd) =>
          forwardAcpUpdate(upd, stepsById, input.onDelta, input.onThought, input.onToolStep),
        onPermissionRequest: guardedPermission
      });
    } else {
      if (client) {
        await client.close();
        input.onAcpClientRetired?.();
      }
      client = new AcpClient({
        command: spec.command,
        args: spec.args,
        cwd: input.cwd,
        env: spec.env,
        useExactEnv: true,
        onUpdate: (_sid, upd) =>
          forwardAcpUpdate(upd, stepsById, input.onDelta, input.onThought, input.onToolStep),
        onPermissionRequest: guardedPermission
      });

      try {
        await client.initialize(input.signal);
        const created = await client.newSession({ cwd: input.cwd, mcpServers, signal: input.signal });
        sessionId = created.sessionId;
        sessionConfigOptions = extractAcpSessionMetadata(created.raw).configOptions;
        acpClientConfigOptionsCache.set(client, sessionConfigOptions);
        input.onAcpClientCreated?.(client, sessionId);
      } catch (err) {
        const stderr = client.lastStderr;
        await client.close();
        input.onAcpClientRetired?.();
        if (isAcpAuthError(err, stderr)) {
          const msg = err instanceof Error ? err.message : String(err);
          throw new Error(
            `${msg}（${resolveAcpAuthHint(input.instance.id, this.defaultAuthHint, input.instance.commandPath)}）`
          );
        }
        throw err;
      }
    }

    await applyAcpModelAndEffort({
      client,
      sessionId,
      instance: input.instance,
      modelId: input.modelId,
      reasoningEffort: input.reasoningEffort,
      sessionConfigOptions,
      signal: input.signal
    });

    const fullPrompt = reusedSession
      ? input.userPrompt
      : formatExternalCliPrompt({
          systemPrompt: input.systemPrompt,
          historyMessages: input.historyMessages,
          userPrompt: input.userPrompt
        });

    try {
      const res = await client.prompt(sessionId, fullPrompt, {
        signal: input.signal,
        timeoutMs: 600_000
      });
      return { text: res.text, thought: res.thought };
    } catch (err) {
      // Retire cancelled/timed-out/errored ACP sessions so late output never bleeds into the next turn
      const stderr = client.lastStderr;
      await client.close();
      input.onAcpClientRetired?.();
      if (isAcpAuthError(err, stderr)) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(
          `${msg}（${resolveAcpAuthHint(input.instance.id, this.defaultAuthHint, input.instance.commandPath)}）`
        );
      }
      throw err;
    }
  }

  async runExpansion(
    input: CliDriverExpansionInput
  ): Promise<{ text: string; model?: string; provider?: string }> {
    const spec = this.buildLaunchSpec(input.instance, input.opencodeEnvVars);
    mkdirSync(input.scratchCwd, { recursive: true });
    const client = new AcpClient({
      command: spec.command,
      args: spec.args,
      cwd: input.scratchCwd,
      env: spec.env,
      useExactEnv: true,
      stripEnvPrefixes: spec.stripPrefixes,
      onUpdate: (_sid, upd) => {
        if (upd.sessionUpdate === "agent_message_chunk" && typeof upd.content?.text === "string") {
          input.onChunk(upd.content.text);
        }
      },
      onPermissionRequest: async (params) => selectRejectOutcome(params.options)
    });

    try {
      await client.initialize(input.signal);
      const created = await client.newSession({
        cwd: input.scratchCwd,
        mcpServers: [],
        signal: input.signal
      });
      const { sessionId, raw } = created;
      const sessionConfigOptions = extractAcpSessionMetadata(raw).configOptions;
      const appliedModel = await applyAcpModelAndEffort({
        client,
        sessionId,
        instance: input.instance,
        modelId: input.modelId,
        reasoningEffort: input.reasoningEffort,
        sessionConfigOptions,
        signal: input.signal
      });
      const prompt = `${input.systemPrompt}\n\n严禁调用任何工具或修改文件，只输出扩写正文。\n\n${input.userPayloadJson}`;
      const res = await client.prompt(sessionId, prompt, {
        signal: input.signal,
        timeoutMs: 90_000
      });
      return {
        text: res.text.trim(),
        model: appliedModel,
        provider: input.instance.id
      };
    } catch (err) {
      if (isAcpAuthError(err, client.lastStderr)) {
        const msg = err instanceof Error ? err.message : String(err);
        const hint = resolveAcpAuthHint(
          input.instance.id,
          this.defaultAuthHint,
          input.instance.commandPath
        );
        throw new Error(`${msg}（${hint}）`);
      }
      throw err;
    } finally {
      await client.close();
    }
  }
}

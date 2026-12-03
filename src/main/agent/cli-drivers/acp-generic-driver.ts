import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  CLI_DEFAULT_MODEL_ID,
  type AssistantToolStep,
  type CliInstanceInfo,
  type CliModelOption,
  type CliProbeResult
} from "../../../shared/types";
import { resolveEffectiveCliModelAndEffort } from "../../../shared/model-normalizer";
import { AcpClient, type AcpPermissionParams, type AcpSessionUpdate } from "../acp-client";
import { checkAcpManuscriptGuard, selectRejectOutcome } from "./acp-permission-guard";
import {
  assertSafeCliModelId,
  buildExternalCliEnv,
  formatExternalCliPrompt,
  type CliDriver,
  type CliDriverExpansionInput,
  type CliDriverTurnInput
} from "./types";

export interface AcpSessionMetadata {
  models: CliModelOption[];
  defaultModelId?: string;
  configOptions: Array<{ id: string; currentValue?: string; values?: string[] }>;
}

export function extractAcpSessionMetadata(raw: Record<string, unknown> | undefined): AcpSessionMetadata {
  const models: CliModelOption[] = [];
  let defaultModelId: string | undefined;

  const modelsObj = raw?.models as Record<string, unknown> | undefined;
  if (modelsObj && typeof modelsObj === "object") {
    if (typeof modelsObj.currentModelId === "string" && modelsObj.currentModelId.trim()) {
      defaultModelId = modelsObj.currentModelId.trim();
    }
    const list = Array.isArray(modelsObj.availableModels) ? modelsObj.availableModels : [];
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const id =
        (typeof rec.modelId === "string" && rec.modelId.trim()) ||
        (typeof rec.id === "string" && rec.id.trim()) ||
        "";
      if (!id || models.some((m) => m.id === id)) continue;
      models.push({
        id,
        name: (typeof rec.name === "string" && rec.name.trim()) || id,
        ...(typeof rec.description === "string" && rec.description.trim()
          ? { description: rec.description.trim() }
          : {}),
        source: "probed"
      });
    }
  }

  const configOptions: AcpSessionMetadata["configOptions"] = [];
  const rawOpts = Array.isArray(raw?.configOptions) ? raw.configOptions : [];
  for (const item of rawOpts) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id.trim() : "";
    if (!id) continue;
    const currentValue = typeof rec.currentValue === "string" ? rec.currentValue.trim() : undefined;
    const values = Array.isArray(rec.options)
      ? rec.options
          .map((o) =>
            o && typeof o === "object" && typeof (o as Record<string, unknown>).value === "string"
              ? String((o as Record<string, unknown>).value)
              : ""
          )
          .filter(Boolean)
      : undefined;
    configOptions.push({ id, currentValue, values });
    if ((id === "model" || id === "model_id") && !defaultModelId && currentValue) {
      defaultModelId = currentValue;
    }
  }

  if (defaultModelId && !models.some((m) => m.id === defaultModelId)) {
    models.unshift({ id: defaultModelId, name: defaultModelId, source: "probed" });
  }

  return { models, defaultModelId, configOptions };
}

export function isAcpAuthError(err: unknown, stderrTail = ""): boolean {
  const msg = `${err instanceof Error ? err.message : String(err)}\n${stderrTail}`;
  return /-32000|authentication required|not logged in|unauthenticated|not authenticated|login required|please login|unauthorized|auth(?:entication)? failed|QODER_PERSONAL_ACCESS_TOKEN|未登录/i.test(
    msg
  );
}

export function resolveAcpAuthHint(
  cliId: string,
  fallbackHint = "请在终端先完成对应 CLI 的登录认证后重试。",
  commandPath?: string | null
): string {
  switch (cliId) {
    case "codebuddy":
      return "请在终端运行 codebuddy 完成登录后重试";
    case "qoder": {
      const leaf = commandPath
        ? basename(commandPath)
            .replace(/\.(?:exe|cmd|bat)$/i, "")
            .toLowerCase()
        : "";
      const cmdLabel = leaf === "qoder" ? "qoder" : "qodercli";
      return `请在终端运行 ${cmdLabel} 登录或配置 QODER_PERSONAL_ACCESS_TOKEN 后重试`;
    }
    default:
      return fallbackHint;
  }
}

export function mergeModelOptions(
  probed: readonly CliModelOption[],
  customModels: readonly string[] = []
): CliModelOption[] {
  const out: CliModelOption[] = [...probed];
  for (const raw of customModels) {
    const id = raw.trim();
    if (!id || out.some((m) => m.id === id)) continue;
    out.push({ id, name: id, source: "custom" });
  }
  return out;
}

export function resolveAcpLaunchArgs(instance: CliInstanceInfo): string[] {
  if (instance.source === "custom" && instance.customConfig) {
    return instance.customConfig.args;
  }
  switch (instance.id) {
    case "gemini":
    case "codebuddy":
    case "qoder":
      return ["--acp"];
    case "opencode-system":
      return ["acp"];
    case "agy":
      return ["acp", "--sandbox", "--include-default-customizations=false"];
    default:
      return ["--acp"];
  }
}

export function forwardAcpUpdate(
  update: AcpSessionUpdate,
  stepsById: Map<string, AssistantToolStep>,
  onDelta: (d: string) => void,
  onThought: (d: string) => void,
  onToolStep: (s: AssistantToolStep) => void
): void {
  if (update.sessionUpdate === "agent_message_chunk" && typeof update.content?.text === "string") {
    onDelta(update.content.text);
  } else if (
    update.sessionUpdate === "agent_thought_chunk" &&
    typeof update.content?.text === "string"
  ) {
    onThought(update.content.text);
  } else if (
    (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") &&
    update.toolCallId
  ) {
    const mappedStatus =
      update.status === "completed" ? "done" : update.status === "failed" ? "error" : "running";
    const prev = stepsById.get(update.toolCallId);
    const step: AssistantToolStep = {
      id: update.toolCallId,
      tool: update.kind || prev?.tool || "acp_tool",
      label: update.title || prev?.label || "执行工具",
      targetPath: update.locations?.[0]?.path ?? prev?.targetPath,
      status: mappedStatus
    };
    stepsById.set(step.id, step);
    onToolStep(step);
  }
}

function isUnsupportedRpcMethodError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /-32601|method not found|unsupported.*method|not implemented/i.test(msg);
}

const acpClientConfigOptionsCache = new WeakMap<
  AcpClient,
  AcpSessionMetadata["configOptions"]
>();

function resolveAcpEffortConfigValue(
  option: { id: string; currentValue?: string; values?: string[] },
  effectiveEffort: string
): string | null {
  const values = option.values;
  if (!values || values.length === 0) {
    return effectiveEffort === "off" ? null : effectiveEffort;
  }
  const exact = values.find((v) => v.toLowerCase() === effectiveEffort.toLowerCase());
  if (exact) return exact;
  if (effectiveEffort === "off") {
    return values.find((v) => /^(?:off|none|disabled)$/i.test(v)) ?? null;
  }
  if (effectiveEffort === "ultra") {
    return values.find((v) => /^(?:max|xhigh|high)$/i.test(v)) ?? null;
  }
  if (effectiveEffort === "max") {
    return values.find((v) => /^(?:xhigh|high)$/i.test(v)) ?? null;
  }
  if (effectiveEffort === "xhigh") {
    return values.find((v) => /^(?:max|high)$/i.test(v)) ?? null;
  }
  return null;
}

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
    if (!instance.commandPath) {
      throw new Error(`未检测到 ${instance.name} 可执行文件（${instance.command}）`);
    }
    const extraEnv = {
      ...(instance.customConfig?.envVars ?? {})
    };
    const stripPrefixes = instance.id === "opencode-system" ? ["OPENCODE_"] : undefined;
    const baseEnv = buildExternalCliEnv(process.env, extraEnv, stripPrefixes);
    if (instance.id === "opencode-system" && opencodeEnvVars) {
      Object.assign(baseEnv, opencodeEnvVars);
    }
    return {
      command: instance.commandPath,
      args: resolveAcpLaunchArgs(instance),
      env: baseEnv,
      stripPrefixes
    };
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

    const { effectiveModelId, effectiveEffort } = resolveEffectiveCliModelAndEffort(
      input.instance.id,
      input.instance.probe.models,
      input.modelId,
      input.reasoningEffort
    );
    const explicitModel =
      effectiveModelId && effectiveModelId !== CLI_DEFAULT_MODEL_ID
        ? assertSafeCliModelId(effectiveModelId)
        : "";
    if (explicitModel) {
      try {
        await client.setModel(sessionId, explicitModel, input.signal);
      } catch (err) {
        if (!isUnsupportedRpcMethodError(err)) {
          const detail = err instanceof Error ? err.message : String(err);
          throw new Error(`外部工具（${input.instance.name}）拒绝切换模型「${explicitModel}」：${detail}`);
        }
      }
    }

    if (effectiveEffort) {
      const effortOpt = sessionConfigOptions.find((o) =>
        /^(?:reasoning_effort|effort|thinking_level|thought_level|thinking)$/i.test(o.id)
      );
      const mappedValue = effortOpt
        ? resolveAcpEffortConfigValue(effortOpt, effectiveEffort)
        : null;
      if (effortOpt && mappedValue) {
        try {
          await client.setConfigOption(sessionId, effortOpt.id, mappedValue, input.signal);
        } catch {
          // ignore if CLI does not support runtime effort config option
        }
      }
    }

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
      const { effectiveModelId, effectiveEffort } = resolveEffectiveCliModelAndEffort(
        input.instance.id,
        input.instance.probe.models,
        input.modelId,
        input.reasoningEffort
      );
      const explicitModel =
        effectiveModelId && effectiveModelId !== CLI_DEFAULT_MODEL_ID
          ? assertSafeCliModelId(effectiveModelId)
          : "";
      let appliedModel: string | undefined;
      if (explicitModel) {
        try {
          await client.setModel(sessionId, explicitModel, input.signal);
          appliedModel = explicitModel;
        } catch (err) {
          if (!isUnsupportedRpcMethodError(err)) {
            const detail = err instanceof Error ? err.message : String(err);
            throw new Error(`外部工具（${input.instance.name}）拒绝切换模型「${explicitModel}」：${detail}`);
          }
        }
      }
      if (effectiveEffort) {
        const effortOpt = sessionConfigOptions.find((o) =>
          /^(?:reasoning_effort|effort|thinking_level|thought_level|thinking)$/i.test(o.id)
        );
        const mappedValue = effortOpt
          ? resolveAcpEffortConfigValue(effortOpt, effectiveEffort)
          : null;
        if (effortOpt && mappedValue) {
          try {
            await client.setConfigOption(sessionId, effortOpt.id, mappedValue, input.signal);
          } catch {
            // ignore unsupported effort option
          }
        }
      }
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

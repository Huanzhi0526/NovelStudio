import { basename } from "node:path";
import {
  CLI_DEFAULT_MODEL_ID,
  type AssistantToolStep,
  type CliInstanceInfo,
  type CliModelOption,
  type ReasoningEffortLevel
} from "../../../shared/types";
import { resolveEffectiveCliModelAndEffort } from "../../../shared/model-normalizer";
import type { AcpClient, AcpSessionUpdate } from "../acp-client";
import { assertSafeCliModelId, buildExternalCliEnv } from "./types";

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
      return "请在终端运行 codebuddy 完成腾讯云登录，或在 ~/.codebuddy/models.json 中配置自定义模型后重试";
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

export function buildAcpLaunchSpec(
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

export function isUnsupportedRpcMethodError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /-32601|method not found|unsupported.*method|not implemented/i.test(msg);
}

export function resolveAcpEffortConfigValue(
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

export async function applyAcpModelAndEffort(params: {
  client: AcpClient;
  sessionId: string;
  instance: CliInstanceInfo;
  modelId: string;
  reasoningEffort?: ReasoningEffortLevel;
  sessionConfigOptions: AcpSessionMetadata["configOptions"];
  signal?: AbortSignal;
}): Promise<string | undefined> {
  const { client, sessionId, instance, modelId, reasoningEffort, sessionConfigOptions, signal } =
    params;
  const { effectiveModelId, effectiveEffort } = resolveEffectiveCliModelAndEffort(
    instance.id,
    instance.probe.models,
    modelId,
    reasoningEffort
  );
  const explicitModel =
    effectiveModelId && effectiveModelId !== CLI_DEFAULT_MODEL_ID
      ? assertSafeCliModelId(effectiveModelId)
      : "";
  let appliedModel: string | undefined;
  if (explicitModel) {
    try {
      await client.setModel(sessionId, explicitModel, signal);
      appliedModel = explicitModel;
    } catch (err) {
      if (!isUnsupportedRpcMethodError(err)) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new Error(`外部工具（${instance.name}）拒绝切换模型「${explicitModel}」：${detail}`);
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
        await client.setConfigOption(sessionId, effortOpt.id, mappedValue, signal);
      } catch {
        // ignore if CLI does not support runtime effort config option
      }
    }
  }
  return appliedModel;
}

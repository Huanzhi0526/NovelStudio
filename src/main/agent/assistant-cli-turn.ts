import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  CLI_DEFAULT_MODEL_ID,
  type AssistantStreamEvent,
  type AssistantToolStep,
  type ResolvedHarnessId
} from "../../shared/types";
import { evaluateAcpPermission } from "./assistant-acp-runner";
import type { AssistantServiceExtendedOptions } from "./assistant-target-resolver";
import type { BookEntry } from "./assistant-types";
import type { CliRegistry } from "./cli-drivers/cli-registry";
import { McpHttpServer } from "./mcp-server";
import { getToolDisplayMeta, type ToolExecutionContext } from "./mcp-tools";

export async function ensureEntryMcpServer(params: {
  entry: BookEntry;
  createToolContext: (entry: BookEntry) => ToolExecutionContext;
  emit: (event: AssistantStreamEvent) => void;
}): Promise<{ url: string; token: string }> {
  const { entry, createToolContext, emit } = params;
  if (!entry.mcpServer) {
    entry.mcpServer = new McpHttpServer({
      getContext: () => createToolContext(entry),
      getSignal: () => entry.turnController?.signal,
      onToolActivity: (phase, name, args, detail) => {
        const meta = getToolDisplayMeta(name, args);
        if (phase === "start") {
          entry.liveToolSteps.push({
            id: randomUUID(),
            tool: name,
            label: meta.label,
            ...(meta.targetPath ? { targetPath: meta.targetPath } : {}),
            status: "running"
          });
          entry.activity = meta.label;
        } else {
          const idx = [...entry.liveToolSteps]
            .reverse()
            .findIndex((s) => s.tool === name && s.status === "running");
          if (idx >= 0) {
            const realIdx = entry.liveToolSteps.length - 1 - idx;
            entry.liveToolSteps[realIdx] = {
              ...entry.liveToolSteps[realIdx],
              status: phase === "done" ? "done" : "error",
              ...(detail ? { detail } : {})
            };
          }
        }
        if (entry.requestId) {
          emit({
            bookKey: entry.bookKey,
            type: "tool_step",
            requestId: entry.requestId,
            activity: entry.activity,
            steps: [...entry.liveToolSteps]
          });
        }
      }
    });
  }
  const info = await entry.mcpServer.start();
  return { url: info.url, token: info.token };
}

export async function executeExternalCliTurn(params: {
  opts: AssistantServiceExtendedOptions;
  cliRegistry: CliRegistry;
  entry: BookEntry;
  cliInstanceId?: string;
  channelLabel: string;
  requestedModelId?: string;
  reasoningEffort?: import("../../shared/types").ReasoningEffortLevel;
  systemPrompt: string;
  historyMessages: Array<{ role: "user" | "assistant"; content: string }>;
  userPrompt: string;
  kbPriorityEnabled: boolean;
  activeKbStamp: string;
  kbPolicyHash: string;
  signal: AbortSignal;
  emit: (event: AssistantStreamEvent) => void;
  closeEntryAcp: (entry: BookEntry) => Promise<void>;
  ensureMcpServer: (entry: BookEntry) => Promise<{ url: string; token: string }>;
  streamCallbacks: {
    onDelta: (delta: string) => void;
    onThought: (delta: string) => void;
    onToolStep: (step: AssistantToolStep) => void;
  };
}): Promise<{ text: string; thought: string }> {
  const {
    opts,
    cliRegistry,
    entry,
    cliInstanceId,
    channelLabel,
    requestedModelId,
    reasoningEffort,
    systemPrompt,
    historyMessages,
    userPrompt,
    kbPriorityEnabled,
    activeKbStamp,
    kbPolicyHash,
    signal,
    emit,
    closeEntryAcp,
    ensureMcpServer,
    streamCallbacks
  } = params;

  const cliId = cliInstanceId?.trim() || "agy";
  const instance =
    cliRegistry.getInstance(cliId, false) ?? cliRegistry.getInstance(cliId, true);
  if (!instance || !instance.available) {
    throw new Error(
      `选定的外部 CLI 通道「${channelLabel}」当前不可用或未安装，请在「设置 → AI 引擎」确认安装或切换其他通道。`
    );
  }

  const requestedModel = requestedModelId?.trim() || CLI_DEFAULT_MODEL_ID;
  const explicitOpencodeModel =
    requestedModel !== CLI_DEFAULT_MODEL_ID ? requestedModel : undefined;
  const opencodeConn =
    instance.id === "opencode-system"
      ? opts.apiConnectionManager
        ? opts.apiConnectionManager.resolveConnection(undefined, explicitOpencodeModel)
        : opts.providerManager.resolveConnection(undefined, explicitOpencodeModel)
      : null;

  const launchFingerprint = JSON.stringify({
    id: instance.id,
    commandPath: instance.commandPath,
    args: instance.customConfig?.args ?? null,
    envVars: instance.customConfig?.envVars ?? null,
    modelId: requestedModel,
    reasoningEffort: reasoningEffort ?? "default",
    cwd: entry.store.sessionDir,
    kbPriorityEnabled,
    activeKbStamp,
    kbPolicyHash,
    ...(opencodeConn
      ? {
          opencodeBaseUrl: opencodeConn.baseUrl,
          opencodeProtocol: opencodeConn.protocol,
          opencodeModel: opencodeConn.model,
          opencodeHasApiKey: opencodeConn.hasApiKey
        }
      : {})
  });

  if (entry.acpClient && entry.acpLaunchFingerprint !== launchFingerprint) {
    await closeEntryAcp(entry);
  }

  const mcpInfo = await ensureMcpServer(entry);
  let opencodeEnvVars: Record<string, string> | undefined;
  if (opencodeConn) {
    const connProtocol = opencodeConn.protocol === "anthropic" ? "anthropic" : "openai";
    const connProviderId =
      "preset" in opencodeConn && opencodeConn.preset ? opencodeConn.preset.id : "openai";
    opencodeEnvVars = opts.harnessRegistry.writeIsolatedOpencodeConfig({
      providerId: connProviderId,
      protocol: connProtocol,
      baseUrl: opencodeConn.baseUrl,
      model: opencodeConn.model,
      hasApiKey: opencodeConn.hasApiKey,
      apiKey: opencodeConn.apiKey,
      mcpUrl: mcpInfo.url,
      mcpToken: mcpInfo.token,
      mode: "chat",
      readOnlySkillsDir: join(entry.store.sessionDir, ".agents", "skills")
    }).envVars;
  }

  const thread = entry.store.getActiveThread();
  const driver = cliRegistry.getDriverForInstance(instance.id);
  entry.activity = `正在通过 ${instance.name} 生成…`;
  const canReuseAcp =
    entry.acpHarnessId === instance.id && entry.acpLaunchFingerprint === launchFingerprint;
  const driverRes = await driver.runChatTurn({
    instance,
    modelId: requestedModel,
    reasoningEffort,
    systemPrompt,
    historyMessages,
    userPrompt,
    cwd: entry.store.sessionDir,
    bookRoot: entry.bookRoot,
    mcpUrl: mcpInfo.url,
    mcpToken: mcpInfo.token,
    signal,
    existingClient: canReuseAcp ? entry.acpClient : null,
    existingSessionId: canReuseAcp ? entry.acpSessionId : null,
    onAcpClientCreated: (client, sessionId) => {
      entry.acpClient = client;
      entry.acpSessionId = sessionId;
      entry.acpHarnessId = instance.id as ResolvedHarnessId;
      entry.acpLaunchFingerprint = launchFingerprint;
      thread.acpSessionId = sessionId;
      entry.store.saveThread(thread);
    },
    onAcpClientRetired: () => {
      entry.acpClient = null;
      entry.acpSessionId = null;
      entry.acpHarnessId = null;
      entry.acpLaunchFingerprint = null;
    },
    ...streamCallbacks,
    onPermissionRequest: (permParams) => evaluateAcpPermission(entry, permParams, emit),
    opencodeEnvVars
  });
  return {
    text: driverRes.text || entry.partial,
    thought: driverRes.thought || entry.partialThought
  };
}

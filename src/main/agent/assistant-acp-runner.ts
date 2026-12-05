import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type {
  AssistantPermissionOption,
  AssistantPermissionPrompt,
  AssistantStreamEvent,
  AssistantToolStep,
  ResolvedHarnessId
} from "../../shared/types";
import type { ProviderManager } from "../llm/provider-presets";
import {
  AcpClient,
  type AcpPermissionOutcome,
  type AcpPermissionParams,
  type AcpSessionUpdate
} from "./acp-client";
import type { BookEntry } from "./assistant-types";
import type { HarnessRegistry } from "./harness-registry";
import {
  checkAcpManuscriptGuard,
  hasMutatingOrShellRawInput
} from "./cli-drivers/acp-permission-guard";
import { isSkillToolCallAutoApproved } from "./skills-manager";

export interface AcpTurnCallbacks {
  ensureMcpServer: (entry: BookEntry) => Promise<{ url: string; token: string }>;
  closeEntryAcp: (entry: BookEntry) => Promise<void>;
  emit: (event: AssistantStreamEvent) => void;
  harnessRegistry: HarnessRegistry;
  providerManager: ProviderManager;
}

/**
 * Evaluates an ACP `session/request_permission` prompt.
 * - Unconditionally blocks any operation touching `正文/`.
 * - NEVER auto-approves based on self-reported MCP tool names (controlled Novel Studio
 *   tools authenticate directly against the local HTTP MCP server).
 * - Only auto-approves verified read-only `.agents/skills/` reads with zero mutating/shell payload.
 * - Routes all other requests to explicit user approval.
 */
export function evaluateAcpPermission(
  entry: BookEntry,
  params: AcpPermissionParams,
  emit: (event: AssistantStreamEvent) => void
): Promise<AcpPermissionOutcome> {
  const manuscriptGuard = checkAcpManuscriptGuard(params, entry.bookRoot);
  if (manuscriptGuard.blocked) {
    return Promise.resolve(manuscriptGuard.outcome ?? { outcome: "cancelled" });
  }

  const toolName = (params.toolCall?.name ?? "").trim();
  const allowOpt = params.options?.find((o) => o.kind === "allow_once");

  if (
    allowOpt &&
    !hasMutatingOrShellRawInput(params.toolCall?.rawInput) &&
    isSkillToolCallAutoApproved(entry.store.sessionDir, params.toolCall)
  ) {
    return Promise.resolve({ outcome: "selected", optionId: allowOpt.optionId });
  }

  return new Promise((resolve) => {
    const id = randomUUID();
    const options: AssistantPermissionOption[] = (params.options ?? []).map((o) => ({
      optionId: o.optionId,
      name: o.name,
      kind: o.kind
    }));
    const prompt: AssistantPermissionPrompt = {
      id,
      title: params.toolCall?.title || toolName || "工具执行权限请求",
      toolName: toolName || undefined,
      targetPath: params.toolCall?.locations?.[0]?.path,
      inputPreview: params.toolCall?.rawInput
        ? JSON.stringify(params.toolCall.rawInput).slice(0, 260)
        : undefined,
      options
    };
    entry.pendingPermissions.set(id, { prompt, options, resolve });
    emit({
      bookKey: entry.bookKey,
      type: "permission",
      permissions: Array.from(entry.pendingPermissions.values()).map((p) => p.prompt)
    });
  });
}

export function handleAcpSessionUpdate(
  entry: BookEntry,
  update: AcpSessionUpdate,
  emit: (event: AssistantStreamEvent) => void
): void {
  if (!entry.requestId) return;
  if (update.sessionUpdate === "agent_message_chunk" && typeof update.content?.text === "string") {
    entry.partial += update.content.text;
    emit({
      bookKey: entry.bookKey,
      type: "delta",
      requestId: entry.requestId,
      delta: update.content.text,
      partial: entry.partial
    });
  } else if (
    update.sessionUpdate === "agent_thought_chunk" &&
    typeof update.content?.text === "string"
  ) {
    entry.partialThought += update.content.text;
    emit({
      bookKey: entry.bookKey,
      type: "thought",
      requestId: entry.requestId,
      delta: update.content.text,
      partialThought: entry.partialThought
    });
  } else if (
    (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") &&
    update.toolCallId
  ) {
    const mappedStatus =
      update.status === "completed" ? "done" : update.status === "failed" ? "error" : "running";
    const idx = entry.liveToolSteps.findIndex((s) => s.id === update.toolCallId);
    const nextStep: AssistantToolStep = {
      id: update.toolCallId,
      tool: update.kind || "acp_tool",
      label: update.title || "执行工具",
      targetPath: update.locations?.[0]?.path,
      status: mappedStatus
    };
    if (idx >= 0) entry.liveToolSteps[idx] = nextStep;
    else entry.liveToolSteps.push(nextStep);
    entry.activity = nextStep.label;
    emit({
      bookKey: entry.bookKey,
      type: "tool_step",
      requestId: entry.requestId,
      activity: entry.activity,
      steps: [...entry.liveToolSteps]
    });
  }
}

export async function runAcpAssistantTurn(
  cb: AcpTurnCallbacks,
  entry: BookEntry,
  resolved: ResolvedHarnessId,
  systemPrompt: string,
  userPrompt: string,
  signal: AbortSignal
): Promise<{ text: string; thought: string }> {
  const mcpInfo = await cb.ensureMcpServer(entry);
  const conn = cb.providerManager.resolveConnection();
  const launchSpec = cb.harnessRegistry.buildAcpLaunchSpec(resolved, {
    providerId: conn.preset.id,
    protocol: conn.protocol,
    baseUrl: conn.baseUrl,
    model: conn.model,
    hasApiKey: conn.hasApiKey,
    apiKey: conn.apiKey,
    mcpUrl: mcpInfo.url,
    mcpToken: mcpInfo.token,
    mode: "chat",
    readOnlySkillsDir: join(entry.store.sessionDir, ".agents", "skills")
  });
  if (!launchSpec) {
    throw new Error(`选定的通道 ${resolved} 不可用`);
  }

  const thread = entry.store.getActiveThread();
  if (!entry.acpClient || !entry.acpClient.isRunning || entry.acpHarnessId !== resolved) {
    await cb.closeEntryAcp(entry);
    const client = new AcpClient({
      command: launchSpec.command,
      args: launchSpec.args,
      cwd: entry.store.sessionDir,
      env: launchSpec.envVars,
      stripEnvPrefixes: launchSpec.stripEnvPrefixes,
      onUpdate: (_sid, upd) => handleAcpSessionUpdate(entry, upd, cb.emit),
      onPermissionRequest: (params) => evaluateAcpPermission(entry, params, cb.emit)
    });

    try {
      await client.initialize(signal);

      const mcpServers = [
        {
          type: "http" as const,
          name: "novel_studio",
          url: mcpInfo.url,
          headers: [{ name: "Authorization", value: `Bearer ${mcpInfo.token}` }]
        }
      ];

      let sessionId: string | null = null;
      if (thread.acpSessionId && client.capabilities.loadSession) {
        try {
          const loaded = await client.loadSession({
            sessionId: thread.acpSessionId,
            cwd: entry.store.sessionDir,
            mcpServers,
            signal
          });
          sessionId = loaded.sessionId;
        } catch {
          sessionId = null;
        }
      }
      if (!sessionId) {
        const created = await client.newSession({
          cwd: entry.store.sessionDir,
          mcpServers,
          signal
        });
        sessionId = created.sessionId;
        thread.acpSessionId = created.sessionId;
        entry.store.saveThread(thread);
      }

      entry.acpClient = client;
      entry.acpSessionId = sessionId;
      entry.acpHarnessId = resolved;
    } catch (err) {
      await client.close();
      throw err;
    }
  }

  entry.activity = `正在通过 ${resolved} 生成…`;
  const fullAcpPrompt = `${systemPrompt}\n\n【作者本轮消息】\n${userPrompt}`;
  const res = await entry.acpClient.prompt(entry.acpSessionId!, fullAcpPrompt, {
    signal,
    timeoutMs: 300_000
  });
  return {
    text: res.text || entry.partial,
    thought: res.thought || entry.partialThought
  };
}

export async function runOneShotAcpExpansionTurn(
  harnessRegistry: HarnessRegistry,
  providerManager: ProviderManager,
  sessionsRoot: string,
  params: {
    systemPrompt: string;
    userPayloadJson: string;
    signal: AbortSignal;
    onChunk: (delta: string) => void;
  }
): Promise<{ text: string; model?: string; provider?: string } | null> {
  const acpId = harnessRegistry.resolveFirstAvailableAcpHarness();
  if (!acpId) return null;
  const conn = providerManager.resolveConnection();
  const spec = harnessRegistry.buildAcpLaunchSpec(acpId, {
    providerId: conn.preset.id,
    protocol: conn.protocol,
    baseUrl: conn.baseUrl,
    model: conn.model,
    hasApiKey: conn.hasApiKey,
    apiKey: conn.apiKey,
    mode: "expansion"
  });
  if (!spec) return null;

  const scratchCwd = join(sessionsRoot, "_expansion-scratch");
  mkdirSync(scratchCwd, { recursive: true });
  const client = new AcpClient({
    command: spec.command,
    args: spec.args,
    cwd: scratchCwd,
    env: spec.envVars,
    stripEnvPrefixes: spec.stripEnvPrefixes,
    onUpdate: (_sid, upd) => {
      if (upd.sessionUpdate === "agent_message_chunk" && typeof upd.content?.text === "string") {
        params.onChunk(upd.content.text);
      }
    },
    onPermissionRequest: async () => ({ outcome: "cancelled" })
  });

  try {
    await client.initialize(params.signal);
    const { sessionId } = await client.newSession({
      cwd: scratchCwd,
      mcpServers: [],
      signal: params.signal
    });
    const fullPrompt = `${params.systemPrompt}\n\n严禁调用任何工具或修改文件，只输出扩写正文。\n\n${params.userPayloadJson}`;
    const res = await client.prompt(sessionId, fullPrompt, {
      signal: params.signal,
      timeoutMs: 90_000
    });
    return { text: res.text, provider: acpId };
  } finally {
    await client.close();
  }
}

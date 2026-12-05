import { createHash, randomUUID } from "node:crypto";
import type {
  AssistantMessage,
  AssistantRuntimeState,
  AssistantSendPayload,
  AssistantStreamEvent,
  AssistantToolStep,
  KbCitation
} from "../../shared/types";
import { buildKbConnectorProfilesPrompt } from "../reference/kb-agent-onboarding";
import {
  buildKbDirectoryMapPrompt,
  retrieveKbPriorityContext
} from "../reference/kb-first-retriever";
import { executeExternalCliTurn } from "./assistant-cli-turn";
import {
  buildBookSystemPrompt,
  buildUserTurnPrompt,
  formatHistoryMessages
} from "./assistant-context";
import { buildHandoffContext } from "./assistant-handoff";
import {
  buildTargetIdentity,
  recordEntryKbCitation,
  resolveAssistantTarget,
  type AssistantServiceExtendedOptions
} from "./assistant-target-resolver";
import type { BookEntry } from "./assistant-types";
import type { CliRegistry } from "./cli-drivers/cli-registry";
import type { ToolExecutionContext } from "./mcp-tools";
import { runPiAssistantTurn } from "./pi-assistant-runner";
import { deriveThreadTitle } from "./session-store";

export const MAX_LIVE_PARTIAL_CHARS = 512_000;

export function appendBoundedStreamText(current: string, delta: string): string {
  if (!delta || current.length >= MAX_LIVE_PARTIAL_CHARS) return current;
  const remaining = MAX_LIVE_PARTIAL_CHARS - current.length;
  return delta.length <= remaining ? current + delta : current + delta.slice(0, remaining);
}

function buildStreamCallbacks(
  entry: BookEntry,
  requestId: string,
  emit: (event: AssistantStreamEvent) => void
) {
  return {
    onDelta: (delta: string) => {
      entry.partial = appendBoundedStreamText(entry.partial, delta);
      emit({ bookKey: entry.bookKey, type: "delta", requestId, delta, partial: entry.partial });
    },
    onThought: (delta: string) => {
      entry.partialThought = appendBoundedStreamText(entry.partialThought, delta);
      emit({
        bookKey: entry.bookKey,
        type: "thought",
        requestId,
        delta,
        partialThought: entry.partialThought
      });
    },
    onToolStep: (step: AssistantToolStep) => {
      const idx = entry.liveToolSteps.findIndex((s) => s.id === step.id);
      if (idx >= 0) entry.liveToolSteps[idx] = step;
      else entry.liveToolSteps.push(step);
      entry.activity = step.label;
      emit({
        bookKey: entry.bookKey,
        type: "tool_step",
        requestId,
        activity: entry.activity,
        steps: [...entry.liveToolSteps]
      });
    }
  };
}

function assembleKbTurnContext(params: {
  opts: AssistantServiceExtendedOptions;
  entry: BookEntry;
  cleanText: string;
  kbPriorityEnabled: boolean;
  onCitation: (citation: KbCitation) => void;
}) {
  const { opts, entry, cleanText, kbPriorityEnabled, onCitation } = params;
  let kbDirectoryMap = "";
  let kbContextBlock = "";
  let kbConnectorProfiles = "";
  let activeConnectorCount = 0;
  const stampParts: string[] = [];

  if (kbPriorityEnabled && opts.kbStore) {
    const activeMounts = opts.kbStore
      .listMounts(entry.bookKey)
      .filter((m) => m.effectiveEnabled);
    if (activeMounts.length > 0) {
      stampParts.push(activeMounts.map((m) => `${m.id}:${m.lastSyncedAt ?? ""}`).join("|"));
      kbDirectoryMap = buildKbDirectoryMapPrompt(opts.kbStore, entry.bookKey);
      const retrieval = retrieveKbPriorityContext(opts.kbStore, cleanText, {
        bookKey: entry.bookKey
      });
      kbContextBlock = retrieval.contextBlock;
      for (const cit of retrieval.citations) {
        onCitation(cit);
      }
    }
  }

  if (kbPriorityEnabled && opts.kbConnectorStore) {
    const activeConnectors = opts.kbConnectorStore
      .listConnectors(entry.bookKey)
      .filter((c) => c.effectiveEnabled);
    activeConnectorCount = activeConnectors.length;
    if (activeConnectors.length > 0) {
      stampParts.push(
        activeConnectors
          .map((c) => `${c.id}:${c.updatedAt}:${c.profileUpdatedAt ?? ""}`)
          .join("|")
      );
      kbConnectorProfiles = buildKbConnectorProfilesPrompt(
        opts.kbConnectorStore,
        entry.bookKey
      );
    }
  }

  const activeKbStamp = stampParts.length > 0 ? stampParts.join("||") : "off";
  const kbPolicyHash = createHash("sha256")
    .update(JSON.stringify({ kbPriorityEnabled, kbDirectoryMap, kbConnectorProfiles }))
    .digest("hex")
    .slice(0, 16);

  return {
    kbDirectoryMap,
    kbContextBlock,
    kbConnectorProfiles,
    activeConnectorCount,
    activeKbStamp,
    kbPolicyHash
  };
}

export async function executeAssistantTurn(params: {
  opts: AssistantServiceExtendedOptions;
  cliRegistry: CliRegistry;
  entry: BookEntry;
  payload: AssistantSendPayload;
  cleanText: string;
  requestId: string;
  controller: AbortController;
  emit: (event: AssistantStreamEvent) => void;
  buildRuntimeState: (entry: BookEntry) => AssistantRuntimeState;
  closeEntryAcp: (entry: BookEntry) => Promise<void>;
  ensureMcpServer: (entry: BookEntry) => Promise<{ url: string; token: string }>;
  createToolContext: (entry: BookEntry) => ToolExecutionContext;
}): Promise<AssistantRuntimeState> {
  const {
    opts,
    cliRegistry,
    entry,
    payload,
    cleanText,
    requestId,
    controller,
    emit,
    buildRuntimeState,
    closeEntryAcp,
    ensureMcpServer,
    createToolContext
  } = params;

  const thread = entry.store.getActiveThread();
  let userMsg: AssistantMessage | null = null;
  try {
    const priorMessages = [...thread.messages];
    const previousTargetSignature = thread.lastTargetSignature;
    const previousTargetLabel = thread.lastTargetLabel;
    const resolvedTarget = resolveAssistantTarget(opts, cliRegistry);
    const targetIdentity = buildTargetIdentity(resolvedTarget);

    if (previousTargetSignature && previousTargetSignature !== targetIdentity.signature) {
      await closeEntryAcp(entry);
      thread.acpSessionId = null;
    }

    const handoff = buildHandoffContext({
      previousTargetSignature,
      previousTargetLabel,
      nextTargetSignature: targetIdentity.signature,
      nextTargetLabel: targetIdentity.label,
      messages: priorMessages,
      compactedSummary: thread.compactedSummary
    });

    userMsg = {
      id: randomUUID(),
      kind: "chat",
      role: "user",
      text: cleanText,
      createdAt: new Date().toISOString(),
      ...(payload.mentions?.length ? { mentions: [...new Set(payload.mentions)] } : {}),
      ...(payload.attachments?.length
        ? {
            attachments: payload.attachments.map((a) => ({
              filePath: a.relPath,
              startLine: a.startLine,
              endLine: a.endLine,
              preview: a.text.slice(0, 160)
            }))
          }
        : {})
    };
    thread.messages.push(userMsg);
    if (thread.title === "新对话") thread.title = deriveThreadTitle([userMsg]);
    entry.store.saveThread(thread);
    emit({ bookKey: entry.bookKey, type: "snapshot", state: buildRuntimeState(entry) });

    const enabledSkills = opts.skillsManager
      .listSkills(entry.bookKey)
      .skills.filter((s) => s.effectiveEnabled);
    opts.skillsManager.syncWorkspaceSkills(
      entry.store.sessionDir,
      enabledSkills.map((s) => s.id)
    );

    const currentSettings = opts.settingsStore.load();
    const kbPriorityEnabled =
      payload.kbPriorityEnabled ?? (currentSettings.kbPriorityEnabled !== false);
    const kbCtx = assembleKbTurnContext({
      opts,
      entry,
      cleanText,
      kbPriorityEnabled,
      onCitation: (cit) => recordEntryKbCitation(entry, cit)
    });

    const systemPrompt = buildBookSystemPrompt({
      bookTitle: entry.bookTitle,
      adapter: entry.adapter,
      enabledSkills,
      hasActiveKb: Boolean(kbCtx.kbDirectoryMap),
      hasActiveConnectors: kbCtx.activeConnectorCount > 0,
      kbPriorityEnabled
    });
    const userPrompt = buildUserTurnPrompt(
      entry.adapter,
      payload,
      kbCtx.kbContextBlock,
      kbCtx.kbDirectoryMap,
      handoff.triggered ? handoff.handoffXml : undefined,
      kbCtx.kbConnectorProfiles
    );

    const historyMsgs = handoff.triggered
      ? formatHistoryMessages(handoff.retainedMessages, "")
      : formatHistoryMessages(priorMessages, thread.compactedSummary);
    const streamCallbacks = buildStreamCallbacks(entry, requestId, emit);
    let result: { text: string; thought: string };

    if (resolvedTarget.target.kind === "builtin-pi") {
      const conn = opts.apiConnectionManager
        ? opts.apiConnectionManager.resolveConnection(
            resolvedTarget.target.connectionId ?? resolvedTarget.target.providerId,
            resolvedTarget.target.modelId
          )
        : opts.providerManager.resolveConnection(
            resolvedTarget.target.providerId,
            resolvedTarget.target.modelId
          );
      const connName = "name" in conn ? conn.name : conn.preset.name;
      entry.activity = `正在调用 ${connName} (${conn.model})…`;
      result = await runPiAssistantTurn({
        connection: conn,
        reasoningEffort: resolvedTarget.target.reasoningEffort,
        systemPrompt,
        historyMessages: historyMsgs,
        userPrompt,
        toolContext: createToolContext(entry),
        signal: controller.signal,
        ...streamCallbacks
      });
    } else {
      result = await executeExternalCliTurn({
        opts,
        cliRegistry,
        entry,
        cliInstanceId: resolvedTarget.target.cliInstanceId,
        channelLabel: resolvedTarget.channelLabel,
        requestedModelId: resolvedTarget.target.modelId,
        reasoningEffort: resolvedTarget.target.reasoningEffort,
        systemPrompt,
        historyMessages: historyMsgs,
        userPrompt,
        kbPriorityEnabled,
        activeKbStamp: kbCtx.activeKbStamp,
        kbPolicyHash: kbCtx.kbPolicyHash,
        signal: controller.signal,
        emit,
        closeEntryAcp,
        ensureMcpServer,
        streamCallbacks
      });
    }

    if (handoff.triggered) {
      const handoffMsg: AssistantMessage = {
        id: randomUUID(),
        kind: "handoff",
        role: "system",
        text: `已切换至 ${targetIdentity.label} · 已自动交接前序上下文`,
        createdAt: new Date().toISOString(),
        handoffMeta: {
          fromLabel: handoff.fromLabel,
          toLabel: handoff.toLabel,
          omittedCount: handoff.omittedCount,
          handoffSummary: handoff.summaryText
        }
      };
      const userIdx = userMsg ? thread.messages.indexOf(userMsg) : -1;
      if (userIdx >= 0) {
        thread.messages.splice(userIdx, 0, handoffMsg);
      } else {
        thread.messages.push(handoffMsg);
      }
    }

    thread.messages.push({
      id: randomUUID(),
      kind: "chat",
      role: "assistant",
      text: result.text.trim() || "（模型本轮未输出文本内容）",
      createdAt: new Date().toISOString(),
      ...(result.thought.trim() ? { thought: result.thought.trim() } : {}),
      ...(entry.liveToolSteps.length > 0 ? { toolSteps: [...entry.liveToolSteps] } : {}),
      ...(entry.liveFileChanges.length > 0 ? { fileChanges: [...entry.liveFileChanges] } : {}),
      ...(entry.liveKbCitations.length > 0 ? { kbCitations: [...entry.liveKbCitations] } : {})
    });
    thread.lastTargetSignature = targetIdentity.signature;
    thread.lastTargetLabel = targetIdentity.label;
    entry.store.saveThread(thread);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const code =
      err && typeof err === "object" && "code" in err && typeof err.code === "string"
        ? err.code
        : "ASSISTANT_FAILED";
    entry.lastError = { code, message: msg };
    if (entry.partial.trim()) {
      thread.messages.push({
        id: randomUUID(),
        kind: "chat",
        role: "assistant",
        text: `${entry.partial}\n\n> [已中断: ${msg}]`,
        createdAt: new Date().toISOString(),
        ...(entry.partialThought.trim() ? { thought: entry.partialThought.trim() } : {}),
        ...(entry.liveToolSteps.length > 0 ? { toolSteps: [...entry.liveToolSteps] } : {}),
        ...(entry.liveFileChanges.length > 0 ? { fileChanges: [...entry.liveFileChanges] } : {}),
        ...(entry.liveKbCitations.length > 0 ? { kbCitations: [...entry.liveKbCitations] } : {})
      });
      entry.store.saveThread(thread);
    }
    emit({ bookKey: entry.bookKey, type: "error", requestId, error: msg, code, state: buildRuntimeState(entry) });
  } finally {
    entry.busy = false;
    entry.requestId = null;
    entry.turnController = null;
    entry.activity = "";
    entry.partial = "";
    entry.partialThought = "";
    entry.liveToolSteps = [];
    entry.liveFileChanges = [];
    entry.liveKbCitations = [];
    entry.pendingScopeSync = false;
    for (const p of entry.pendingPermissions.values()) p.resolve({ outcome: "cancelled" });
    entry.pendingPermissions.clear();
    emit({ bookKey: entry.bookKey, type: "done", state: buildRuntimeState(entry) });
  }

  return buildRuntimeState(entry);
}

import { join } from "node:path";
import {
  CLI_DEFAULT_MODEL_ID,
  type AssistantFileChange,
  type AssistantManuscriptPermissionScope,
  type AssistantStreamEvent,
  type AssistantToolStep,
  type FileWriteSnapshot,
  type ResolvedHarnessId
} from "../../shared/types";
import { SandboxError } from "../book/book-sandbox-fs";
import {
  collectAllowedReadRoots,
  evaluateAcpPermission
} from "./assistant-acp-runner";
import { recordEntryKbCitation } from "./assistant-context";
import { ensureEntryMcpServer, issueExternalCliMcpGrant } from "./assistant-mcp-grant";
import type { AssistantModeStore } from "./assistant-mode-store";
import {
  isManuscriptWriteChannelIsolated,
  syncBoardOrCardsOnFileChange,
  type AssistantServiceExtendedOptions
} from "./assistant-target-resolver";
import type { BookEntry } from "./assistant-types";
import type { CliRegistry } from "./cli-drivers/cli-registry";
import type { CliDriverTurnInput } from "./cli-drivers/types";
import type { ManuscriptPermissionStore } from "./manuscript-permission-store";
import type { McpHttpServer } from "./mcp-server";
import type { ToolExecutionContext } from "./mcp-tools";

export { ensureEntryMcpServer, isManuscriptWriteChannelIsolated };

export function clearEntryPendingPermissions(
  entry: BookEntry,
  emit?: (event: AssistantStreamEvent) => void
): void {
  const hadPending = entry.pendingPermissions.size > 0;
  for (const p of entry.pendingPermissions.values()) {
    p.resolve({ outcome: "cancelled" });
  }
  entry.pendingPermissions.clear();
  if (hadPending && emit) {
    emit({ bookKey: entry.bookKey, type: "permission", permissions: [] });
  }
}

export function resetEntrySessionScope(
  entry: BookEntry,
  emit?: (event: AssistantStreamEvent) => void
): void {
  entry.sessionManuscriptWriteAllowed = false;
  entry.activeTurnAllowManuscriptWrite = false;
  entry.acpPolicyEpoch = (entry.acpPolicyEpoch ?? 0) + 1;
  entry.sessionApprovedToolKeys?.clear();
  clearEntryPendingPermissions(entry, emit);
}

export interface EntryToolContextOverrides {
  allowManuscriptWrite?: boolean;
  extraTurnActiveCheck?: () => boolean;
}

export function buildEntryToolExecutionContext(params: {
  entry: BookEntry;
  opts: AssistantServiceExtendedOptions;
  modeStore: AssistantModeStore;
  recordWriteCheckpoint: (
    entry: BookEntry,
    snapshot: FileWriteSnapshot,
    summary: string,
    stagedChangeId?: string
  ) => AssistantFileChange;
  overrides?: EntryToolContextOverrides;
}): ToolExecutionContext {
  const { entry, opts, recordWriteCheckpoint, overrides } = params;
  const boundTurnToken = entry.activeTurnToken;
  const boundThreadId = entry.activeTurnThreadId;
  const isTurnActive = (): boolean =>
    Boolean(
      boundTurnToken &&
        entry.busy &&
        entry.activeTurnToken === boundTurnToken &&
        entry.turnController &&
        !entry.turnController.signal.aborted &&
        entry.store.getActiveThread().id === boundThreadId &&
        (!overrides?.extraTurnActiveCheck || overrides.extraTurnActiveCheck())
    );
  const allowManuscriptWrite = Boolean(
    isTurnActive() &&
      entry.activeTurnAllowManuscriptWrite &&
      overrides?.allowManuscriptWrite !== false
  );
  const frozenSkillIds = isTurnActive() ? [...entry.activeTurnEffectiveSkillIds] : [];
  const timeMachine = opts.timeMachineService ?? null;

  return {
    adapter: entry.adapter,
    referenceProvider: opts.referenceProvider,
    kbProvider: opts.kbStore ?? null,
    kbConnectorStore: opts.kbConnectorStore ?? null,
    kbBookKey: entry.bookKey,
    allowManuscriptWrite,
    isTurnActive,
    ...(timeMachine
      ? {
          recordManuscriptSnapshot: ({ bookRoot, relPath, content }) => {
            const snap = timeMachine.recordSnapshot({
              bookRoot,
              relPath,
              content,
              trigger: "ai_before_write"
            });
            if (!snap || !snap.id) {
              throw new SandboxError(
                "TIME_MACHINE_UNAVAILABLE",
                "时光机未能生成有效的正文写前快照，已中止修改"
              );
            }
          }
        }
      : {}),
    stageWriteCheckpoint: (meta, summary) => entry.store.stagePendingCheckpoint(meta, summary),
    abortWriteCheckpoint: (changeId) => entry.store.abortPendingCheckpoint(changeId),
    readSkillFile: (skillId, filePath) => {
      if (!isTurnActive()) {
        throw new Error("当前没有活跃的创作助手回合，禁止读取技能文件");
      }
      return opts.skillsManager.readEnabledSkillFile(frozenSkillIds, skillId, filePath);
    },
    onKbCitation: (citation) => recordEntryKbCitation(entry, citation),
    isWebSearchEnabled: () => opts.settingsStore.load().webSearchEnabled,
    onWriteSnapshot: (snapshot, summary, stagedChangeId) => ({
      changeId: recordWriteCheckpoint(entry, snapshot, summary, stagedChangeId).changeId
    }),
    onFileRenamed: (info) => {
      if (!entry.adapter) return;
      for (const rf of info.relatedFiles ?? []) {
        syncBoardOrCardsOnFileChange(opts, entry, rf.relPath, true);
      }
      opts.onFileRenamed?.({
        bookId: entry.bookId,
        bookRoot: entry.adapter.bookRoot,
        oldRelPath: info.oldRelPath,
        newRelPath: info.newRelPath
      });
    }
  };
}

export async function closeEntryAcpClient(entry: BookEntry): Promise<void> {
  entry.acpMcpGrantRevoke?.();
  entry.acpMcpGrantRevoke = null;
  entry.acpMcpGrantToken = null;
  entry.acpPolicyEpoch = (entry.acpPolicyEpoch ?? 0) + 1;
  entry.sessionApprovedToolKeys?.clear();
  clearEntryPendingPermissions(entry);
  if (!entry.acpClient) return;
  const client = entry.acpClient;
  entry.acpClient = null;
  entry.acpSessionId = null;
  entry.acpHarnessId = null;
  entry.acpLaunchFingerprint = null;
  await client.close();
}

export async function resetBookEntriesSessionPermissions(
  entries: Map<string, BookEntry>,
  targetMapKey: string | null
): Promise<void> {
  const tasks: Array<Promise<void>> = [];
  for (const [mapKey, entry] of entries.entries()) {
    if (targetMapKey && mapKey !== targetMapKey) continue;
    resetEntrySessionScope(entry);
    entry.mcpServer?.revokeAllGrants();
    if (entry.busy) {
      entry.turnController?.abort(new Error("工作区或会话已切换，已中止当前回合"));
    }
    if (entry.acpClient) tasks.push(closeEntryAcpClient(entry));
  }
  await Promise.allSettled(tasks);
}

export async function disposeAllBookEntries(entries: Map<string, BookEntry>): Promise<void> {
  const tasks: Array<Promise<void>> = [];
  for (const entry of entries.values()) {
    entry.turnController?.abort(new Error("应用正在退出"));
    resetEntrySessionScope(entry);
    if (entry.acpClient) tasks.push(entry.acpClient.close());
    if (entry.mcpServer) tasks.push(entry.mcpServer.close());
  }
  await Promise.allSettled(tasks);
  entries.clear();
}

export function initEntryTurnGuard(
  entry: BookEntry,
  requestId: string,
  controller: AbortController
): void {
  entry.busy = true;
  entry.requestId = requestId;
  entry.turnController = controller;
  entry.activity = "正在准备创作上下文…";
  entry.partial = "";
  entry.partialThought = "";
  entry.liveToolSteps = [];
  entry.liveFileChanges = [];
  entry.liveKbCitations = [];
  entry.lastError = null;
}

export function clearEntryTurnGuard(entry: BookEntry): void {
  entry.busy = false;
  entry.requestId = null;
  entry.turnController = null;
  entry.activeTurnToken = null;
  entry.activeTurnThreadId = null;
  entry.activeTurnAllowManuscriptWrite = false;
  entry.activeTurnEffectiveSkillIds = [];
  entry.activity = "";
}

export function applyEntryManuscriptPermission(
  entry: BookEntry,
  enabled: boolean,
  scope: AssistantManuscriptPermissionScope = "session",
  permissionStore?: ManuscriptPermissionStore
): void {
  if (!entry.adapter || !entry.bookRoot) {
    throw new SandboxError("NO_BOOK_SELECTED", "当前未绑定作品目录，无法配置正文编辑权限");
  }
  if (enabled) {
    entry.sessionManuscriptWriteAllowed = true;
    permissionStore?.setBookAllowed(entry.bookRoot, scope === "book");
    return;
  }
  entry.sessionManuscriptWriteAllowed = false;
  entry.activeTurnAllowManuscriptWrite = false;
  permissionStore?.setBookAllowed(entry.bookRoot, false);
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
  activeModeId?: string;
  activeModeSignature?: string;
  effectiveSkillsSignature?: string;
  manuscriptWriteEnabled?: boolean;
  signal: AbortSignal;
  emit: (event: AssistantStreamEvent) => void;
  closeEntryAcp: (entry: BookEntry) => Promise<void>;
  ensureMcpServer: (entry: BookEntry) => Promise<{ url: string; token: string; server: McpHttpServer }>;
  createToolContext: (entry: BookEntry, overrides?: EntryToolContextOverrides) => ToolExecutionContext;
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
    activeModeId,
    activeModeSignature,
    effectiveSkillsSignature,
    manuscriptWriteEnabled = false,
    signal,
    emit,
    closeEntryAcp,
    ensureMcpServer,
    createToolContext,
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
    activeModeId: activeModeId ?? "free",
    activeModeSignature: activeModeSignature ?? "",
    effectiveSkillsSignature: effectiveSkillsSignature ?? "",
    manuscriptWriteEnabled: Boolean(manuscriptWriteEnabled),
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
  const canReuseAcp =
    entry.acpHarnessId === instance.id && entry.acpLaunchFingerprint === launchFingerprint;
  const { token: effectiveMcpToken, revokeTurnGrant: turnGrantRevoke } = issueExternalCliMcpGrant({
    entry,
    server: mcpInfo.server,
    isAcpPersistent: instance.protocol === "acp-stdio",
    canReuseAcp,
    signal,
    createToolContext
  });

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
      mcpToken: effectiveMcpToken,
      mode: "chat",
      readOnlySkillsDir: join(entry.store.sessionDir, ".agents", "skills")
    }).envVars;
  }

  const thread = entry.store.getActiveThread();
  const driver = cliRegistry.getDriverForInstance(instance.id);
  entry.activity = `正在通过 ${instance.name} 生成…`;
  const turnInput: CliDriverTurnInput = {
    instance,
    modelId: requestedModel,
    reasoningEffort,
    systemPrompt,
    historyMessages,
    userPrompt,
    cwd: entry.store.sessionDir,
    bookRoot: entry.bookRoot,
    mcpUrl: mcpInfo.url,
    mcpToken: effectiveMcpToken,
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
      entry.acpMcpGrantRevoke?.();
      entry.acpMcpGrantRevoke = null;
      entry.acpMcpGrantToken = null;
      entry.acpClient = null;
      entry.acpSessionId = null;
      entry.acpHarnessId = null;
      entry.acpLaunchFingerprint = null;
      entry.acpPolicyEpoch = (entry.acpPolicyEpoch ?? 0) + 1;
      entry.sessionApprovedToolKeys?.clear();
      clearEntryPendingPermissions(entry, emit);
    },
    ...streamCallbacks,
    onPermissionRequest: (permParams) =>
      evaluateAcpPermission(entry, permParams, emit, {
        settingsStore: opts.settingsStore,
        userDataDir: opts.userDataDir,
        allowedReadRoots: collectAllowedReadRoots(entry, opts.kbStore, opts.kbConnectorStore),
        mcpServerActive: Boolean(entry.mcpServer && (entry.acpMcpGrantToken || entry.activeTurnToken || effectiveMcpToken)),
        executionIsolated: false,
        isCallStillActive: () =>
          Boolean(
            entry.busy &&
              !entry.turnController?.signal.aborted &&
              (!entry.acpSessionId || !permParams.sessionId || entry.acpSessionId === permParams.sessionId)
          )
      }),
    opencodeEnvVars
  };
  try {
    const driverRes = await driver.runChatTurn(turnInput);
    return {
      text: driverRes.text || entry.partial,
      thought: driverRes.thought || entry.partialThought
    };
  } finally {
    turnGrantRevoke?.();
  }
}

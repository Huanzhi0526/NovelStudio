import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import {
  BOARD_CONFIG_FILENAME,
  BOOK_CONFIG_DIR,
  CARDS_CONFIG_FILENAME
} from "../../shared/brand";
import {
  CLI_DEFAULT_MODEL_ID,
  getDefaultModelForProvider,
  type AiChannelTarget,
  type AssistantBookScopePayload,
  type AssistantFileChange,
  type AssistantMessage,
  type AssistantRuntimeState,
  type AssistantSendPayload,
  type AssistantStreamEvent,
  type BookCardChangedEvent,
  type FileWriteSnapshot,
  type HarnessId,
  type KbCitation,
  type ResolvedHarnessId,
  type SkillPackageInfo,
  type SkillsOverviewState
} from "../../shared/types";
import { SandboxError } from "../book/book-sandbox-fs";
import { VaultBookAdapter } from "../book/vault-book-adapter";
import { buildKbConnectorProfilesPrompt } from "../reference/kb-agent-onboarding";
import {
  buildKbDirectoryMapPrompt,
  retrieveKbPriorityContext
} from "../reference/kb-first-retriever";
import { evaluateAcpPermission } from "./assistant-acp-runner";
import { handleAssistantSlashCommand } from "./assistant-commands";
import {
  buildBookSystemPrompt,
  buildUserTurnPrompt,
  formatHistoryMessages
} from "./assistant-context";
import { buildHandoffContext } from "./assistant-handoff";
import {
  GLOBAL_BOOK_KEY,
  type AssistantServiceOptions,
  type BookEntry
} from "./assistant-types";
import { CliRegistry } from "./cli-drivers/cli-registry";
import { McpHttpServer } from "./mcp-server";
import { getToolDisplayMeta, type ToolExecutionContext } from "./mcp-tools";
import { runPiAssistantTurn } from "./pi-assistant-runner";
import { AssistantSessionStore, deriveThreadTitle } from "./session-store";

export type AssistantServiceExtendedOptions = AssistantServiceOptions & {
  onCardsChanged?: (event: BookCardChangedEvent) => void;
};

export type { AssistantServiceOptions };

export class AssistantService {
  private readonly sessionsRoot: string;
  private readonly opts: AssistantServiceExtendedOptions;
  private readonly cliRegistry: CliRegistry;
  private readonly entries = new Map<string, BookEntry>();
  private activeBookKey: string = GLOBAL_BOOK_KEY;

  constructor(options: AssistantServiceExtendedOptions) {
    this.opts = options;
    this.sessionsRoot = join(resolve(options.userDataDir), "assistant-sessions");
    this.cliRegistry =
      options.cliRegistry ?? new CliRegistry({ settingsStore: options.settingsStore });
  }

  importSkillFromPath(
    targetPath: string,
    bookKey?: string
  ): Promise<{ imported: SkillPackageInfo; overview: SkillsOverviewState }> {
    return this.opts.skillsManager.importFromPath(targetPath, bookKey);
  }

  private emit(event: AssistantStreamEvent): void {
    this.opts.onEvent?.(event);
  }

  private resolveEntry(scope?: AssistantBookScopePayload): BookEntry {
    const authorizedScope = this.opts.resolveAuthorizedBookScope
      ? this.opts.resolveAuthorizedBookScope(scope)
      : scope;
    const rawRoot = authorizedScope?.bookRoot?.trim() || null;
    const adapter = rawRoot ? new VaultBookAdapter({ bookRoot: rawRoot }) : null;
    const bookKey = adapter ? adapter.bookRoot : GLOBAL_BOOK_KEY;
    const bookId = authorizedScope?.bookId?.trim() || (adapter ? "." : "__global__");
    const bookTitle =
      authorizedScope?.bookTitle?.trim() || (adapter ? basename(adapter.bookRoot) : "通用创作助手");

    const existing = this.entries.get(bookKey);
    if (existing) {
      existing.adapter = adapter;
      existing.bookId = bookId;
      existing.bookTitle = bookTitle;
      return existing;
    }

    const hash = adapter
      ? createHash("sha256").update(bookKey).digest("hex").slice(0, 16)
      : "_global";
    const sessionDir = join(this.sessionsRoot, hash);
    mkdirSync(sessionDir, { recursive: true });

    const entry: BookEntry = {
      bookKey,
      bookId,
      bookRoot: adapter ? adapter.bookRoot : null,
      bookTitle,
      adapter,
      store: new AssistantSessionStore(sessionDir),
      mcpServer: null,
      acpClient: null,
      acpSessionId: null,
      acpHarnessId: null,
      acpLaunchFingerprint: null,
      busy: false,
      requestId: null,
      turnController: null,
      activity: "",
      partial: "",
      partialThought: "",
      liveToolSteps: [],
      liveFileChanges: [],
      liveKbCitations: [],
      pendingPermissions: new Map(),
      lastError: null,
      pendingScopeSync: false
    };
    this.entries.set(bookKey, entry);
    return entry;
  }

  private resolveAssistantTarget(): {
    target: AiChannelTarget;
    selectedHarness: HarnessId;
    resolvedHarness: ResolvedHarnessId;
    channelLabel: string;
    modelLabel: string;
    cliProtocol?: import("../../shared/types").CliProtocol;
  } {
    const settings = this.opts.settingsStore.load();
    const fallbackProvider = settings.activeProviderId ?? "deepseek";
    const target: AiChannelTarget = settings.assistantTarget ?? {
      kind: "builtin-pi",
      providerId: fallbackProvider,
      modelId:
        settings.providerConfigs[fallbackProvider]?.model?.trim() ||
        getDefaultModelForProvider(fallbackProvider)
    };

    if (target.kind === "external-cli") {
      const cliId = target.cliInstanceId?.trim() || "agy";
      const instance = this.cliRegistry.getInstance(cliId);
      const isPreset =
        cliId === "opencode-system" ||
        cliId === "gemini" ||
        cliId === "claude" ||
        cliId === "codex" ||
        cliId === "agy" ||
        cliId === "codebuddy" ||
        cliId === "qoder";
      const resolvedHarness: ResolvedHarnessId = isPreset ? cliId : "custom-cli";
      const modelId = target.modelId?.trim() || CLI_DEFAULT_MODEL_ID;
      const modelLabel =
        modelId === CLI_DEFAULT_MODEL_ID
          ? instance?.probe.defaultModelId
            ? `默认 (${instance.probe.defaultModelId})`
            : "CLI 默认模型"
          : modelId;

      return {
        target,
        selectedHarness: isPreset ? cliId : settings.activeHarnessId,
        resolvedHarness,
        channelLabel: instance?.name ?? cliId,
        modelLabel,
        cliProtocol: instance?.protocol
      };
    }

    const connIdOrProvider = target.connectionId ?? target.providerId ?? fallbackProvider;
    const conn = this.opts.apiConnectionManager
      ? this.opts.apiConnectionManager.resolveConnection(connIdOrProvider, target.modelId)
      : this.opts.providerManager.resolveConnection(target.providerId ?? fallbackProvider, target.modelId);
    const connName = "name" in conn ? conn.name : conn.preset.name;
    const resolvedConnectionId =
      target.connectionId ?? ("id" in conn ? conn.id : undefined);
    const resolvedProviderId =
      "preset" in conn && conn.preset
        ? conn.preset.id
        : target.providerId;
    return {
      target: {
        kind: "builtin-pi",
        ...(resolvedConnectionId ? { connectionId: resolvedConnectionId } : {}),
        ...(resolvedProviderId ? { providerId: resolvedProviderId } : {}),
        modelId: conn.model,
        ...(target.reasoningEffort ? { reasoningEffort: target.reasoningEffort } : {}),
        ...(target.options ? { options: target.options } : {})
      },
      selectedHarness: "builtin-pi",
      resolvedHarness: "builtin-pi",
      channelLabel: connName,
      modelLabel: conn.model
    };
  }

  private buildTargetIdentity(
    resolved: ReturnType<AssistantService["resolveAssistantTarget"]>
  ): { signature: string; label: string } {
    const t = resolved.target;
    if (t.kind === "external-cli") {
      const cliId = t.cliInstanceId?.trim() || "agy";
      const modelId = t.modelId?.trim() || CLI_DEFAULT_MODEL_ID;
      return {
        signature: `external-cli:${cliId}:${modelId}`,
        label: `${resolved.channelLabel} (${resolved.modelLabel})`
      };
    }
    const connId = t.connectionId?.trim() || t.providerId || "builtin";
    const modelId = t.modelId?.trim() || resolved.modelLabel;
    return {
      signature: `builtin-pi:${connId}:${modelId}`,
      label: `${resolved.channelLabel} (${resolved.modelLabel})`
    };
  }

  private resolveActiveHarness(): { selected: HarnessId; resolved: ResolvedHarnessId } {
    const info = this.resolveAssistantTarget();
    return { selected: info.selectedHarness, resolved: info.resolvedHarness };
  }

  buildRuntimeState(entry: BookEntry): AssistantRuntimeState {
    const info = this.resolveAssistantTarget();
    const targetIdentity = this.buildTargetIdentity(info);
    const settings = this.opts.settingsStore.load();
    const activeProviderId =
      info.target.kind === "builtin-pi"
        ? info.target.providerId ?? settings.activeProviderId
        : settings.activeProviderId;

    const activeMountCount = this.opts.kbStore
      ? this.opts.kbStore.listMounts(entry.bookKey).filter((m) => m.effectiveEnabled).length
      : 0;
    const activeConnectorCount = this.opts.kbConnectorStore
      ? this.opts.kbConnectorStore.listConnectors(entry.bookKey).filter((c) => c.effectiveEnabled).length
      : 0;
    const activeKbCount = activeMountCount + activeConnectorCount;

    return {
      bookKey: entry.bookKey,
      bookId: entry.bookId,
      bookRoot: entry.bookRoot,
      bookTitle: entry.bookTitle,
      activeThreadId: entry.store.getActiveThread().id,
      threads: [...entry.store.getThreads()],
      activeThread: {
        ...entry.store.getActiveThread(),
        messages: [...entry.store.getActiveThread().messages]
      },
      busy: entry.busy,
      requestId: entry.requestId,
      activity: entry.activity,
      partial: entry.partial,
      partialThought: entry.partialThought,
      liveToolSteps: [...entry.liveToolSteps],
      liveFileChanges: [...entry.liveFileChanges],
      permissions: Array.from(entry.pendingPermissions.values()).map((p) => p.prompt),
      activeHarness: info.selectedHarness,
      resolvedHarness: info.resolvedHarness,
      activeProviderId,
      activeModel: info.modelLabel,
      activeTarget: info.target,
      activeChannelLabel: info.channelLabel,
      currentTargetSignature: targetIdentity.signature,
      currentTargetLabel: targetIdentity.label,
      ...(info.cliProtocol ? { activeCliProtocol: info.cliProtocol } : {}),
      activeKbCount,
      lastError: entry.lastError,
      pendingScopeSync: entry.pendingScopeSync
    };
  }

  getState(scope?: AssistantBookScopePayload): AssistantRuntimeState {
    const entry = this.resolveEntry(scope);
    this.activeBookKey = entry.bookKey;
    return this.buildRuntimeState(entry);
  }

  setBookScope(scope: AssistantBookScopePayload): AssistantRuntimeState {
    const active = this.entries.get(this.activeBookKey);
    const target = this.resolveEntry(scope);
    if (active && active.busy && active.bookKey !== target.bookKey) {
      active.pendingScopeSync = true;
      const state = this.buildRuntimeState(active);
      this.emit({ bookKey: active.bookKey, type: "snapshot", state });
      return state;
    }
    this.activeBookKey = target.bookKey;
    if (active) active.pendingScopeSync = false;
    return this.buildRuntimeState(target);
  }

  newThread(scope?: AssistantBookScopePayload, title?: string): AssistantRuntimeState {
    const entry = this.resolveEntry(scope);
    if (entry.busy) throw new Error("当前正在生成回复，请等待或停止后再新建会话");
    void this.closeEntryAcp(entry);
    entry.store.createThread({ title });
    entry.lastError = null;
    const state = this.buildRuntimeState(entry);
    this.emit({ bookKey: entry.bookKey, type: "snapshot", state });
    return state;
  }

  selectThread(scope: AssistantBookScopePayload | undefined, threadId: string): AssistantRuntimeState {
    const entry = this.resolveEntry(scope);
    if (entry.busy) throw new Error("当前正在生成回复，请等待或停止后再切换会话");
    void this.closeEntryAcp(entry);
    entry.store.selectThread(threadId);
    entry.lastError = null;
    const state = this.buildRuntimeState(entry);
    this.emit({ bookKey: entry.bookKey, type: "snapshot", state });
    return state;
  }

  renameThread(
    scope: AssistantBookScopePayload | undefined,
    threadId: string,
    title: string
  ): AssistantRuntimeState {
    const entry = this.resolveEntry(scope);
    entry.store.renameThread(threadId, title);
    const state = this.buildRuntimeState(entry);
    this.emit({ bookKey: entry.bookKey, type: "snapshot", state });
    return state;
  }

  deleteThread(scope: AssistantBookScopePayload | undefined, threadId: string): AssistantRuntimeState {
    const entry = this.resolveEntry(scope);
    if (entry.busy) throw new Error("当前正在生成回复，请等待或停止后再删除会话");
    void this.closeEntryAcp(entry);
    entry.store.deleteThread(threadId);
    const state = this.buildRuntimeState(entry);
    this.emit({ bookKey: entry.bookKey, type: "snapshot", state });
    return state;
  }

  countLaterChanges(scope: AssistantBookScopePayload | undefined, changeId: string): number {
    return this.resolveEntry(scope).store.countLaterActiveChanges(changeId);
  }

  undoCheckpoint(
    scope: AssistantBookScopePayload | undefined,
    changeId: string,
    includeLater: boolean
  ): AssistantRuntimeState {
    const entry = this.resolveEntry(scope);
    if (entry.busy) throw new Error("请先停止当前生成的对话，再执行撤回操作");
    if (!entry.adapter) throw new SandboxError("NO_BOOK_SELECTED", "当前未绑定作品目录，无法撤回文件修改");
    const undone = entry.store.undoCheckpoint(changeId, includeLater, entry.adapter);
    if (undone.relPath === `${BOOK_CONFIG_DIR}/${BOARD_CONFIG_FILENAME}`) {
      try {
        this.opts.onBoardChanged?.({
          bookRoot: entry.adapter.bookRoot,
          board: entry.adapter.readBoard()
        });
        this.opts.onCardsChanged?.({
          bookId: entry.bookId,
          bookRoot: entry.adapter.bookRoot,
          collection: entry.adapter.readCards()
        });
      } catch {
        // ignore transient read failure after undo
      }
    } else if (undone.relPath === `${BOOK_CONFIG_DIR}/${CARDS_CONFIG_FILENAME}`) {
      try {
        this.opts.onCardsChanged?.({
          bookId: entry.bookId,
          bookRoot: entry.adapter.bookRoot,
          collection: entry.adapter.readCards()
        });
      } catch {
        // ignore transient read failure after undo
      }
    }
    const state = this.buildRuntimeState(entry);
    this.emit({ bookKey: entry.bookKey, type: "snapshot", state });
    return state;
  }

  stop(scope?: AssistantBookScopePayload): { stopped: boolean } {
    const entry = this.resolveEntry(scope);
    if (!entry.busy || !entry.turnController) return { stopped: false };
    entry.turnController.abort(new Error("作者已停止本轮输出"));
    if (entry.acpClient && entry.acpSessionId) {
      entry.acpClient.cancel(entry.acpSessionId);
    }
    for (const p of entry.pendingPermissions.values()) {
      p.resolve({ outcome: "cancelled" });
    }
    entry.pendingPermissions.clear();
    return { stopped: true };
  }

  respondPermission(
    scope: AssistantBookScopePayload | undefined,
    id: string,
    optionId: string
  ): { ok: boolean } {
    const entry = this.resolveEntry(scope);
    const item = entry.pendingPermissions.get(id);
    if (!item) return { ok: false };
    const matched = item.options.find((o) => o.optionId === optionId);
    item.resolve(matched ? { outcome: "selected", optionId: matched.optionId } : { outcome: "cancelled" });
    entry.pendingPermissions.delete(id);
    this.emit({
      bookKey: entry.bookKey,
      type: "permission",
      permissions: Array.from(entry.pendingPermissions.values()).map((p) => p.prompt)
    });
    return { ok: true };
  }

  private recordWriteCheckpoint(
    entry: BookEntry,
    snapshot: FileWriteSnapshot,
    summary: string
  ): AssistantFileChange {
    const { fileChange } = entry.store.recordCheckpoint(snapshot, summary);
    if (snapshot.relPath === `${BOOK_CONFIG_DIR}/${BOARD_CONFIG_FILENAME}` && entry.adapter) {
      try {
        this.opts.onBoardChanged?.({
          bookRoot: entry.adapter.bookRoot,
          board: entry.adapter.readBoard()
        });
      } catch {
        // ignore transient read failure
      }
    } else if (snapshot.relPath === `${BOOK_CONFIG_DIR}/${CARDS_CONFIG_FILENAME}` && entry.adapter) {
      try {
        this.opts.onCardsChanged?.({
          bookId: entry.bookId,
          bookRoot: entry.adapter.bookRoot,
          collection: entry.adapter.readCards()
        });
      } catch {
        // ignore transient read failure
      }
    }
    if (entry.busy) {
      entry.liveFileChanges.push(fileChange);
      if (entry.requestId) {
        this.emit({
          bookKey: entry.bookKey,
          type: "file_change",
          requestId: entry.requestId,
          fileChanges: [...entry.liveFileChanges]
        });
      }
    }
    return fileChange;
  }

  private recordKbCitation(entry: BookEntry, citation: KbCitation): void {
    const isToolRead = citation.source === "tool_read";
    const exactIdx = entry.liveKbCitations.findIndex(
      (c) =>
        c.docId === citation.docId &&
        c.paragraphStart === citation.paragraphStart &&
        c.paragraphEnd === citation.paragraphEnd
    );
    if (exactIdx >= 0) {
      const existing = entry.liveKbCitations[exactIdx];
      if (isToolRead || existing.source !== "tool_read") {
        entry.liveKbCitations[exactIdx] = {
          ...existing,
          ...citation,
          source: isToolRead ? "tool_read" : existing.source ?? citation.source
        };
      }
      return;
    }

    if (isToolRead) {
      // Upgrade an auto-retrieved placeholder for the same document (for notes, or same-doc first read)
      const autoIdx = entry.liveKbCitations.findIndex(
        (c) => c.docId === citation.docId && c.source !== "tool_read"
      );
      if (autoIdx >= 0) {
        entry.liveKbCitations[autoIdx] = citation;
        return;
      }
      if (entry.liveKbCitations.length >= 10) {
        const evictIdx = entry.liveKbCitations.findIndex((c) => c.source !== "tool_read");
        if (evictIdx >= 0) {
          entry.liveKbCitations.splice(evictIdx, 1);
        } else {
          return;
        }
      }
      entry.liveKbCitations.push(citation);
      return;
    }

    if (
      !entry.liveKbCitations.some((c) => c.docId === citation.docId) &&
      entry.liveKbCitations.length < 8
    ) {
      entry.liveKbCitations.push(citation);
    }
  }

  private createToolContext(entry: BookEntry): ToolExecutionContext {
    return {
      adapter: entry.adapter,
      referenceProvider: this.opts.referenceProvider,
      kbProvider: this.opts.kbStore ?? null,
      kbConnectorStore: this.opts.kbConnectorStore ?? null,
      kbBookKey: entry.bookKey,
      onKbCitation: (citation) => this.recordKbCitation(entry, citation),
      isWebSearchEnabled: () => this.opts.settingsStore.load().webSearchEnabled,
      onWriteSnapshot: (snapshot, summary) => ({
        changeId: this.recordWriteCheckpoint(entry, snapshot, summary).changeId
      })
    };
  }

  private async ensureMcpServer(entry: BookEntry): Promise<{ url: string; token: string }> {
    if (!entry.mcpServer) {
      entry.mcpServer = new McpHttpServer({
        getContext: () => this.createToolContext(entry),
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
            this.emit({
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

  private async closeEntryAcp(entry: BookEntry): Promise<void> {
    if (entry.acpClient) {
      const client = entry.acpClient;
      entry.acpClient = null;
      entry.acpSessionId = null;
      entry.acpHarnessId = null;
      entry.acpLaunchFingerprint = null;
      await client.close();
    }
  }

  async send(payload: AssistantSendPayload): Promise<AssistantRuntimeState> {
    const entry = this.resolveEntry(payload);
    this.activeBookKey = entry.bookKey;
    if (entry.busy) throw new Error("当前作品助手正在生成回复，请等待完成或点击停止");

    const cleanText = String(payload.text ?? "").trim();
    if (!cleanText || cleanText.length > 16_000) {
      throw new Error("请输入 1 至 16000 字的消息内容");
    }

    // Acquire turn guard BEFORE any await (thread switch / ACP shutdown / slash command)
    const requestId = payload.requestId?.trim() || randomUUID();
    const controller = new AbortController();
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

    let slashCompleted = false;
    try {
      if (payload.threadId && payload.threadId !== entry.store.getActiveThread().id) {
        await this.closeEntryAcp(entry);
        entry.store.selectThread(payload.threadId);
      }

      if (cleanText.startsWith("/")) {
        const slashHandled = await handleAssistantSlashCommand(
          {
            providerManager: this.opts.providerManager,
            skillsManager: this.opts.skillsManager,
            resolveHarness: () => this.resolveActiveHarness(),
            createToolContext: (e) => this.createToolContext(e),
            buildRuntimeState: (e) => ({ ...this.buildRuntimeState(e), busy: false, requestId: null }),
            closeEntryAcp: (e) => this.closeEntryAcp(e),
            newThread: (e) => {
              void this.closeEntryAcp(e);
              e.store.createThread();
              const st = { ...this.buildRuntimeState(e), busy: false, requestId: null };
              this.emit({ bookKey: e.bookKey, type: "snapshot", state: st });
              return st;
            },
            emit: (ev) => this.emit(ev),
            recordCheckpoint: (e, snap, sum) => this.recordWriteCheckpoint(e, snap, sum)
          },
          entry,
          cleanText
        );
        if (slashHandled) {
          slashCompleted = true;
          return slashHandled;
        }
      }
    } catch (err) {
      entry.busy = false;
      entry.requestId = null;
      entry.turnController = null;
      entry.activity = "";
      throw err;
    } finally {
      if (slashCompleted) {
        entry.busy = false;
        entry.requestId = null;
        entry.turnController = null;
        entry.activity = "";
      }
    }

    const thread = entry.store.getActiveThread();
    let userMsg: AssistantMessage | null = null;
    try {
      const priorMessages = [...thread.messages];
      const previousTargetSignature = thread.lastTargetSignature;
      const previousTargetLabel = thread.lastTargetLabel;
      const resolvedTarget = this.resolveAssistantTarget();
      const targetIdentity = this.buildTargetIdentity(resolvedTarget);

      if (previousTargetSignature && previousTargetSignature !== targetIdentity.signature) {
        await this.closeEntryAcp(entry);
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
      this.emit({ bookKey: entry.bookKey, type: "snapshot", state: this.buildRuntimeState(entry) });

      const enabledIds = this.opts.skillsManager.getEnabledSkillIds(entry.bookKey);
      this.opts.skillsManager.syncWorkspaceSkills(entry.store.sessionDir, enabledIds);
      const enabledSkills = this.opts.skillsManager
        .listSkills(entry.bookKey)
        .skills.filter((s) => s.effectiveEnabled);

      const currentSettings = this.opts.settingsStore.load();
      const kbPriorityEnabled =
        payload.kbPriorityEnabled ?? (currentSettings.kbPriorityEnabled !== false);
      let kbDirectoryMap = "";
      let kbContextBlock = "";
      let kbConnectorProfiles = "";
      let activeConnectorCount = 0;
      const stampParts: string[] = [];

      if (kbPriorityEnabled && this.opts.kbStore) {
        const activeMounts = this.opts.kbStore
          .listMounts(entry.bookKey)
          .filter((m) => m.effectiveEnabled);
        if (activeMounts.length > 0) {
          stampParts.push(activeMounts.map((m) => `${m.id}:${m.lastSyncedAt ?? ""}`).join("|"));
          kbDirectoryMap = buildKbDirectoryMapPrompt(this.opts.kbStore, entry.bookKey);
          const retrieval = retrieveKbPriorityContext(this.opts.kbStore, cleanText, {
            bookKey: entry.bookKey
          });
          kbContextBlock = retrieval.contextBlock;
          for (const cit of retrieval.citations) {
            this.recordKbCitation(entry, cit);
          }
        }
      }

      if (kbPriorityEnabled && this.opts.kbConnectorStore) {
        const activeConnectors = this.opts.kbConnectorStore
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
            this.opts.kbConnectorStore,
            entry.bookKey
          );
        }
      }

      const activeKbStamp = stampParts.length > 0 ? stampParts.join("||") : "off";

      const kbPolicyHash = createHash("sha256")
        .update(JSON.stringify({ kbPriorityEnabled, kbDirectoryMap, kbConnectorProfiles }))
        .digest("hex")
        .slice(0, 16);

      const systemPrompt = buildBookSystemPrompt({
        bookTitle: entry.bookTitle,
        adapter: entry.adapter,
        enabledSkills,
        hasActiveKb: Boolean(kbDirectoryMap),
        hasActiveConnectors: activeConnectorCount > 0,
        kbPriorityEnabled
      });
      const userPrompt = buildUserTurnPrompt(
        entry.adapter,
        payload,
        kbContextBlock,
        kbDirectoryMap,
        handoff.triggered ? handoff.handoffXml : undefined,
        kbConnectorProfiles
      );

      const historyMsgs = handoff.triggered
        ? formatHistoryMessages(handoff.retainedMessages, "")
        : formatHistoryMessages(priorMessages, thread.compactedSummary);
      let result: { text: string; thought: string };
      if (resolvedTarget.target.kind === "builtin-pi") {
        const conn = this.opts.apiConnectionManager
          ? this.opts.apiConnectionManager.resolveConnection(
              resolvedTarget.target.connectionId ?? resolvedTarget.target.providerId,
              resolvedTarget.target.modelId
            )
          : this.opts.providerManager.resolveConnection(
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
          toolContext: this.createToolContext(entry),
          signal: controller.signal,
          onDelta: (delta) => {
            entry.partial += delta;
            this.emit({ bookKey: entry.bookKey, type: "delta", requestId, delta, partial: entry.partial });
          },
          onThought: (delta) => {
            entry.partialThought += delta;
            this.emit({
              bookKey: entry.bookKey,
              type: "thought",
              requestId,
              delta,
              partialThought: entry.partialThought
            });
          },
          onToolStep: (step) => {
            const idx = entry.liveToolSteps.findIndex((s) => s.id === step.id);
            if (idx >= 0) entry.liveToolSteps[idx] = step;
            else entry.liveToolSteps.push(step);
            entry.activity = step.label;
            this.emit({
              bookKey: entry.bookKey,
              type: "tool_step",
              requestId,
              activity: entry.activity,
              steps: [...entry.liveToolSteps]
            });
          }
        });
      } else {
        const cliId = resolvedTarget.target.cliInstanceId?.trim() || "agy";
        const instance =
          this.cliRegistry.getInstance(cliId, false) ?? this.cliRegistry.getInstance(cliId, true);
        if (!instance || !instance.available) {
          throw new Error(
            `选定的外部 CLI 通道「${resolvedTarget.channelLabel}」当前不可用或未安装，请在「设置 → AI 引擎」确认安装或切换其他通道。`
          );
        }

        const requestedModel = resolvedTarget.target.modelId?.trim() || CLI_DEFAULT_MODEL_ID;
        const requestedEffort = resolvedTarget.target.reasoningEffort;
        const launchFingerprint = JSON.stringify({
          id: instance.id,
          commandPath: instance.commandPath,
          args: instance.customConfig?.args ?? null,
          envVars: instance.customConfig?.envVars ?? null,
          modelId: requestedModel,
          reasoningEffort: requestedEffort ?? "default",
          cwd: entry.store.sessionDir,
          kbPriorityEnabled,
          activeKbStamp,
          kbPolicyHash
        });

        if (entry.acpClient && entry.acpLaunchFingerprint !== launchFingerprint) {
          await this.closeEntryAcp(entry);
        }

        const mcpInfo = await this.ensureMcpServer(entry);
        let opencodeEnvVars: Record<string, string> | undefined;
        if (instance.id === "opencode-system") {
          const explicitOpencodeModel =
            requestedModel !== CLI_DEFAULT_MODEL_ID ? requestedModel : undefined;
          const conn = this.opts.apiConnectionManager
            ? this.opts.apiConnectionManager.resolveConnection(undefined, explicitOpencodeModel)
            : this.opts.providerManager.resolveConnection(undefined, explicitOpencodeModel);
          const connProtocol = conn.protocol === "anthropic" ? "anthropic" : "openai";
          const connProviderId =
            "preset" in conn && conn.preset ? conn.preset.id : "openai";
          opencodeEnvVars = this.opts.harnessRegistry.writeIsolatedOpencodeConfig({
            providerId: connProviderId,
            protocol: connProtocol,
            baseUrl: conn.baseUrl,
            model: conn.model,
            hasApiKey: conn.hasApiKey,
            apiKey: conn.apiKey,
            mcpUrl: mcpInfo.url,
            mcpToken: mcpInfo.token,
            mode: "chat",
            readOnlySkillsDir: join(entry.store.sessionDir, ".agents", "skills")
          }).envVars;
        }

        const driver = this.cliRegistry.getDriverForInstance(instance.id);
        entry.activity = `正在通过 ${instance.name} 生成…`;
        const canReuseAcp =
          entry.acpHarnessId === instance.id && entry.acpLaunchFingerprint === launchFingerprint;
        const driverRes = await driver.runChatTurn({
          instance,
          modelId: requestedModel,
          reasoningEffort: requestedEffort,
          systemPrompt,
          historyMessages: historyMsgs,
          userPrompt,
          cwd: entry.store.sessionDir,
          bookRoot: entry.bookRoot,
          mcpUrl: mcpInfo.url,
          mcpToken: mcpInfo.token,
          signal: controller.signal,
          existingClient: canReuseAcp ? entry.acpClient : null,
          existingSessionId: canReuseAcp ? entry.acpSessionId : null,
          onAcpClientCreated: (client, sessionId) => {
            entry.acpClient = client;
            entry.acpSessionId = sessionId;
            entry.acpHarnessId = instance.id;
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
          onDelta: (delta) => {
            entry.partial += delta;
            this.emit({ bookKey: entry.bookKey, type: "delta", requestId, delta, partial: entry.partial });
          },
          onThought: (delta) => {
            entry.partialThought += delta;
            this.emit({
              bookKey: entry.bookKey,
              type: "thought",
              requestId,
              delta,
              partialThought: entry.partialThought
            });
          },
          onToolStep: (step) => {
            const idx = entry.liveToolSteps.findIndex((s) => s.id === step.id);
            if (idx >= 0) entry.liveToolSteps[idx] = step;
            else entry.liveToolSteps.push(step);
            entry.activity = step.label;
            this.emit({
              bookKey: entry.bookKey,
              type: "tool_step",
              requestId,
              activity: entry.activity,
              steps: [...entry.liveToolSteps]
            });
          },
          onPermissionRequest: (params) =>
            evaluateAcpPermission(entry, params, (ev) => this.emit(ev)),
          opencodeEnvVars
        });
        result = {
          text: driverRes.text || entry.partial,
          thought: driverRes.thought || entry.partialThought
        };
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
      this.emit({ bookKey: entry.bookKey, type: "error", requestId, error: msg, code, state: this.buildRuntimeState(entry) });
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
      this.emit({ bookKey: entry.bookKey, type: "done", state: this.buildRuntimeState(entry) });
    }

    return this.buildRuntimeState(entry);
  }

  /**
   * Closes idle ACP processes (so updated provider keys / harness selection take effect immediately)
   * and re-emits the current book's runtime snapshot to keep the UI model/harness badge in sync.
   */
  async notifyConfigChanged(): Promise<void> {
    const closeTasks: Array<Promise<void>> = [];
    for (const entry of this.entries.values()) {
      if (!entry.busy && entry.acpClient) {
        closeTasks.push(this.closeEntryAcp(entry));
      }
    }
    await Promise.allSettled(closeTasks);
    const active = this.entries.get(this.activeBookKey);
    if (active) {
      this.emit({ bookKey: active.bookKey, type: "snapshot", state: this.buildRuntimeState(active) });
    }
  }

  async dispose(): Promise<void> {
    const tasks: Array<Promise<void>> = [];
    for (const entry of this.entries.values()) {
      entry.turnController?.abort(new Error("应用正在退出"));
      for (const p of entry.pendingPermissions.values()) p.resolve({ outcome: "cancelled" });
      entry.pendingPermissions.clear();
      if (entry.acpClient) tasks.push(entry.acpClient.close());
      if (entry.mcpServer) tasks.push(entry.mcpServer.close());
    }
    await Promise.allSettled(tasks);
    this.entries.clear();
  }
}

export function resolveRealBookKey(bookRoot: string | null | undefined): string {
  if (!bookRoot || !bookRoot.trim()) return GLOBAL_BOOK_KEY;
  try {
    return realpathSync(resolve(bookRoot));
  } catch {
    return resolve(bookRoot);
  }
}

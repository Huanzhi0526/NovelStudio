import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import type {
  AssistantBookScopePayload,
  AssistantFileChange,
  AssistantRuntimeState,
  AssistantSendPayload,
  AssistantStreamEvent,
  FileWriteSnapshot,
  HarnessId,
  ResolvedHarnessId,
  SkillPackageInfo,
  SkillsOverviewState
} from "../../shared/types";
import { SandboxError } from "../book/book-sandbox-fs";
import { normalizePathKey } from "../utils/path-utils";
import { handleAssistantSlashCommand } from "./assistant-commands";
import {
  buildBookRuntimeState,
  recordEntryKbCitation,
  resolveAssistantTarget,
  resolveCompactConnection,
  resolveOrCreateBookEntry,
  resolveRealBookKey,
  syncBoardOrCardsOnFileChange,
  type AssistantServiceExtendedOptions
} from "./assistant-target-resolver";
import { ensureEntryMcpServer } from "./assistant-cli-turn";
import { executeAssistantTurn } from "./assistant-turn-runner";
import {
  GLOBAL_BOOK_KEY,
  type AssistantServiceOptions,
  type BookEntry
} from "./assistant-types";
import { CliRegistry } from "./cli-drivers/cli-registry";
import type { ToolExecutionContext } from "./mcp-tools";

export {
  resolveRealBookKey,
  type AssistantServiceExtendedOptions,
  type AssistantServiceOptions
};

export class AssistantService {
  private readonly sessionsRoot: string;
  private readonly opts: AssistantServiceExtendedOptions;
  private readonly cliRegistry: CliRegistry;
  private readonly entries = new Map<string, BookEntry>();
  private activeBookKey: string = GLOBAL_BOOK_KEY;
  private configNotifyInFlight: Promise<void> | null = null;
  private configNotifyPending = false;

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
    return resolveOrCreateBookEntry({
      entries: this.entries,
      sessionsRoot: this.sessionsRoot,
      opts: this.opts,
      scope
    });
  }

  private getEntryByKey(bookKey: string): BookEntry | undefined {
    return this.entries.get(bookKey === GLOBAL_BOOK_KEY ? GLOBAL_BOOK_KEY : normalizePathKey(bookKey));
  }

  private resolveActiveHarness(): { selected: HarnessId; resolved: ResolvedHarnessId } {
    const info = resolveAssistantTarget(this.opts, this.cliRegistry);
    return { selected: info.selectedHarness, resolved: info.resolvedHarness };
  }

  buildRuntimeState(entry: BookEntry): AssistantRuntimeState {
    return buildBookRuntimeState(entry, this.opts, this.cliRegistry);
  }

  getState(scope?: AssistantBookScopePayload): AssistantRuntimeState {
    const entry = this.resolveEntry(scope);
    this.activeBookKey = entry.bookKey;
    return this.buildRuntimeState(entry);
  }

  setBookScope(scope: AssistantBookScopePayload): AssistantRuntimeState {
    const active = this.getEntryByKey(this.activeBookKey);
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

  private async runIdleThreadMutation(
    scope: AssistantBookScopePayload | undefined,
    busyErrorMessage: string,
    mutate: (entry: BookEntry) => void
  ): Promise<AssistantRuntimeState> {
    const entry = this.resolveEntry(scope);
    if (entry.busy) throw new Error(busyErrorMessage);
    await this.closeEntryAcp(entry);
    mutate(entry);
    const state = this.buildRuntimeState(entry);
    this.emit({ bookKey: entry.bookKey, type: "snapshot", state });
    return state;
  }

  newThread(scope?: AssistantBookScopePayload, title?: string): Promise<AssistantRuntimeState> {
    return this.runIdleThreadMutation(scope, "当前正在生成回复，请等待或停止后再新建会话", (entry) => {
      entry.store.createThread({ title });
      entry.lastError = null;
    });
  }

  selectThread(
    scope: AssistantBookScopePayload | undefined,
    threadId: string
  ): Promise<AssistantRuntimeState> {
    return this.runIdleThreadMutation(scope, "当前正在生成回复，请等待或停止后再切换会话", (entry) => {
      entry.store.selectThread(threadId);
      entry.lastError = null;
    });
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

  deleteThread(
    scope: AssistantBookScopePayload | undefined,
    threadId: string
  ): Promise<AssistantRuntimeState> {
    return this.runIdleThreadMutation(scope, "当前正在生成回复，请等待或停止后再删除会话", (entry) => {
      entry.store.deleteThread(threadId);
    });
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
    syncBoardOrCardsOnFileChange(this.opts, entry, undone.relPath, true);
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
    syncBoardOrCardsOnFileChange(this.opts, entry, snapshot.relPath, false);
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

  private createToolContext(entry: BookEntry): ToolExecutionContext {
    return {
      adapter: entry.adapter,
      referenceProvider: this.opts.referenceProvider,
      kbProvider: this.opts.kbStore ?? null,
      kbConnectorStore: this.opts.kbConnectorStore ?? null,
      kbBookKey: entry.bookKey,
      onKbCitation: (citation) => recordEntryKbCitation(entry, citation),
      isWebSearchEnabled: () => this.opts.settingsStore.load().webSearchEnabled,
      onWriteSnapshot: (snapshot, summary) => ({
        changeId: this.recordWriteCheckpoint(entry, snapshot, summary).changeId
      })
    };
  }

  private ensureMcpServer(entry: BookEntry): Promise<{ url: string; token: string }> {
    return ensureEntryMcpServer({
      entry,
      createToolContext: (e) => this.createToolContext(e),
      emit: (ev) => this.emit(ev)
    });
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
            apiConnectionManager: this.opts.apiConnectionManager,
            resolveCompactConnection: () => resolveCompactConnection(this.opts, this.cliRegistry),
            skillsManager: this.opts.skillsManager,
            signal: controller.signal,
            resolveHarness: () => this.resolveActiveHarness(),
            createToolContext: (e) => this.createToolContext(e),
            buildRuntimeState: (e) => ({ ...this.buildRuntimeState(e), busy: false, requestId: null }),
            closeEntryAcp: (e) => this.closeEntryAcp(e),
            newThread: async (e) => {
              await this.closeEntryAcp(e);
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

    return executeAssistantTurn({
      opts: this.opts,
      cliRegistry: this.cliRegistry,
      entry,
      payload,
      cleanText,
      requestId,
      controller,
      emit: (ev) => this.emit(ev),
      buildRuntimeState: (e) => this.buildRuntimeState(e),
      closeEntryAcp: (e) => this.closeEntryAcp(e),
      ensureMcpServer: (e) => this.ensureMcpServer(e),
      createToolContext: (e) => this.createToolContext(e)
    });
  }

  /**
   * Closes idle ACP processes (so updated provider keys / harness selection take effect immediately)
   * and re-emits the current book's runtime snapshot to keep the UI model/harness badge in sync.
   */
  async notifyConfigChanged(): Promise<void> {
    if (this.configNotifyInFlight) {
      this.configNotifyPending = true;
      return this.configNotifyInFlight;
    }
    const run = async (): Promise<void> => {
      do {
        this.configNotifyPending = false;
        const closeTasks: Array<Promise<void>> = [];
        for (const entry of this.entries.values()) {
          if (!entry.busy && entry.acpClient) {
            closeTasks.push(this.closeEntryAcp(entry));
          }
        }
        await Promise.allSettled(closeTasks);
        const active = this.getEntryByKey(this.activeBookKey);
        if (active) {
          this.emit({ bookKey: active.bookKey, type: "snapshot", state: this.buildRuntimeState(active) });
        }
      } while (this.configNotifyPending);
    };
    this.configNotifyInFlight = run().finally(() => {
      this.configNotifyInFlight = null;
    });
    return this.configNotifyInFlight;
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

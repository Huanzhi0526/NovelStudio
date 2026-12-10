import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import {
  normalizeAcpToolPermissionMode,
  type AssistantBookScopePayload,
  AssistantFileChange,
  AssistantManuscriptPermissionScope,
  AssistantModeSavePayload,
  AssistantModeSpec,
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
import { resolvePendingPermissionResponse } from "./acp-permission-policy";
import { handleAssistantSlashCommand } from "./assistant-commands";
import { AssistantModeStore } from "./assistant-mode-store";
import {
  buildBookRuntimeState,
  resolveAssistantTarget,
  resolveCompactConnection,
  resolveOrCreateBookEntry,
  resolveRealBookKey,
  syncBoardOrCardsOnFileChange,
  type AssistantServiceExtendedOptions
} from "./assistant-target-resolver";
import {
  applyEntryManuscriptPermission,
  buildEntryToolExecutionContext,
  clearEntryPendingPermissions,
  clearEntryTurnGuard,
  closeEntryAcpClient,
  disposeAllBookEntries,
  ensureEntryMcpServer,
  initEntryTurnGuard,
  resetBookEntriesSessionPermissions,
  resetEntrySessionScope,
  type EntryToolContextOverrides
} from "./assistant-cli-turn";
import { executeAssistantTurn } from "./assistant-turn-runner";
import {
  GLOBAL_BOOK_KEY,
  type AssistantServiceOptions,
  type BookEntry
} from "./assistant-types";
import { CliRegistry } from "./cli-drivers/cli-registry";
import { resolveIntegrityKey } from "./integrity-seal";
import { ManuscriptPermissionStore } from "./manuscript-permission-store";
import type { McpHttpServer } from "./mcp-server";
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
  private readonly modeStore: AssistantModeStore;
  private readonly permissionStore: ManuscriptPermissionStore;
  private readonly integrityKey: Buffer;
  private readonly entries = new Map<string, BookEntry>();
  private activeBookKey: string = GLOBAL_BOOK_KEY;
  private configNotifyInFlight: Promise<void> | null = null;
  private configNotifyPending = false;
  private lastPermissionMode: string;

  constructor(options: AssistantServiceExtendedOptions) {
    this.opts = options;
    this.lastPermissionMode = normalizeAcpToolPermissionMode(
      options.settingsStore.load().acpToolPermissionMode
    );
    this.sessionsRoot = join(resolve(options.userDataDir), "assistant-sessions");
    const secretVault = options.providerManager?.getSecretVault?.() ?? null;
    this.integrityKey = resolveIntegrityKey(secretVault);
    this.cliRegistry =
      options.cliRegistry ?? new CliRegistry({ settingsStore: options.settingsStore });
    this.modeStore =
      options.modeStore ??
      new AssistantModeStore(join(resolve(options.userDataDir), "assistant-modes.json"));
    this.permissionStore =
      options.manuscriptPermissionStore ??
      new ManuscriptPermissionStore(
        join(resolve(options.userDataDir), "manuscript-permissions.json"),
        this.integrityKey,
        secretVault
      );
  }

  importSkillFromPath(targetPath: string, bookKey?: string): Promise<{ imported: SkillPackageInfo; overview: SkillsOverviewState }> {
    return this.opts.skillsManager.importFromPath(targetPath, bookKey);
  }
  private emit(event: AssistantStreamEvent): void { this.opts.onEvent?.(event); }
  private resolveEntry(scope?: AssistantBookScopePayload): BookEntry {
    return resolveOrCreateBookEntry({
      entries: this.entries,
      sessionsRoot: this.sessionsRoot,
      opts: this.opts,
      scope,
      integrityKey: this.integrityKey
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
    return buildBookRuntimeState(entry, this.opts, this.cliRegistry, this.modeStore, this.permissionStore);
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
    if (entry.busy || entry.mutating) throw new Error(busyErrorMessage);
    entry.mutating = true;
    try {
      await closeEntryAcpClient(entry);
      mutate(entry);
      const state = this.buildRuntimeState(entry);
      this.emit({ bookKey: entry.bookKey, type: "snapshot", state });
      return state;
    } finally {
      entry.mutating = false;
    }
  }

  newThread(scope?: AssistantBookScopePayload, title?: string): Promise<AssistantRuntimeState> {
    return this.runIdleThreadMutation(scope, "当前正在生成回复，请等待或停止后再新建会话", (entry) => {
      entry.store.createThread({ title });
      resetEntrySessionScope(entry);
      entry.lastError = null;
    });
  }
  listModes(): AssistantModeSpec[] { return this.modeStore.listModes(); }
  saveMode(payload: AssistantModeSavePayload): AssistantModeSpec {
    const saved = this.modeStore.saveMode(payload);
    void this.notifyConfigChanged();
    return saved;
  }
  deleteMode(modeId: string): boolean {
    const deleted = this.modeStore.deleteCustomMode(modeId);
    if (deleted) void this.notifyConfigChanged();
    return deleted;
  }
  resetBuiltinMode(modeId?: string): AssistantModeSpec[] {
    const modes = this.modeStore.resetBuiltinMode(modeId);
    void this.notifyConfigChanged();
    return modes;
  }
  setMode(scope: AssistantBookScopePayload | undefined, modeId: string): Promise<AssistantRuntimeState> {
    const mode = this.modeStore.getMode(modeId);
    if (!mode) throw new Error(`找不到指定的创作模式: ${modeId}`);
    return this.runIdleThreadMutation(scope, "当前正在生成回复，请等待或停止后再切换创作模式", (entry) => {
      const thread = entry.store.getActiveThread();
      thread.modeId = mode.id;
      entry.store.saveThread(thread);
    });
  }
  setManuscriptEditPermission(
    scope: AssistantBookScopePayload | undefined,
    payload: { enabled: boolean; scope?: AssistantManuscriptPermissionScope }
  ): Promise<AssistantRuntimeState> {
    return this.runIdleThreadMutation(scope, "当前正在生成回复，请等待或停止后再调整正文编辑权限", (entry) => {
      applyEntryManuscriptPermission(entry, Boolean(payload?.enabled), payload?.scope ?? "session", this.permissionStore);
    });
  }
  resetSessionPermissions(bookRoot?: string): Promise<void> {
    return resetBookEntriesSessionPermissions(
      this.entries,
      bookRoot ? normalizePathKey(resolveRealBookKey(bookRoot)) : null
    );
  }
  async clearBookManuscriptPermission(bookRoot: string): Promise<void> {
    await this.resetSessionPermissions(bookRoot);
    this.permissionStore.setBookAllowed(bookRoot, false);
  }
  selectThread(scope: AssistantBookScopePayload | undefined, threadId: string): Promise<AssistantRuntimeState> {
    return this.runIdleThreadMutation(scope, "当前正在生成回复，请等待或停止后再切换会话", (entry) => {
      const prevId = entry.store.getActiveThread().id;
      entry.store.selectThread(threadId);
      if (entry.store.getActiveThread().id !== prevId) resetEntrySessionScope(entry);
      entry.lastError = null;
    });
  }
  renameThread(scope: AssistantBookScopePayload | undefined, threadId: string, title: string): AssistantRuntimeState {
    const entry = this.resolveEntry(scope);
    entry.store.renameThread(threadId, title);
    const state = this.buildRuntimeState(entry);
    this.emit({ bookKey: entry.bookKey, type: "snapshot", state });
    return state;
  }
  deleteThread(scope: AssistantBookScopePayload | undefined, threadId: string): Promise<AssistantRuntimeState> {
    return this.runIdleThreadMutation(scope, "当前正在生成回复，请等待或停止后再删除会话", (entry) => {
      const prevId = entry.store.getActiveThread().id;
      entry.store.deleteThread(threadId);
      if (entry.store.getActiveThread().id !== prevId) resetEntrySessionScope(entry);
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
    for (const rel of undone.touchedRelatedPaths) syncBoardOrCardsOnFileChange(this.opts, entry, rel, true);
    for (const pair of undone.renamedPairs) {
      this.opts.onFileRenamed?.({ bookId: entry.bookId, bookRoot: entry.adapter.bookRoot, oldRelPath: pair.from, newRelPath: pair.to });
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
    clearEntryPendingPermissions(entry, (ev) => this.emit(ev));
    return { stopped: true };
  }

  respondPermission(
    scope: AssistantBookScopePayload | undefined,
    id: string,
    optionId: string,
    rememberForSession = false
  ): { ok: boolean } {
    const liveMode = normalizeAcpToolPermissionMode(this.opts.settingsStore.load().acpToolPermissionMode);
    if (liveMode !== this.lastPermissionMode) this.syncPermissionPolicyEpochsNow();
    return resolvePendingPermissionResponse(this.resolveEntry(scope), id, optionId, Boolean(rememberForSession), (ev) => this.emit(ev), liveMode);
  }

  private recordWriteCheckpoint(
    entry: BookEntry,
    snapshot: FileWriteSnapshot,
    summary: string,
    stagedChangeId?: string
  ): AssistantFileChange {
    const { fileChange } = entry.store.recordCheckpoint(snapshot, summary, stagedChangeId);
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

  private createToolContext(entry: BookEntry, overrides?: EntryToolContextOverrides): ToolExecutionContext {
    return buildEntryToolExecutionContext({
      entry,
      opts: this.opts,
      modeStore: this.modeStore,
      recordWriteCheckpoint: (targetEntry, snapshot, summary, stagedChangeId) =>
        this.recordWriteCheckpoint(targetEntry, snapshot, summary, stagedChangeId),
      overrides
    });
  }

  private ensureMcpServer(entry: BookEntry): Promise<{ url: string; token: string; server: McpHttpServer }> {
    return ensureEntryMcpServer({
      entry,
      createToolContext: (e, overrides) => this.createToolContext(e, overrides),
      emit: (ev) => this.emit(ev)
    });
  }

  async send(payload: AssistantSendPayload): Promise<AssistantRuntimeState> {
    const entry = this.resolveEntry(payload);
    this.activeBookKey = entry.bookKey;
    if (entry.busy || entry.mutating) {
      throw new Error("当前作品助手正在生成回复或切换状态，请稍候或点击停止");
    }

    const cleanText = String(payload.text ?? "").trim();
    if (!cleanText || cleanText.length > 16_000) {
      throw new Error("请输入 1 至 16000 字的消息内容");
    }

    // Acquire turn guard BEFORE any await (thread switch / ACP shutdown / slash command)
    const requestId = payload.requestId?.trim() || randomUUID();
    const controller = new AbortController();
    initEntryTurnGuard(entry, requestId, controller);

    let slashCompleted = false;
    try {
      if (payload.threadId && payload.threadId !== entry.store.getActiveThread().id) {
        await closeEntryAcpClient(entry);
        entry.store.selectThread(payload.threadId);
        resetEntrySessionScope(entry);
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
            closeEntryAcp: (e) => closeEntryAcpClient(e),
            newThread: async (e) => {
              await closeEntryAcpClient(e);
              e.store.createThread();
              resetEntrySessionScope(e);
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
      clearEntryTurnGuard(entry);
      throw err;
    } finally {
      if (slashCompleted) {
        clearEntryTurnGuard(entry);
      }
    }

    return executeAssistantTurn({
      opts: this.opts,
      cliRegistry: this.cliRegistry,
      modeStore: this.modeStore,
      permissionStore: this.permissionStore,
      entry,
      payload,
      cleanText,
      requestId,
      controller,
      emit: (ev) => this.emit(ev),
      buildRuntimeState: (e) => this.buildRuntimeState(e),
      closeEntryAcp: (e) => closeEntryAcpClient(e),
      ensureMcpServer: (e) => this.ensureMcpServer(e),
      createToolContext: (e, overrides) => this.createToolContext(e, overrides)
    });
  }

  private syncPermissionPolicyEpochsNow(): void {
    const permMode = normalizeAcpToolPermissionMode(this.opts.settingsStore.load().acpToolPermissionMode);
    const changed = permMode !== this.lastPermissionMode;
    this.lastPermissionMode = permMode;
    if (permMode === "strict" || changed) {
      for (const entry of this.entries.values()) {
        entry.acpPolicyEpoch = (entry.acpPolicyEpoch ?? 0) + 1;
        entry.sessionApprovedToolKeys?.clear();
        clearEntryPendingPermissions(entry, (ev) => this.emit(ev));
      }
    }
  }

  async notifyConfigChanged(): Promise<void> {
    this.syncPermissionPolicyEpochsNow();
    if (this.configNotifyInFlight) {
      this.configNotifyPending = true;
      return this.configNotifyInFlight;
    }
    const run = async (): Promise<void> => {
      do {
        this.configNotifyPending = false;
        this.syncPermissionPolicyEpochsNow();
        const closeTasks = Array.from(this.entries.values())
          .filter((entry) => !entry.busy && entry.acpClient)
          .map((entry) => closeEntryAcpClient(entry));
        await Promise.allSettled(closeTasks);
        const active = this.getEntryByKey(this.activeBookKey);
        if (active) this.emit({ bookKey: active.bookKey, type: "snapshot", state: this.buildRuntimeState(active) });
      } while (this.configNotifyPending);
    };
    this.configNotifyInFlight = run().finally(() => { this.configNotifyInFlight = null; });
    return this.configNotifyInFlight;
  }

  dispose(): Promise<void> {
    return disposeAllBookEntries(this.entries);
  }
}

import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { BOARD_CONFIG_FILENAME, BOOK_CONFIG_DIR } from "../../shared/brand";
import type {
  AssistantBookScopePayload,
  AssistantFileChange,
  AssistantMessage,
  AssistantRuntimeState,
  AssistantSendPayload,
  AssistantStreamEvent,
  FileWriteSnapshot,
  HarnessId,
  ResolvedHarnessId
} from "../../shared/types";
import { SandboxError } from "../book/book-sandbox-fs";
import { VaultBookAdapter } from "../book/vault-book-adapter";
import { runAcpAssistantTurn, runOneShotAcpExpansionTurn } from "./assistant-acp-runner";
import { handleAssistantSlashCommand } from "./assistant-commands";
import {
  buildBookSystemPrompt,
  buildUserTurnPrompt,
  formatHistoryMessages
} from "./assistant-context";
import {
  GLOBAL_BOOK_KEY,
  type AssistantServiceOptions,
  type BookEntry
} from "./assistant-types";
import { McpHttpServer } from "./mcp-server";
import { getToolDisplayMeta, type ToolExecutionContext } from "./mcp-tools";
import { runPiAssistantTurn } from "./pi-assistant-runner";
import { AssistantSessionStore, deriveThreadTitle } from "./session-store";

export type { AssistantServiceOptions };

export class AssistantService {
  private readonly sessionsRoot: string;
  private readonly opts: AssistantServiceOptions;
  private readonly entries = new Map<string, BookEntry>();
  private activeBookKey: string = GLOBAL_BOOK_KEY;

  constructor(options: AssistantServiceOptions) {
    this.opts = options;
    this.sessionsRoot = join(resolve(options.userDataDir), "assistant-sessions");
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
      busy: false,
      requestId: null,
      turnController: null,
      activity: "",
      partial: "",
      partialThought: "",
      liveToolSteps: [],
      liveFileChanges: [],
      pendingPermissions: new Map(),
      lastError: null,
      pendingScopeSync: false
    };
    this.entries.set(bookKey, entry);
    return entry;
  }

  private resolveActiveHarness(): { selected: HarnessId; resolved: ResolvedHarnessId } {
    const settings = this.opts.settingsStore.load();
    const conn = this.opts.providerManager.resolveConnection();
    const selected = settings.activeHarnessId;
    const resolved = this.opts.harnessRegistry.resolveHarness(
      selected,
      conn.hasApiKey || Boolean(conn.preset.apiKeyOptional)
    );
    return { selected, resolved };
  }

  buildRuntimeState(entry: BookEntry): AssistantRuntimeState {
    const conn = this.opts.providerManager.resolveConnection();
    const harness = this.resolveActiveHarness();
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
      activeHarness: harness.selected,
      resolvedHarness: harness.resolved,
      activeProviderId: conn.preset.id,
      activeModel: conn.model,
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

  private createToolContext(entry: BookEntry): ToolExecutionContext {
    return {
      adapter: entry.adapter,
      referenceProvider: this.opts.referenceProvider,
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
      await client.close();
    }
  }

  async send(payload: AssistantSendPayload): Promise<AssistantRuntimeState> {
    const entry = this.resolveEntry(payload);
    this.activeBookKey = entry.bookKey;
    if (entry.busy) throw new Error("当前作品助手正在生成回复，请等待完成或点击停止");

    if (payload.threadId && payload.threadId !== entry.store.getActiveThread().id) {
      await this.closeEntryAcp(entry);
      entry.store.selectThread(payload.threadId);
    }

    const cleanText = String(payload.text ?? "").trim();
    if (!cleanText || cleanText.length > 16_000) {
      throw new Error("请输入 1 至 16000 字的消息内容");
    }

    if (cleanText.startsWith("/")) {
      const slashHandled = await handleAssistantSlashCommand(
        {
          providerManager: this.opts.providerManager,
          skillsManager: this.opts.skillsManager,
          resolveHarness: () => this.resolveActiveHarness(),
          createToolContext: (e) => this.createToolContext(e),
          buildRuntimeState: (e) => this.buildRuntimeState(e),
          closeEntryAcp: (e) => this.closeEntryAcp(e),
          newThread: (e) => {
            void this.closeEntryAcp(e);
            e.store.createThread();
            const st = this.buildRuntimeState(e);
            this.emit({ bookKey: e.bookKey, type: "snapshot", state: st });
            return st;
          },
          emit: (ev) => this.emit(ev),
          recordCheckpoint: (e, snap, sum) => this.recordWriteCheckpoint(e, snap, sum)
        },
        entry,
        cleanText
      );
      if (slashHandled) return slashHandled;
    }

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
    entry.lastError = null;

    const thread = entry.store.getActiveThread();
    const userMsg: AssistantMessage = {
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

    try {
      const enabledIds = this.opts.skillsManager.getEnabledSkillIds(entry.bookKey);
      this.opts.skillsManager.syncWorkspaceSkills(entry.store.sessionDir, enabledIds);
      const enabledSkills = this.opts.skillsManager
        .listSkills(entry.bookKey)
        .skills.filter((s) => s.effectiveEnabled);

      const systemPrompt = buildBookSystemPrompt({
        bookTitle: entry.bookTitle,
        adapter: entry.adapter,
        enabledSkills
      });
      const userPrompt = buildUserTurnPrompt(entry.adapter, payload);
      const { resolved } = this.resolveActiveHarness();

      let result: { text: string; thought: string };
      if (resolved === "builtin-pi") {
        const conn = this.opts.providerManager.resolveConnection();
        const historyMsgs = formatHistoryMessages(thread.messages.slice(0, -1), thread.compactedSummary);
        entry.activity = `正在调用内置 Pi 引擎 (${conn.preset.name} / ${conn.model})…`;
        result = await runPiAssistantTurn({
          connection: conn,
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
        result = await runAcpAssistantTurn(
          {
            ensureMcpServer: (e) => this.ensureMcpServer(e),
            closeEntryAcp: (e) => this.closeEntryAcp(e),
            emit: (ev) => this.emit(ev),
            harnessRegistry: this.opts.harnessRegistry,
            providerManager: this.opts.providerManager
          },
          entry,
          resolved,
          systemPrompt,
          userPrompt,
          controller.signal
        );
      }

      thread.messages.push({
        id: randomUUID(),
        kind: "chat",
        role: "assistant",
        text: result.text.trim() || "（模型本轮未输出文本内容）",
        createdAt: new Date().toISOString(),
        ...(result.thought.trim() ? { thought: result.thought.trim() } : {}),
        ...(entry.liveToolSteps.length > 0 ? { toolSteps: [...entry.liveToolSteps] } : {}),
        ...(entry.liveFileChanges.length > 0 ? { fileChanges: [...entry.liveFileChanges] } : {})
      });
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
          ...(entry.liveFileChanges.length > 0 ? { fileChanges: [...entry.liveFileChanges] } : {})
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
      entry.pendingScopeSync = false;
      for (const p of entry.pendingPermissions.values()) p.resolve({ outcome: "cancelled" });
      entry.pendingPermissions.clear();
      this.emit({ bookKey: entry.bookKey, type: "done", state: this.buildRuntimeState(entry) });
    }

    return this.buildRuntimeState(entry);
  }

  runOneShotAcpExpansion(params: {
    systemPrompt: string;
    userPayloadJson: string;
    signal: AbortSignal;
    onChunk: (delta: string) => void;
  }): Promise<{ text: string; model?: string; provider?: string } | null> {
    return runOneShotAcpExpansionTurn(
      this.opts.harnessRegistry,
      this.opts.providerManager,
      this.sessionsRoot,
      params
    );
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

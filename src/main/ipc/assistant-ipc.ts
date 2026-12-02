import { type BrowserWindow, ipcMain } from "electron";
import type {
  AssistantBookScopePayload,
  AssistantRuntimeState,
  AssistantSendPayload,
  IpcResult,
  SkillPackageInfo,
  SkillsOverviewState
} from "../../shared/types";
import type { AssistantService } from "../agent/assistant-service";
import { resolveScopedBook } from "./editor-ipc";
import { assertTrustedIpcSender } from "./ipc-guard";

export interface AssistantIpcDeps {
  getMainWindow?: () => BrowserWindow | null;
  getWorkspaceRootForSender?: (senderId: number) => string | null;
}

function wrapIpc<T>(fn: () => T | Promise<T>): Promise<IpcResult<T>> {
  return Promise.resolve()
    .then(fn)
    .then((data): IpcResult<T> => ({ ok: true, data }))
    .catch((err): IpcResult<T> => {
      if (err instanceof Error) {
        const code = "code" in err && typeof err.code === "string" ? err.code : undefined;
        return { ok: false, error: err.message, ...(code ? { code } : {}) };
      }
      return { ok: false, error: String(err) };
    });
}

export function registerAssistantIpcHandlers(
  assistantService: AssistantService,
  deps?: AssistantIpcDeps
): void {
  ipcMain.handle(
    "assistant:getState",
    (event, scope?: AssistantBookScopePayload): Promise<IpcResult<AssistantRuntimeState>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        return assistantService.getState(scope);
      })
  );

  ipcMain.handle(
    "assistant:setBookScope",
    (event, scope: AssistantBookScopePayload): Promise<IpcResult<AssistantRuntimeState>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        return assistantService.setBookScope(scope);
      })
  );

  ipcMain.handle(
    "assistant:send",
    (event, payload: AssistantSendPayload): Promise<IpcResult<AssistantRuntimeState>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        const rawDoc = payload?.activeDocument;
        const safeActiveDocument =
          rawDoc && typeof rawDoc === "object" && typeof rawDoc.relPath === "string" && rawDoc.relPath.trim()
            ? {
                relPath: rawDoc.relPath.replace(/[\r\n\0]/g, " ").trim().slice(0, 260),
                content: typeof rawDoc.content === "string" ? rawDoc.content.slice(0, 8000) : "",
                ...(typeof rawDoc.cursorLine === "number" && Number.isFinite(rawDoc.cursorLine)
                  ? { cursorLine: Math.max(1, Math.min(1_000_000, Math.floor(rawDoc.cursorLine))) }
                  : {}),
                ...(typeof rawDoc.startLine === "number" && Number.isFinite(rawDoc.startLine)
                  ? { startLine: Math.max(1, Math.min(1_000_000, Math.floor(rawDoc.startLine))) }
                  : {}),
                dirty: Boolean(rawDoc.dirty)
              }
            : undefined;
        return assistantService.send({
          ...payload,
          activeDocument: safeActiveDocument
        });
      })
  );

  ipcMain.handle(
    "assistant:stop",
    (event, scope?: AssistantBookScopePayload): Promise<IpcResult<{ stopped: boolean }>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        return assistantService.stop(scope);
      })
  );

  ipcMain.handle(
    "assistant:newThread",
    (
      event,
      payload?: AssistantBookScopePayload & { title?: string }
    ): Promise<IpcResult<AssistantRuntimeState>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        return assistantService.newThread(payload, payload?.title);
      })
  );

  ipcMain.handle(
    "assistant:selectThread",
    (
      event,
      payload: AssistantBookScopePayload & { threadId: string }
    ): Promise<IpcResult<AssistantRuntimeState>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        return assistantService.selectThread(payload, payload.threadId);
      })
  );

  ipcMain.handle(
    "assistant:renameThread",
    (
      event,
      payload: AssistantBookScopePayload & { threadId: string; title: string }
    ): Promise<IpcResult<AssistantRuntimeState>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        return assistantService.renameThread(payload, payload.threadId, payload.title);
      })
  );

  ipcMain.handle(
    "assistant:deleteThread",
    (
      event,
      payload: AssistantBookScopePayload & { threadId: string }
    ): Promise<IpcResult<AssistantRuntimeState>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        return assistantService.deleteThread(payload, payload.threadId);
      })
  );

  ipcMain.handle(
    "assistant:countLaterChanges",
    (
      event,
      payload: AssistantBookScopePayload & { changeId: string }
    ): Promise<IpcResult<{ count: number }>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        return { count: assistantService.countLaterChanges(payload, payload.changeId) };
      })
  );

  ipcMain.handle(
    "assistant:undoCheckpoint",
    (
      event,
      payload: AssistantBookScopePayload & { changeId: string; includeLater: boolean }
    ): Promise<IpcResult<AssistantRuntimeState>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        return assistantService.undoCheckpoint(
          payload,
          payload.changeId,
          Boolean(payload.includeLater)
        );
      })
  );

  ipcMain.handle(
    "assistant:respondPermission",
    (
      event,
      payload: AssistantBookScopePayload & { id: string; optionId: string }
    ): Promise<IpcResult<{ ok: boolean }>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event);
        return assistantService.respondPermission(payload, payload.id, payload.optionId);
      })
  );

  ipcMain.handle(
    "skills:importPath",
    (
      event,
      payload: { path: string; bookKey?: string }
    ): Promise<IpcResult<{ imported: SkillPackageInfo; overview: SkillsOverviewState }>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event, {
          requireMainWindow: true,
          mainWindow: deps?.getMainWindow?.() ?? null
        });
        let authorizedBookKey: string | undefined;
        const rawBookKey = typeof payload?.bookKey === "string" ? payload.bookKey.trim() : "";
        if (rawBookKey && deps?.getWorkspaceRootForSender) {
          const scoped = resolveScopedBook(
            () => deps.getWorkspaceRootForSender!(event.sender.id),
            { bookRoot: rawBookKey }
          );
          authorizedBookKey = scoped.bookRoot;
        }
        return assistantService.importSkillFromPath(payload?.path ?? "", authorizedBookKey);
      })
  );
}

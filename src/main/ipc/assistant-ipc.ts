import { ipcMain } from "electron";
import type {
  AssistantBookScopePayload,
  AssistantRuntimeState,
  AssistantSendPayload,
  IpcResult
} from "../../shared/types";
import type { AssistantService } from "../agent/assistant-service";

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

export function registerAssistantIpcHandlers(assistantService: AssistantService): void {
  ipcMain.handle(
    "assistant:getState",
    (_event, scope?: AssistantBookScopePayload): Promise<IpcResult<AssistantRuntimeState>> =>
      wrapIpc(() => assistantService.getState(scope))
  );

  ipcMain.handle(
    "assistant:setBookScope",
    (_event, scope: AssistantBookScopePayload): Promise<IpcResult<AssistantRuntimeState>> =>
      wrapIpc(() => assistantService.setBookScope(scope))
  );

  ipcMain.handle(
    "assistant:send",
    (_event, payload: AssistantSendPayload): Promise<IpcResult<AssistantRuntimeState>> =>
      wrapIpc(() => assistantService.send(payload))
  );

  ipcMain.handle(
    "assistant:stop",
    (_event, scope?: AssistantBookScopePayload): Promise<IpcResult<{ stopped: boolean }>> =>
      wrapIpc(() => assistantService.stop(scope))
  );

  ipcMain.handle(
    "assistant:newThread",
    (
      _event,
      payload?: AssistantBookScopePayload & { title?: string }
    ): Promise<IpcResult<AssistantRuntimeState>> =>
      wrapIpc(() => assistantService.newThread(payload, payload?.title))
  );

  ipcMain.handle(
    "assistant:selectThread",
    (
      _event,
      payload: AssistantBookScopePayload & { threadId: string }
    ): Promise<IpcResult<AssistantRuntimeState>> =>
      wrapIpc(() => assistantService.selectThread(payload, payload.threadId))
  );

  ipcMain.handle(
    "assistant:renameThread",
    (
      _event,
      payload: AssistantBookScopePayload & { threadId: string; title: string }
    ): Promise<IpcResult<AssistantRuntimeState>> =>
      wrapIpc(() => assistantService.renameThread(payload, payload.threadId, payload.title))
  );

  ipcMain.handle(
    "assistant:deleteThread",
    (
      _event,
      payload: AssistantBookScopePayload & { threadId: string }
    ): Promise<IpcResult<AssistantRuntimeState>> =>
      wrapIpc(() => assistantService.deleteThread(payload, payload.threadId))
  );

  ipcMain.handle(
    "assistant:countLaterChanges",
    (
      _event,
      payload: AssistantBookScopePayload & { changeId: string }
    ): Promise<IpcResult<{ count: number }>> =>
      wrapIpc(() => ({ count: assistantService.countLaterChanges(payload, payload.changeId) }))
  );

  ipcMain.handle(
    "assistant:undoCheckpoint",
    (
      _event,
      payload: AssistantBookScopePayload & { changeId: string; includeLater: boolean }
    ): Promise<IpcResult<AssistantRuntimeState>> =>
      wrapIpc(() =>
        assistantService.undoCheckpoint(payload, payload.changeId, Boolean(payload.includeLater))
      )
  );

  ipcMain.handle(
    "assistant:respondPermission",
    (
      _event,
      payload: AssistantBookScopePayload & { id: string; optionId: string }
    ): Promise<IpcResult<{ ok: boolean }>> =>
      wrapIpc(() => assistantService.respondPermission(payload, payload.id, payload.optionId))
  );
}

import { type BrowserWindow, ipcMain } from "electron";
import type {
  AssistantBookScopePayload,
  AssistantManuscriptPermissionScope,
  AssistantModeSavePayload,
  AssistantModesOverview,
  AssistantRuntimeState,
  AssistantSendPayload,
  IpcResult
} from "../../shared/types";
import type { AssistantService } from "../agent/assistant-service";
import { assertTrustedIpcSender } from "./ipc-guard";
import { wrapIpc } from "./ipc-wrap";

export interface AssistantIpcDeps {
  getMainWindow?: () => BrowserWindow | null;
  getWorkspaceRootForSender?: (senderId: number) => string | null;
}

export function registerAssistantIpcHandlers(
  assistantService: AssistantService,
  deps?: AssistantIpcDeps
): void {
  const mainOnly = () => ({
    requireMainWindow: true,
    mainWindow: deps?.getMainWindow?.() ?? null
  });

  ipcMain.handle(
    "assistant:getState",
    (event, scope?: AssistantBookScopePayload): Promise<IpcResult<AssistantRuntimeState>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event, mainOnly());
        return assistantService.getState(scope);
      })
  );

  ipcMain.handle(
    "assistant:setBookScope",
    (event, scope: AssistantBookScopePayload): Promise<IpcResult<AssistantRuntimeState>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event, mainOnly());
        return assistantService.setBookScope(scope);
      })
  );

  ipcMain.handle(
    "assistant:send",
    (event, payload: AssistantSendPayload): Promise<IpcResult<AssistantRuntimeState>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event, mainOnly());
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
        assertTrustedIpcSender(event, mainOnly());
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
        assertTrustedIpcSender(event, mainOnly());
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
        assertTrustedIpcSender(event, mainOnly());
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
        assertTrustedIpcSender(event, mainOnly());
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
        assertTrustedIpcSender(event, mainOnly());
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
        assertTrustedIpcSender(event, mainOnly());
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
        assertTrustedIpcSender(event, mainOnly());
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
      payload: AssistantBookScopePayload & {
        id: string;
        optionId: string;
        rememberForSession?: boolean;
      }
    ): Promise<IpcResult<{ ok: boolean }>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event, mainOnly());
        if (
          !payload ||
          typeof payload !== "object" ||
          typeof payload.id !== "string" ||
          !payload.id.trim() ||
          typeof payload.optionId !== "string"
        ) {
          throw new Error("权限响应参数无效");
        }
        if (
          payload.rememberForSession !== undefined &&
          typeof payload.rememberForSession !== "boolean"
        ) {
          throw new Error("会话权限记忆参数无效");
        }
        return assistantService.respondPermission(
          payload,
          payload.id,
          payload.optionId,
          Boolean(payload.rememberForSession)
        );
      })
  );

  ipcMain.handle(
    "assistant:setMode",
    (
      event,
      payload: AssistantBookScopePayload & { modeId: string }
    ): Promise<IpcResult<AssistantRuntimeState>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event, mainOnly());
        return assistantService.setMode(payload, payload.modeId);
      })
  );

  ipcMain.handle(
    "assistant:listModes",
    (event): Promise<IpcResult<AssistantModesOverview>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event, mainOnly());
        return { modes: assistantService.listModes() };
      })
  );

  ipcMain.handle(
    "assistant:saveMode",
    (event, payload: AssistantModeSavePayload): Promise<IpcResult<AssistantModesOverview>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event, mainOnly());
        assistantService.saveMode(payload);
        return { modes: assistantService.listModes() };
      })
  );

  ipcMain.handle(
    "assistant:deleteMode",
    (event, payload: { modeId: string }): Promise<IpcResult<AssistantModesOverview>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event, mainOnly());
        assistantService.deleteMode(payload?.modeId ?? "");
        return { modes: assistantService.listModes() };
      })
  );

  ipcMain.handle(
    "assistant:resetMode",
    (event, payload?: { modeId?: string }): Promise<IpcResult<AssistantModesOverview>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event, mainOnly());
        return { modes: assistantService.resetBuiltinMode(payload?.modeId) };
      })
  );

  ipcMain.handle(
    "assistant:setManuscriptPermission",
    (
      event,
      payload: AssistantBookScopePayload & {
        enabled: boolean;
        permissionScope?: AssistantManuscriptPermissionScope;
      }
    ): Promise<IpcResult<AssistantRuntimeState>> =>
      wrapIpc(() => {
        assertTrustedIpcSender(event, mainOnly());
        if (!payload || typeof payload !== "object" || typeof payload.enabled !== "boolean") {
          throw new Error("正文编辑权限开关参数无效");
        }
        if (
          payload.permissionScope !== undefined &&
          payload.permissionScope !== "session" &&
          payload.permissionScope !== "book"
        ) {
          throw new Error("正文编辑权限作用域参数无效");
        }
        return assistantService.setManuscriptEditPermission(payload, {
          enabled: payload.enabled,
          scope: payload.permissionScope ?? "session"
        });
      })
  );
}

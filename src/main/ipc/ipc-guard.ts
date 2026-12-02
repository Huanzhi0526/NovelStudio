import { BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { SandboxError } from "../book/book-sandbox-fs";

/**
 * Verifies that an IPC invoke call originates from the top-level mainFrame
 * of a live application BrowserWindow.
 */
export function assertTrustedIpcSender(
  event: IpcMainInvokeEvent,
  options?: { requireMainWindow?: boolean; mainWindow?: BrowserWindow | null }
): void {
  if (!event?.sender || event.sender.isDestroyed()) {
    throw new SandboxError("UNTRUSTED_IPC_SENDER", "IPC 调用来源无效");
  }
  if (event.senderFrame && event.sender.mainFrame && event.senderFrame !== event.sender.mainFrame) {
    throw new SandboxError("UNTRUSTED_IPC_FRAME", "禁止子框架调用受限 IPC 接口");
  }
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) {
    throw new SandboxError("UNTRUSTED_IPC_WINDOW", "IPC 调用来源不属于已注册的应用窗口");
  }
  if (options?.requireMainWindow) {
    if (!options.mainWindow || options.mainWindow.isDestroyed() || win !== options.mainWindow) {
      throw new SandboxError("FORBIDDEN_WINDOW", "此操作仅允许从主窗口发起");
    }
  }
}

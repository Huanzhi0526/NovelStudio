import { describe, expect, it, vi } from "vitest";
import {
  WindowCloseCoordinator,
  type ManagedWindowLike
} from "../src/main/window/close-coordinator";
import type { WindowCloseCheckPayload } from "../src/shared/types";

interface FakeWindow extends ManagedWindowLike {
  sent: Array<{ channel: string; payload: unknown }>;
  closed: boolean;
  crashed: boolean;
  focusCount: number;
  closeCount: number;
}

function createFakeWindow(wcId: number): FakeWindow {
  const sent: Array<{ channel: string; payload: unknown }> = [];
  const win: FakeWindow = {
    sent,
    closed: false,
    crashed: false,
    focusCount: 0,
    closeCount: 0,
    isDestroyed: () => win.closed,
    isMinimized: () => false,
    restore: () => {},
    focus: () => {
      win.focusCount += 1;
    },
    close: () => {
      win.closeCount += 1;
      win.closed = true;
    },
    webContents: {
      id: wcId,
      isCrashed: () => win.crashed,
      send: (channel: string, payload?: unknown) => {
        sent.push({ channel, payload });
      }
    }
  };
  return win;
}

function lastCheckPayload(win: FakeWindow): WindowCloseCheckPayload {
  const item = [...win.sent].reverse().find((m) => m.channel === "window:requestCloseCheck");
  if (!item) throw new Error(`No close check sent to window ${win.webContents.id}`);
  return item.payload as WindowCloseCheckPayload;
}

describe("WindowCloseCoordinator", () => {
  it("rolls back prior quit approvals and notifies windows when a later window cancels quit", () => {
    const main = createFakeWindow(1);
    const popout = createFakeWindow(2);
    const onAllApproved = vi.fn();

    const coord = new WindowCloseCoordinator({
      getMainWindow: () => main,
      getTrackedPopoutWindows: () => [popout],
      isPopoutFileWindow: () => true,
      promptUnresponsiveForceClose: async () => false,
      onAllApprovedForQuit: onAllApproved
    });

    expect(coord.handleBeforeQuit()).toBe(false);
    const req1 = lastCheckPayload(main);
    expect(req1.reason).toBe("quit");
    expect(coord.handleAck(1, req1.requestId)).toBe(true);

    // Main approves quit -> coordinator advances to popout
    expect(coord.handleConfirmClose(1, req1.requestId, true)).toBe(true);
    expect(onAllApproved).not.toHaveBeenCalled();

    const req2 = lastCheckPayload(popout);
    expect(req2.reason).toBe("quit");

    // Popout cancels quit -> entire quit session aborts and main gets quitCancelled
    expect(coord.handleConfirmClose(2, req2.requestId, false)).toBe(false);
    expect(onAllApproved).not.toHaveBeenCalled();
    expect(coord.isQuitReady()).toBe(false);
    expect(main.sent.some((m) => m.channel === "window:quitCancelled")).toBe(true);
    // Crucial: main must NOT be stuck with a stale close approval!
    expect(coord.shouldAllowImmediateClose(main)).toBe(false);

    // Re-trying close on main must still require a fresh check
    coord.handleWindowCloseIntercepted(main);
    const req3 = lastCheckPayload(main);
    expect(req3.reason).toBe("close");
    expect(req3.requestId).not.toBe(req1.requestId);
  });

  it("ignores stale requestIds and mismatched senderIds", () => {
    const main = createFakeWindow(1);
    const popout = createFakeWindow(2);
    const coord = new WindowCloseCoordinator({
      getMainWindow: () => main,
      getTrackedPopoutWindows: () => [popout],
      isPopoutFileWindow: () => true,
      promptUnresponsiveForceClose: async () => false,
      onAllApprovedForQuit: () => {}
    });

    coord.handleWindowCloseIntercepted(main);
    const req = lastCheckPayload(main);

    // Wrong sender cannot confirm main's request
    expect(coord.handleConfirmClose(2, req.requestId, true)).toBe(false);
    expect(main.closeCount).toBe(0);

    // Wrong requestId cannot confirm
    expect(coord.handleConfirmClose(1, "stale-id", true)).toBe(false);
    expect(main.closeCount).toBe(0);

    // Valid confirmation closes main
    expect(coord.handleConfirmClose(1, req.requestId, true)).toBe(true);
    expect(main.closeCount).toBe(1);
  });

  it("advances quit queue cleanly when the head window crashes or closes unexpectedly", () => {
    const main = createFakeWindow(1);
    const popout = createFakeWindow(2);
    const onAllApproved = vi.fn();

    const coord = new WindowCloseCoordinator({
      getMainWindow: () => main,
      getTrackedPopoutWindows: () => [popout],
      isPopoutFileWindow: () => true,
      promptUnresponsiveForceClose: async () => false,
      onAllApprovedForQuit: onAllApproved
    });

    coord.handleBeforeQuit();
    expect(lastCheckPayload(main).reason).toBe("quit");

    // Main crashes before replying
    main.crashed = true;
    coord.handleWindowGone(1);

    // Queue immediately advances to popout
    const popReq = lastCheckPayload(popout);
    expect(popReq.reason).toBe("quit");

    expect(coord.handleConfirmClose(2, popReq.requestId, true)).toBe(true);
    expect(coord.isQuitReady()).toBe(true);
    expect(onAllApproved).toHaveBeenCalledTimes(1);
  });

  it("coordinates update-install approval across all windows and resolves false on cancel", async () => {
    const main = createFakeWindow(1);
    const popout = createFakeWindow(2);

    const coord = new WindowCloseCoordinator({
      getMainWindow: () => main,
      getTrackedPopoutWindows: () => [popout],
      isPopoutFileWindow: () => true,
      promptUnresponsiveForceClose: async () => false,
      onAllApprovedForQuit: () => {}
    });

    const installPromise = coord.requestAllWindowsApprovalForInstall();
    const req1 = lastCheckPayload(main);
    coord.handleConfirmClose(1, req1.requestId, true);

    const req2 = lastCheckPayload(popout);
    coord.handleConfirmClose(2, req2.requestId, false);

    expect(await installPromise).toBe(false);
    expect(coord.isQuitReady()).toBe(false);

    // Second attempt where both approve
    const installPromise2 = coord.requestAllWindowsApprovalForInstall();
    const req3 = lastCheckPayload(main);
    coord.handleConfirmClose(1, req3.requestId, true);
    const req4 = lastCheckPayload(popout);
    coord.handleConfirmClose(2, req4.requestId, true);

    expect(await installPromise2).toBe(true);
    // Caller (updater prepareForInstallQuit) flips quitReady after cleanup right before quitAndInstall
    expect(coord.isQuitReady()).toBe(false);
    coord.setQuitReady(true);
    expect(coord.isQuitReady()).toBe(true);
  });

  it("falls back to unresponsive prompt when a window fails to ack within ackTimeoutMs", async () => {
    vi.useFakeTimers();
    try {
      const main = createFakeWindow(1);
      const prompt = vi.fn().mockResolvedValue(true);

      const coord = new WindowCloseCoordinator({
        getMainWindow: () => main,
        getTrackedPopoutWindows: () => [],
        isPopoutFileWindow: () => false,
        promptUnresponsiveForceClose: prompt,
        onAllApprovedForQuit: () => {},
        ackTimeoutMs: 50
      });

      coord.handleWindowCloseIntercepted(main);
      await vi.advanceTimersByTimeAsync(60);

      expect(prompt).toHaveBeenCalledTimes(1);
      expect(main.closeCount).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

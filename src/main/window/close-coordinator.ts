import { randomUUID } from "node:crypto";
import type { WindowCloseCheckPayload } from "../../shared/types";

export interface ManagedWindowLike {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  restore(): void;
  focus(): void;
  close(): void;
  readonly webContents: {
    readonly id: number;
    isCrashed(): boolean;
    send(channel: string, payload?: unknown): void;
  };
}

export interface WindowCloseCoordinatorDeps {
  getMainWindow: () => ManagedWindowLike | null;
  getTrackedPopoutWindows: () => ManagedWindowLike[];
  isPopoutFileWindow: (wcId: number) => boolean;
  promptUnresponsiveForceClose: (win: ManagedWindowLike) => Promise<boolean>;
  onAllApprovedForQuit: () => void;
  ackTimeoutMs?: number;
}

interface PendingWindowRequest {
  requestId: string;
  wcId: number;
  kind: "close" | "quit" | "install";
  acked: boolean;
  prompting: boolean;
  ackTimer: ReturnType<typeof setTimeout> | null;
}

interface ActiveQuitSession {
  mode: "quit" | "install";
  queue: number[];
  approvedIds: Set<number>;
  currentRequestId: string | null;
  resolve?: (approved: boolean) => void;
}

/**
 * Coordinates single-window close handshakes, multi-window quit sequences, and update-install
 * approval without trusting renderer-supplied `forQuit` flags or leaving stale approvals behind.
 */
export class WindowCloseCoordinator {
  private readonly deps: WindowCloseCoordinatorDeps;
  private readonly ackTimeoutMs: number;
  private quitReady = false;
  private readonly closeApprovedIds = new Set<number>();
  private readonly pendingByRequestId = new Map<string, PendingWindowRequest>();
  private readonly pendingRequestByWcId = new Map<number, string>();
  private activeQuitSession: ActiveQuitSession | null = null;
  private readonly dirtyPopoutPaths = new Map<number, { workspaceRoot: string; relPath: string }>();

  constructor(deps: WindowCloseCoordinatorDeps) {
    this.deps = deps;
    this.ackTimeoutMs = deps.ackTimeoutMs ?? 4500;
  }

  isQuitReady(): boolean {
    return this.quitReady;
  }

  setQuitReady(value: boolean): void {
    this.quitReady = value;
  }

  reportPopoutDirtyState(
    wcId: number,
    state: { workspaceRoot: string; relPath: string; dirty: boolean }
  ): void {
    if (state.dirty) {
      this.dirtyPopoutPaths.set(wcId, {
        workspaceRoot: state.workspaceRoot,
        relPath: state.relPath
      });
    } else {
      this.dirtyPopoutPaths.delete(wcId);
    }
  }

  getDirtyPopoutPaths(workspaceRoot: string): string[] {
    const out: string[] = [];
    for (const item of this.dirtyPopoutPaths.values()) {
      if (item.workspaceRoot === workspaceRoot) {
        out.push(item.relPath);
      }
    }
    return out;
  }

  shouldAllowImmediateClose(win: ManagedWindowLike): boolean {
    if (this.quitReady || win.webContents.isCrashed()) {
      return true;
    }
    const wcId = win.webContents.id;
    if (this.closeApprovedIds.has(wcId)) {
      return true;
    }
    return false;
  }

  handleWindowCloseIntercepted(win: ManagedWindowLike): void {
    const wcId = win.webContents.id;
    if (this.activeQuitSession) {
      // A quit/install session is already running; focus the active queued window instead of spawning parallel prompts.
      this.focusActiveQuitHead();
      return;
    }
    if (this.pendingRequestByWcId.has(wcId)) {
      this.focusWindow(win);
      return;
    }
    this.dispatchRequestToWindow(win, "close");
  }

  handleBeforeQuit(): boolean {
    if (this.quitReady) {
      return true;
    }
    if (this.activeQuitSession) {
      this.pruneDeadWindowsFromQuitQueue();
      if (!this.activeQuitSession) {
        return this.quitReady;
      }
      this.focusActiveQuitHead();
      return false;
    }

    const windows = this.collectWindowsRequiringCheck();
    if (windows.length === 0) {
      this.quitReady = true;
      this.deps.onAllApprovedForQuit();
      return false;
    }

    this.activeQuitSession = {
      mode: "quit",
      queue: windows.map((w) => w.webContents.id),
      approvedIds: new Set(),
      currentRequestId: null
    };
    this.advanceQuitQueue();
    return false;
  }

  requestAllWindowsApprovalForInstall(): Promise<boolean> {
    if (this.quitReady) {
      return Promise.resolve(true);
    }
    if (this.activeQuitSession) {
      this.focusActiveQuitHead();
      return Promise.resolve(false);
    }
    const windows = this.collectWindowsRequiringCheck();
    if (windows.length === 0) {
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      this.activeQuitSession = {
        mode: "install",
        queue: windows.map((w) => w.webContents.id),
        approvedIds: new Set(),
        currentRequestId: null,
        resolve
      };
      this.advanceQuitQueue();
    });
  }

  handleAck(senderId: number, requestId: string): boolean {
    const req = this.pendingByRequestId.get(requestId);
    if (!req || req.wcId !== senderId) return false;
    req.acked = true;
    if (req.ackTimer) {
      clearTimeout(req.ackTimer);
      req.ackTimer = null;
    }
    return true;
  }

  handleConfirmClose(senderId: number, requestId: string, allow: boolean): boolean {
    const req = this.pendingByRequestId.get(requestId);
    if (!req || req.wcId !== senderId) {
      return false;
    }
    this.clearPendingRequest(requestId);

    if (req.kind === "close") {
      if (!allow) {
        this.closeApprovedIds.delete(senderId);
        return false;
      }
      this.closeApprovedIds.add(senderId);
      const win = this.findWindowByWcId(senderId);
      if (win && !win.isDestroyed()) {
        win.close();
      }
      return true;
    }

    const session = this.activeQuitSession;
    if (!session || session.currentRequestId !== requestId) {
      return false;
    }
    session.currentRequestId = null;

    if (!allow) {
      this.cancelActiveQuitSession();
      return false;
    }

    session.approvedIds.add(senderId);
    session.queue = session.queue.filter((id) => id !== senderId);
    this.advanceQuitQueue();
    return true;
  }

  handleWindowGone(wcId: number): void {
    this.closeApprovedIds.delete(wcId);
    this.dirtyPopoutPaths.delete(wcId);

    const existingReqId = this.pendingRequestByWcId.get(wcId);
    if (existingReqId) {
      this.clearPendingRequest(existingReqId);
    }

    const session = this.activeQuitSession;
    if (session) {
      const wasHead = session.queue[0] === wcId;
      session.queue = session.queue.filter((id) => id !== wcId);
      if (wasHead) {
        session.currentRequestId = null;
      }
      if (wasHead || session.queue.length === 0) {
        this.advanceQuitQueue();
      }
    }
  }

  handleWindowUnresponsive(win: ManagedWindowLike): void {
    const wcId = win.webContents.id;
    const reqId = this.pendingRequestByWcId.get(wcId);
    if (!reqId) return;
    void this.handleUnresponsiveRequest(reqId, win, true);
  }

  private collectWindowsRequiringCheck(): ManagedWindowLike[] {
    const result: ManagedWindowLike[] = [];
    const main = this.deps.getMainWindow();
    if (main && !main.isDestroyed() && !main.webContents.isCrashed()) {
      result.push(main);
    }
    for (const popout of this.deps.getTrackedPopoutWindows()) {
      if (popout.isDestroyed() || popout.webContents.isCrashed()) continue;
      if (this.deps.isPopoutFileWindow(popout.webContents.id)) {
        result.push(popout);
      }
    }
    return result;
  }

  private findWindowByWcId(wcId: number): ManagedWindowLike | null {
    const main = this.deps.getMainWindow();
    if (main && !main.isDestroyed() && main.webContents.id === wcId) {
      return main;
    }
    for (const popout of this.deps.getTrackedPopoutWindows()) {
      if (!popout.isDestroyed() && popout.webContents.id === wcId) {
        return popout;
      }
    }
    return null;
  }

  private focusWindow(win: ManagedWindowLike): void {
    if (win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  }

  private focusActiveQuitHead(): void {
    const session = this.activeQuitSession;
    if (!session || session.queue.length === 0) return;
    const win = this.findWindowByWcId(session.queue[0]);
    if (win) this.focusWindow(win);
  }

  private pruneDeadWindowsFromQuitQueue(): void {
    const session = this.activeQuitSession;
    if (!session) return;
    const beforeHead = session.queue[0];
    session.queue = session.queue.filter((id) => {
      const w = this.findWindowByWcId(id);
      return Boolean(w && !w.isDestroyed() && !w.webContents.isCrashed());
    });
    if (session.queue.length === 0 || session.queue[0] !== beforeHead) {
      if (session.currentRequestId) {
        this.clearPendingRequest(session.currentRequestId);
        session.currentRequestId = null;
      }
      this.advanceQuitQueue();
    }
  }

  private advanceQuitQueue(): void {
    const session = this.activeQuitSession;
    if (!session) return;

    while (session.queue.length > 0) {
      const nextId = session.queue[0];
      const nextWin = this.findWindowByWcId(nextId);
      if (nextWin && !nextWin.isDestroyed() && !nextWin.webContents.isCrashed()) {
        // Clear any stray single-window request on this window before sending the quit check
        const strayId = this.pendingRequestByWcId.get(nextId);
        if (strayId) this.clearPendingRequest(strayId);
        const reqId = this.dispatchRequestToWindow(nextWin, session.mode);
        session.currentRequestId = reqId;
        return;
      }
      session.queue.shift();
    }

    // All windows approved!
    const finished = session;
    this.activeQuitSession = null;
    if (finished.mode === "install") {
      finished.resolve?.(true);
      return;
    }
    this.quitReady = true;
    this.deps.onAllApprovedForQuit();
  }

  private cancelActiveQuitSession(): void {
    const session = this.activeQuitSession;
    if (!session) return;
    this.activeQuitSession = null;

    if (session.currentRequestId) {
      this.clearPendingRequest(session.currentRequestId);
    }

    // Never leave prior windows approved after a cancelled quit!
    for (const approvedId of session.approvedIds) {
      this.closeApprovedIds.delete(approvedId);
    }
    this.broadcastQuitCancelled();
    session.resolve?.(false);
  }

  private broadcastQuitCancelled(): void {
    const main = this.deps.getMainWindow();
    if (main && !main.isDestroyed() && !main.webContents.isCrashed()) {
      main.webContents.send("window:quitCancelled");
    }
    for (const popout of this.deps.getTrackedPopoutWindows()) {
      if (!popout.isDestroyed() && !popout.webContents.isCrashed()) {
        popout.webContents.send("window:quitCancelled");
      }
    }
  }

  private dispatchRequestToWindow(
    win: ManagedWindowLike,
    kind: "close" | "quit" | "install"
  ): string {
    const wcId = win.webContents.id;
    const requestId = randomUUID();
    const ackTimer = setTimeout(() => {
      void this.handleUnresponsiveRequest(requestId, win, false);
    }, this.ackTimeoutMs);
    ackTimer.unref?.();

    this.pendingByRequestId.set(requestId, {
      requestId,
      wcId,
      kind,
      acked: false,
      prompting: false,
      ackTimer
    });
    this.pendingRequestByWcId.set(wcId, requestId);

    this.focusWindow(win);
    const payload: WindowCloseCheckPayload = {
      requestId,
      reason: kind === "close" ? "close" : "quit"
    };
    win.webContents.send("window:requestCloseCheck", payload);
    return requestId;
  }

  private async handleUnresponsiveRequest(
    requestId: string,
    win: ManagedWindowLike,
    forceEvenIfAcked = false
  ): Promise<void> {
    const req = this.pendingByRequestId.get(requestId);
    if (!req || req.prompting || (!forceEvenIfAcked && req.acked)) return;
    if (win.isDestroyed() || win.webContents.isCrashed()) {
      this.handleWindowGone(req.wcId);
      return;
    }

    req.prompting = true;
    let forceClose = false;
    try {
      forceClose = await this.deps.promptUnresponsiveForceClose(win);
    } finally {
      req.prompting = false;
    }
    // Re-check in case renderer responded while the native dialog was open
    if (!this.pendingByRequestId.has(requestId)) return;

    if (forceClose) {
      this.handleConfirmClose(req.wcId, requestId, true);
    } else {
      this.handleConfirmClose(req.wcId, requestId, false);
    }
  }

  private clearPendingRequest(requestId: string): void {
    const req = this.pendingByRequestId.get(requestId);
    if (!req) return;
    if (req.ackTimer) {
      clearTimeout(req.ackTimer);
      req.ackTimer = null;
    }
    this.pendingByRequestId.delete(requestId);
    if (this.pendingRequestByWcId.get(req.wcId) === requestId) {
      this.pendingRequestByWcId.delete(req.wcId);
    }
  }
}

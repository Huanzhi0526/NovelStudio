export interface ManagedWindowLike {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  isVisible(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
  setAlwaysOnTop?(flag: boolean): void;
  once(event: "ready-to-show" | "show" | "closed", listener: () => void): unknown;
  webContents?: {
    on(event: "did-fail-load" | "render-process-gone", listener: (...args: unknown[]) => void): unknown;
  };
}

export interface SingleInstanceControllerOptions<W extends ManagedWindowLike> {
  platform?: NodeJS.Platform;
  requestSingleInstanceLock: () => boolean;
  exitProcess: (code: number) => void;
  getMainWindow: () => W | null;
  recreateMainWindow: () => W;
  isQuitting: () => boolean;
}

/**
 * Ensures only one main process instance touches SQLite/userData at a time.
 * Secondary launches exit immediately; the primary instance deterministically
 * restores, shows, focuses, or recreates its main window so the app never
 * stays hidden as an unreachable background process.
 */
export class SingleInstanceController<W extends ManagedWindowLike> {
  private readonly platform: NodeJS.Platform;
  private readonly opts: SingleInstanceControllerOptions<W>;

  constructor(opts: SingleInstanceControllerOptions<W>) {
    this.opts = opts;
    this.platform = opts.platform ?? process.platform;
  }

  acquireOrExit(): boolean {
    const acquired = this.opts.requestSingleInstanceLock();
    if (!acquired) {
      this.opts.exitProcess(0);
      return false;
    }
    return true;
  }

  handleSecondInstance(): W | null {
    if (this.opts.isQuitting()) {
      return null;
    }
    const existing = this.opts.getMainWindow();
    if (existing && !existing.isDestroyed()) {
      this.focusWindowReliably(existing);
      return existing;
    }
    const recreated = this.opts.recreateMainWindow();
    this.focusWindowReliably(recreated);
    return recreated;
  }

  private focusWindowReliably(win: W): void {
    if (win.isDestroyed()) return;
    if (win.isMinimized()) {
      win.restore();
    }
    if (!win.isVisible()) {
      win.show();
    }
    if (this.platform === "win32" && typeof win.setAlwaysOnTop === "function") {
      try {
        win.setAlwaysOnTop(true);
        win.focus();
        win.setAlwaysOnTop(false);
        return;
      } catch {
        // fall through to standard focus
      }
    }
    win.focus();
  }
}

export interface WindowReadyWatchdogHandle {
  cancel: () => void;
  readonly shown: boolean;
}

/**
 * Shows a BrowserWindow on `ready-to-show`, on `did-fail-load`, or after a bounded
 * fallback timeout (default 1800ms), preventing invisible background windows when
 * GPU composition stalls on Windows/Linux.
 */
export function attachWindowReadyWatchdog(
  win: ManagedWindowLike,
  timeoutMs = 1800
): WindowReadyWatchdogHandle {
  let shown = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const showOnce = () => {
    clearTimer();
    if (shown || win.isDestroyed()) return;
    shown = true;
    win.show();
  };

  win.once("ready-to-show", showOnce);
  win.once("show", () => {
    shown = true;
    clearTimer();
  });
  win.once("closed", clearTimer);

  if (win.webContents) {
    win.webContents.on("did-fail-load", () => {
      showOnce();
    });
  }

  if (timeoutMs > 0) {
    timer = setTimeout(showOnce, timeoutMs);
    timer.unref?.();
  }

  return {
    cancel: clearTimer,
    get shown() {
      return shown;
    }
  };
}

/**
 * Runs an optional/secondary startup service factory inside an isolated fault boundary
 * so a corrupted or temporarily locked auxiliary database never prevents the main window
 * from opening.
 */
export function initFaultTolerantService<T>(
  serviceName: string,
  factory: () => T,
  onError?: (serviceName: string, err: unknown) => void
): T | null {
  try {
    return factory();
  } catch (err) {
    onError?.(serviceName, err);
    return null;
  }
}

/**
 * Schedules a hard process exit fallback once Electron enters final quit,
 * preventing lingering sockets, file watchers, or child handles from leaving
 * an invisible zombie process that blocks reinstalls or relaunches.
 */
export function scheduleHardExitWatchdog(
  exitFn: (code: number) => void,
  timeoutMs = 1500
): () => void {
  const timer = setTimeout(() => {
    exitFn(0);
  }, Math.max(200, timeoutMs));
  timer.unref?.();
  return () => clearTimeout(timer);
}

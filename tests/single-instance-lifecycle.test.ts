import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  attachWindowReadyWatchdog,
  initFaultTolerantService,
  scheduleHardExitWatchdog,
  SingleInstanceController,
  type ManagedWindowLike
} from "../src/main/single-instance";
import {
  AppSettingsStore,
  CURRENT_SETTINGS_SCHEMA_VERSION
} from "../src/main/workspace/app-settings-store";

function createFakeWindow(overrides?: Partial<{
  destroyed: boolean;
  minimized: boolean;
  visible: boolean;
}>) {
  let destroyed = overrides?.destroyed ?? false;
  let minimized = overrides?.minimized ?? false;
  let visible = overrides?.visible ?? false;
  const onceListeners = new Map<string, Array<() => void>>();
  const webListeners = new Map<string, Array<(...args: unknown[]) => void>>();

  const win: ManagedWindowLike & {
    restoreCalls: number;
    showCalls: number;
    focusCalls: number;
    alwaysOnTopLog: boolean[];
    emit: (event: string) => void;
    emitWeb: (event: string) => void;
    setDestroyed: (v: boolean) => void;
  } = {
    restoreCalls: 0,
    showCalls: 0,
    focusCalls: 0,
    alwaysOnTopLog: [],
    isDestroyed: () => destroyed,
    isMinimized: () => minimized,
    isVisible: () => visible,
    restore: () => {
      win.restoreCalls += 1;
      minimized = false;
    },
    show: () => {
      win.showCalls += 1;
      visible = true;
      win.emit("show");
    },
    focus: () => {
      win.focusCalls += 1;
    },
    setAlwaysOnTop: (flag: boolean) => {
      win.alwaysOnTopLog.push(flag);
    },
    once: (event, listener) => {
      const list = onceListeners.get(event) ?? [];
      list.push(listener);
      onceListeners.set(event, list);
    },
    webContents: {
      on: (event, listener) => {
        const list = webListeners.get(event) ?? [];
        list.push(listener);
        webListeners.set(event, list);
      }
    },
    emit: (event: string) => {
      const list = onceListeners.get(event) ?? [];
      onceListeners.delete(event);
      for (const fn of list) fn();
    },
    emitWeb: (event: string) => {
      const list = webListeners.get(event) ?? [];
      for (const fn of list) fn();
    },
    setDestroyed: (v: boolean) => {
      destroyed = v;
    }
  };

  return win;
}

describe("P0 single-instance lifecycle & window ready watchdog", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("exits secondary instances immediately without touching main window or services", () => {
    let exitCode: number | null = null;
    const ctrl = new SingleInstanceController({
      requestSingleInstanceLock: () => false,
      exitProcess: (code) => {
        exitCode = code;
      },
      getMainWindow: () => null,
      recreateMainWindow: () => {
        throw new Error("should not recreate");
      },
      isQuitting: () => false
    });

    expect(ctrl.acquireOrExit()).toBe(false);
    expect(exitCode).toBe(0);
  });

  it("restores, shows, and reliably focuses a hidden/minimized window on second-instance (Windows)", () => {
    const win = createFakeWindow({ minimized: true, visible: false });
    const ctrl = new SingleInstanceController({
      platform: "win32",
      requestSingleInstanceLock: () => true,
      exitProcess: () => {},
      getMainWindow: () => win,
      recreateMainWindow: () => win,
      isQuitting: () => false
    });

    expect(ctrl.acquireOrExit()).toBe(true);
    const result = ctrl.handleSecondInstance();
    expect(result).toBe(win);
    expect(win.restoreCalls).toBe(1);
    expect(win.showCalls).toBe(1);
    expect(win.focusCalls).toBe(1);
    expect(win.alwaysOnTopLog).toEqual([true, false]);
  });

  it("recreates main window on second-instance if previous window was null or destroyed", () => {
    const dead = createFakeWindow({ destroyed: true });
    const fresh = createFakeWindow({ visible: false });
    let recreated = 0;

    const ctrl = new SingleInstanceController({
      platform: "linux",
      requestSingleInstanceLock: () => true,
      exitProcess: () => {},
      getMainWindow: () => dead,
      recreateMainWindow: () => {
        recreated += 1;
        return fresh;
      },
      isQuitting: () => false
    });

    const res = ctrl.handleSecondInstance();
    expect(recreated).toBe(1);
    expect(res).toBe(fresh);
    expect(fresh.showCalls).toBe(1);
    expect(fresh.focusCalls).toBe(1);
  });

  it("does not recreate windows if app is already quitting", () => {
    let recreated = 0;
    const ctrl = new SingleInstanceController({
      requestSingleInstanceLock: () => true,
      exitProcess: () => {},
      getMainWindow: () => null,
      recreateMainWindow: () => {
        recreated += 1;
        return createFakeWindow();
      },
      isQuitting: () => true
    });

    expect(ctrl.handleSecondInstance()).toBeNull();
    expect(recreated).toBe(0);
  });

  it("forces window visible when ready-to-show stalls past watchdog timeout", () => {
    vi.useFakeTimers();
    const win = createFakeWindow({ visible: false });
    const handle = attachWindowReadyWatchdog(win, 1800);

    expect(win.showCalls).toBe(0);
    vi.advanceTimersByTime(1799);
    expect(win.showCalls).toBe(0);

    vi.advanceTimersByTime(1);
    expect(win.showCalls).toBe(1);
    expect(handle.shown).toBe(true);

    // Late ready-to-show does not double show
    win.emit("ready-to-show");
    expect(win.showCalls).toBe(1);
  });

  it("shows window immediately on did-fail-load and cancels fallback timer", () => {
    vi.useFakeTimers();
    const win = createFakeWindow({ visible: false });
    attachWindowReadyWatchdog(win, 1800);

    win.emitWeb("did-fail-load");
    expect(win.showCalls).toBe(1);

    vi.advanceTimersByTime(3000);
    expect(win.showCalls).toBe(1);
  });

  it("isolates non-fatal service initialization errors so main window still boots", () => {
    const errors: string[] = [];
    const failed = initFaultTolerantService(
      "KnowledgeBaseStore",
      () => {
        throw new Error("SQLITE_BUSY");
      },
      (name) => errors.push(name)
    );
    expect(failed).toBeNull();
    expect(errors).toEqual(["KnowledgeBaseStore"]);
  });

  it("invokes hard exit watchdog after quit grace period", () => {
    vi.useFakeTimers();
    let code: number | null = null;
    scheduleHardExitWatchdog((c) => {
      code = c;
    }, 1500);
    vi.advanceTimersByTime(1499);
    expect(code).toBeNull();
    vi.advanceTimersByTime(1);
    expect(code).toBe(0);
  });

  it("migrates legacy settings schema v1 autoSaveEnabled:false to true once while honoring schema v2 opt-out", () => {
    const dir = mkdtempSync(join(tmpdir(), "ns-settings-mig-"));
    try {
      const settingsPath = join(dir, "settings.json");
      writeFileSync(
        settingsPath,
        JSON.stringify({
          version: 1,
          theme: "cornflower",
          autoSaveEnabled: false
        }),
        "utf8"
      );

      const store = new AppSettingsStore({ settingsPath });
      const migrated = store.load();
      expect(migrated.settingsSchemaVersion).toBe(CURRENT_SETTINGS_SCHEMA_VERSION);
      expect(migrated.autoSaveEnabled).toBe(true);

      // Once user explicitly disables auto-save under schema v2, keep it false
      store.update({ autoSaveEnabled: false });
      const reloaded = store.load();
      expect(reloaded.settingsSchemaVersion).toBe(CURRENT_SETTINGS_SCHEMA_VERSION);
      expect(reloaded.autoSaveEnabled).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

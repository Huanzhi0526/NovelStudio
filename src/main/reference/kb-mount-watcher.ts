import chokidar, { type FSWatcher } from "chokidar";
import { isSameOrInside } from "../book/book-sandbox-fs";
import { resolveCanonicalPath } from "./kb-fs-guard";
import type { KbMountRecord } from "./kb-sqlite-schema";

export class MountWatcherCoordinator {
  private readonly dirtyMounts = new Set<string>();
  private readonly watchers = new Map<string, FSWatcher>();
  private readonly watchTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private startupReconcileTimer: ReturnType<typeof setTimeout> | null = null;

  hasDirty(mountId: string): boolean {
    return this.dirtyMounts.has(mountId);
  }

  clearDirty(mountId: string): void {
    this.dirtyMounts.delete(mountId);
  }

  clearAllDirty(): void {
    this.dirtyMounts.clear();
  }

  scheduleStartupReconcile(delayMs: number, isActive: () => boolean, onTrigger: () => void): void {
    if (this.startupReconcileTimer) {
      clearTimeout(this.startupReconcileTimer);
    }
    this.startupReconcileTimer = setTimeout(() => {
      this.startupReconcileTimer = null;
      if (isActive()) {
        onTrigger();
      }
    }, delayMs);
    this.startupReconcileTimer.unref?.();
  }

  clearAllTimers(): void {
    if (this.startupReconcileTimer) {
      clearTimeout(this.startupReconcileTimer);
      this.startupReconcileTimer = null;
    }
    for (const timer of this.watchTimers.values()) {
      clearTimeout(timer);
    }
    this.watchTimers.clear();
  }

  ensureWatcherForMount(
    rec: KbMountRecord,
    canWatch: () => boolean,
    canSyncMount: (mountId: string) => boolean,
    onSync: (mountId: string) => void
  ): void {
    if (!canWatch() || this.watchers.has(rec.id)) return;
    try {
      const watcher = chokidar.watch(rec.rootPath, {
        ignoreInitial: true,
        followSymlinks: false,
        ignored: /(?:^|[\\/])(?:\.[^\\/]+|node_modules|__MACOSX)(?:[\\/]|$)/,
        awaitWriteFinish: { stabilityThreshold: 500, pollInterval: 150 }
      });
      const scheduleSync = () => {
        if (!canWatch()) return;
        // Mark dirty so events arriving during an active sync trigger a follow-up reconciliation pass
        this.dirtyMounts.add(rec.id);
        const existingTimer = this.watchTimers.get(rec.id);
        if (existingTimer) clearTimeout(existingTimer);
        const timer = setTimeout(() => {
          this.watchTimers.delete(rec.id);
          if (canSyncMount(rec.id)) {
            onSync(rec.id);
          }
        }, 1200);
        timer.unref?.();
        this.watchTimers.set(rec.id, timer);
      };
      watcher.on("add", scheduleSync);
      watcher.on("change", scheduleSync);
      watcher.on("unlink", scheduleSync);
      watcher.on("error", () => {
        // Ignore watch errors on external folders (e.g. unmounted drives)
      });
      this.watchers.set(rec.id, watcher);
    } catch {
      // Ignore watch setup failure
    }
  }

  async stopMountWatcher(mountId: string): Promise<void> {
    this.dirtyMounts.delete(mountId);
    const timer = this.watchTimers.get(mountId);
    if (timer) {
      clearTimeout(timer);
      this.watchTimers.delete(mountId);
    }
    const watcher = this.watchers.get(mountId);
    if (watcher) {
      this.watchers.delete(mountId);
      await watcher.close().catch(() => {});
    }
  }

  async stopWatchersUnder(bookRoot: string, records: readonly KbMountRecord[]): Promise<number> {
    const canonBook = resolveCanonicalPath(bookRoot);
    const closes: Array<Promise<void>> = [];
    for (const rec of records) {
      const canonMount = resolveCanonicalPath(rec.rootPath);
      if (!isSameOrInside(canonBook, canonMount)) continue;
      const watcher = this.watchers.get(rec.id);
      if (watcher) {
        this.watchers.delete(rec.id);
        closes.push(watcher.close().catch(() => {}));
      }
    }
    if (closes.length > 0) {
      await Promise.allSettled(closes);
    }
    return closes.length;
  }

  closeAllSync(): void {
    this.dirtyMounts.clear();
    this.clearAllTimers();
    for (const watcher of this.watchers.values()) {
      void watcher.close().catch(() => {});
    }
    this.watchers.clear();
  }

  async closeAllAsync(): Promise<void> {
    this.dirtyMounts.clear();
    this.clearAllTimers();
    const closes = Array.from(this.watchers.values()).map((w) => w.close().catch(() => {}));
    this.watchers.clear();
    if (closes.length > 0) {
      await Promise.allSettled(closes);
    }
  }
}

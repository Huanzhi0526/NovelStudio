import { realpathSync } from "node:fs";
import { relative, sep } from "node:path";
import { watch, type FSWatcher } from "chokidar";
import type { WorkspaceChangeEvent } from "../../shared/types";

const IGNORED_SEGMENTS = new Set([".git", ".obsidian", ".trash", "node_modules"]);
const DEBOUNCE_MS = 150;

function toPosixRelPath(rootReal: string, fullPath: string): string | null {
  const rel = relative(rootReal, fullPath);
  if (!rel || rel === "." || rel.startsWith("..") || rel.includes("\0")) {
    return null;
  }
  const posix = rel.split(sep).join("/");
  const segments = posix.split("/");
  if (segments.some((seg) => IGNORED_SEGMENTS.has(seg))) {
    return null;
  }
  if (posix.toLowerCase().endsWith(".tmp")) {
    return null;
  }
  return posix;
}

function shouldIgnorePath(targetPath: string): boolean {
  const normalized = targetPath.replace(/\\/g, "/");
  if (normalized.toLowerCase().endsWith(".tmp")) return true;
  const parts = normalized.split("/");
  return parts.some((part) => IGNORED_SEGMENTS.has(part));
}

export class WorkspaceFileWatcher {
  private readonly rootReal: string;
  private readonly onEvents: (events: WorkspaceChangeEvent[]) => void;
  private watcher: FSWatcher | null = null;
  private pending = new Map<string, WorkspaceChangeEvent>();
  private timer: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(workspaceRoot: string, onEvents: (events: WorkspaceChangeEvent[]) => void) {
    this.rootReal = realpathSync(workspaceRoot);
    this.onEvents = onEvents;
  }

  start(): void {
    if (this.watcher || this.closed) return;
    this.watcher = watch(this.rootReal, {
      ignoreInitial: true,
      persistent: true,
      ignored: (path) => shouldIgnorePath(path),
      awaitWriteFinish: {
        stabilityThreshold: 120,
        pollInterval: 40
      }
    });

    const record = (type: WorkspaceChangeEvent["type"], filePath: string): void => {
      if (this.closed) return;
      const relPath = toPosixRelPath(this.rootReal, filePath);
      if (!relPath) return;
      this.pending.set(`${type}:${relPath}`, { type, relPath });
      this.scheduleFlush();
    };

    this.watcher
      .on("add", (p) => record("add", p))
      .on("change", (p) => record("change", p))
      .on("unlink", (p) => record("unlink", p))
      .on("addDir", (p) => record("addDir", p))
      .on("unlinkDir", (p) => record("unlinkDir", p))
      .on("error", () => {
        // Keep main process resilient on transient watch errors
      });
  }

  private scheduleFlush(): void {
    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.closed || this.pending.size === 0) return;
      const batch = Array.from(this.pending.values());
      this.pending.clear();
      this.onEvents(batch);
    }, DEBOUNCE_MS);
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.pending.clear();
    if (this.watcher) {
      const w = this.watcher;
      this.watcher = null;
      await w.close();
    }
  }
}

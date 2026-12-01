import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { dirname, resolve } from "node:path";
import type { WorkspaceSessionState, WorkspaceViewState } from "../../shared/types";

const MAX_SESSIONS = 24;

interface SessionStoreFile {
  version: 1;
  sessions: Record<string, WorkspaceSessionState>;
}

export interface WorkspaceSessionStoreOptions {
  sessionPath: string;
}

export interface SaveWorkspaceSessionInput {
  workspaceRoot: string;
  activeBookId: string | null;
  openRelPaths: string[];
  activeRelPath: string | null;
  viewStates: Record<string, WorkspaceViewState>;
}

function canonicalizeRoot(workspaceRoot: string): string {
  const abs = resolve(workspaceRoot);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

function normalizeRootKey(canonicalRoot: string): string {
  return process.platform === "win32" ? canonicalRoot.toLowerCase() : canonicalRoot;
}

function sanitizeViewStates(raw: unknown): Record<string, WorkspaceViewState> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, WorkspaceViewState> = {};
  for (const [relPath, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!relPath || !val || typeof val !== "object" || Array.isArray(val)) continue;
    const rec = val as Record<string, unknown>;
    const anchor = typeof rec.anchor === "number" && Number.isFinite(rec.anchor) ? Math.max(0, Math.floor(rec.anchor)) : 0;
    const head = typeof rec.head === "number" && Number.isFinite(rec.head) ? Math.max(0, Math.floor(rec.head)) : 0;
    const scrollTop =
      typeof rec.scrollTop === "number" && Number.isFinite(rec.scrollTop)
        ? Math.max(0, Math.round(rec.scrollTop))
        : 0;
    out[relPath] = { anchor, head, scrollTop };
  }
  return out;
}

function sanitizeSession(raw: unknown, fallbackRoot?: string): WorkspaceSessionState | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const rawRoot = typeof rec.workspaceRoot === "string" && rec.workspaceRoot.trim()
    ? rec.workspaceRoot.trim()
    : fallbackRoot;
  if (!rawRoot) return null;

  const openRelPaths = Array.isArray(rec.openRelPaths)
    ? Array.from(
        new Set(
          rec.openRelPaths
            .filter((p): p is string => typeof p === "string" && Boolean(p.trim()))
            .map((p) => p.replace(/\\/g, "/"))
        )
      )
    : [];
  const activeRelPath =
    typeof rec.activeRelPath === "string" && rec.activeRelPath.trim()
      ? rec.activeRelPath.replace(/\\/g, "/")
      : null;
  const activeBookId =
    typeof rec.activeBookId === "string" && rec.activeBookId.trim()
      ? rec.activeBookId.trim()
      : null;

  return {
    workspaceRoot: canonicalizeRoot(rawRoot),
    activeBookId,
    openRelPaths,
    activeRelPath,
    viewStates: sanitizeViewStates(rec.viewStates),
    updatedAt: typeof rec.updatedAt === "string" ? rec.updatedAt : new Date().toISOString()
  };
}

/**
 * Persists open tabs, active document, and editor cursor/scroll states per workspace
 * so authors resume right where they left off after restarting Novel Studio.
 */
export class WorkspaceSessionStore {
  readonly sessionPath: string;

  constructor(options: WorkspaceSessionStoreOptions) {
    this.sessionPath = resolve(options.sessionPath);
  }

  private readAll(): SessionStoreFile {
    if (!existsSync(this.sessionPath)) {
      return { version: 1, sessions: {} };
    }
    try {
      const parsed = JSON.parse(readFileSync(this.sessionPath, "utf8")) as Partial<SessionStoreFile>;
      if (!parsed || typeof parsed !== "object" || !parsed.sessions || typeof parsed.sessions !== "object") {
        return { version: 1, sessions: {} };
      }
      const sessions: Record<string, WorkspaceSessionState> = {};
      for (const [k, val] of Object.entries(parsed.sessions)) {
        const clean = sanitizeSession(val);
        if (clean) {
          sessions[normalizeRootKey(clean.workspaceRoot) || k] = clean;
        }
      }
      return { version: 1, sessions };
    } catch {
      return { version: 1, sessions: {} };
    }
  }

  private writeAll(data: SessionStoreFile): void {
    const entries = Object.entries(data.sessions)
      .sort(([, a], [, b]) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, MAX_SESSIONS);
    const trimmed: SessionStoreFile = {
      version: 1,
      sessions: Object.fromEntries(entries)
    };
    const parent = dirname(this.sessionPath);
    mkdirSync(parent, { recursive: true });
    const tmpPath = `${this.sessionPath}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tmpPath, `${JSON.stringify(trimmed, null, 2)}\n`, {
        encoding: "utf8",
        flag: "wx"
      });
      renameSync(tmpPath, this.sessionPath);
    } finally {
      try {
        rmSync(tmpPath, { force: true });
      } catch {
        // ignore cleanup error
      }
    }
  }

  loadSession(workspaceRoot: string): WorkspaceSessionState | null {
    const canonical = canonicalizeRoot(workspaceRoot);
    const key = normalizeRootKey(canonical);
    const data = this.readAll();
    return data.sessions[key] ?? null;
  }

  saveSession(input: SaveWorkspaceSessionInput): WorkspaceSessionState {
    const canonical = canonicalizeRoot(input.workspaceRoot);
    const key = normalizeRootKey(canonical);
    const data = this.readAll();
    const saved = sanitizeSession(
      {
        ...input,
        workspaceRoot: canonical,
        updatedAt: new Date().toISOString()
      },
      canonical
    )!;
    data.sessions[key] = saved;
    this.writeAll(data);
    return saved;
  }
}

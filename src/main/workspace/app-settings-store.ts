import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { AppSettings, RecentWorkspaceEntry, ThemeMode, WorkspaceMode } from "../../shared/types";

const MAX_RECENT_WORKSPACES = 10;

export interface AppSettingsStoreOptions {
  settingsPath: string;
}

function createDefaultSettings(): AppSettings {
  return {
    version: 1,
    theme: "light",
    lastWorkspacePath: null,
    recentWorkspaces: []
  };
}

function isValidTheme(theme: unknown): theme is ThemeMode {
  return theme === "light" || theme === "dark" || theme === "sepia";
}

function isValidMode(mode: unknown): mode is WorkspaceMode {
  return mode === "vault" || mode === "single-book";
}

function sanitizeRecentEntries(raw: unknown): RecentWorkspaceEntry[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: RecentWorkspaceEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (
      typeof rec.path !== "string" ||
      !rec.path.trim() ||
      typeof rec.name !== "string" ||
      !rec.name.trim() ||
      !isValidMode(rec.mode) ||
      typeof rec.lastOpenedAt !== "string"
    ) {
      continue;
    }
    const cleanPath = rec.path.trim();
    if (seen.has(cleanPath)) continue;
    seen.add(cleanPath);
    out.push({
      path: cleanPath,
      name: rec.name.trim(),
      mode: rec.mode,
      lastOpenedAt: rec.lastOpenedAt
    });
    if (out.length >= MAX_RECENT_WORKSPACES) break;
  }
  return out;
}

export class AppSettingsStore {
  readonly settingsPath: string;

  constructor(options: AppSettingsStoreOptions) {
    this.settingsPath = resolve(options.settingsPath);
  }

  load(): AppSettings {
    if (!existsSync(this.settingsPath)) {
      return createDefaultSettings();
    }
    try {
      const parsed = JSON.parse(readFileSync(this.settingsPath, "utf8")) as Record<string, unknown>;
      if (!parsed || typeof parsed !== "object") {
        return createDefaultSettings();
      }
      return {
        version: 1,
        theme: isValidTheme(parsed.theme) ? parsed.theme : "light",
        lastWorkspacePath:
          typeof parsed.lastWorkspacePath === "string" && parsed.lastWorkspacePath.trim()
            ? parsed.lastWorkspacePath.trim()
            : null,
        recentWorkspaces: sanitizeRecentEntries(parsed.recentWorkspaces)
      };
    } catch {
      return createDefaultSettings();
    }
  }

  save(next: AppSettings): AppSettings {
    const normalized: AppSettings = {
      version: 1,
      theme: isValidTheme(next.theme) ? next.theme : "light",
      lastWorkspacePath:
        typeof next.lastWorkspacePath === "string" && next.lastWorkspacePath.trim()
          ? next.lastWorkspacePath.trim()
          : null,
      recentWorkspaces: sanitizeRecentEntries(next.recentWorkspaces)
    };
    const parent = dirname(this.settingsPath);
    mkdirSync(parent, { recursive: true });
    const tmpPath = `${this.settingsPath}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tmpPath, `${JSON.stringify(normalized, null, 2)}\n`, {
        encoding: "utf8",
        flag: "wx"
      });
      renameSync(tmpPath, this.settingsPath);
    } finally {
      try {
        rmSync(tmpPath, { force: true });
      } catch {
        // ignore cleanup failure
      }
    }
    return normalized;
  }

  setTheme(theme: ThemeMode): AppSettings {
    const current = this.load();
    return this.save({ ...current, theme });
  }

  recordRecentWorkspace(entry: { path: string; name: string; mode: WorkspaceMode }): AppSettings {
    const current = this.load();
    const nowIso = new Date().toISOString();
    const filtered = current.recentWorkspaces.filter((item) => item.path !== entry.path);
    const updated: RecentWorkspaceEntry[] = [
      { path: entry.path, name: entry.name, mode: entry.mode, lastOpenedAt: nowIso },
      ...filtered
    ].slice(0, MAX_RECENT_WORKSPACES);

    return this.save({
      ...current,
      lastWorkspacePath: entry.path,
      recentWorkspaces: updated
    });
  }

  removeRecentWorkspace(targetPath: string): AppSettings {
    const current = this.load();
    return this.save({
      ...current,
      lastWorkspacePath: current.lastWorkspacePath === targetPath ? null : current.lastWorkspacePath,
      recentWorkspaces: current.recentWorkspaces.filter((item) => item.path !== targetPath)
    });
  }

  setLastWorkspacePath(targetPath: string | null): AppSettings {
    const current = this.load();
    return this.save({
      ...current,
      lastWorkspacePath: targetPath
    });
  }
}

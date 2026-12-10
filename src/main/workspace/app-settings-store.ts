import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import {
  getDefaultModelForProvider,
  normalizeAcpToolPermissionMode,
  type AiChannelSlot,
  type AiChannelTarget,
  type AppSettings,
  type CustomCliConfig,
  type RecentWorkspaceEntry,
  type ThemeMode,
  type WorkspaceMode
} from "../../shared/types";
import {
  assertValidHttpsUpdateUrl,
  normalizeUpdateChannelMode
} from "../updater/update-source-resolver";
import { atomicWriteJson } from "../utils/atomic-fs";
import { sanitizeCustomClis } from "./settings-migration";
import {
  buildUpdatedChannelTargetSettings,
  createDefaultSettings,
  CURRENT_SETTINGS_SCHEMA_VERSION,
  normalizeAppSettingsObject
} from "./settings-normalizer";

export { CURRENT_SETTINGS_SCHEMA_VERSION };

const MAX_RECENT_WORKSPACES = 10;

export interface AppSettingsStoreOptions {
  settingsPath: string;
}

export class AppSettingsStore {
  readonly settingsPath: string;
  private cachedSettings: { mtimeMs: number; size: number; ino: number; value: AppSettings } | null =
    null;

  constructor(options: AppSettingsStoreOptions) {
    this.settingsPath = resolve(options.settingsPath);
  }

  load(): AppSettings {
    if (!existsSync(this.settingsPath)) {
      this.cachedSettings = null;
      return createDefaultSettings();
    }
    try {
      const st = statSync(this.settingsPath);
      if (
        this.cachedSettings &&
        this.cachedSettings.mtimeMs === st.mtimeMs &&
        this.cachedSettings.size === st.size &&
        this.cachedSettings.ino === st.ino
      ) {
        return structuredClone(this.cachedSettings.value);
      }
      const parsed = JSON.parse(readFileSync(this.settingsPath, "utf8")) as Record<string, unknown>;
      if (!parsed || typeof parsed !== "object") {
        this.cachedSettings = null;
        return createDefaultSettings();
      }
      const rawSchemaVersion =
        typeof parsed.settingsSchemaVersion === "number" && Number.isFinite(parsed.settingsSchemaVersion)
          ? Math.floor(parsed.settingsSchemaVersion)
          : 1;
      const normalized = normalizeAppSettingsObject(parsed, true);
      if (rawSchemaVersion < CURRENT_SETTINGS_SCHEMA_VERSION) {
        try {
          return this.save(normalized);
        } catch {
          // Ignore disk persistence error on read-only storage; keep migrated values in memory.
        }
      }
      this.cachedSettings = {
        mtimeMs: st.mtimeMs,
        size: st.size,
        ino: st.ino,
        value: structuredClone(normalized)
      };
      return normalized;
    } catch {
      this.cachedSettings = null;
      return createDefaultSettings();
    }
  }

  save(next: AppSettings): AppSettings {
    const normalized = normalizeAppSettingsObject(next as unknown as Record<string, unknown>, false);
    atomicWriteJson(this.settingsPath, normalized);
    try {
      const st = statSync(this.settingsPath);
      this.cachedSettings = {
        mtimeMs: st.mtimeMs,
        size: st.size,
        ino: st.ino,
        value: structuredClone(normalized)
      };
    } catch {
      this.cachedSettings = null;
    }
    return normalized;
  }

  update(patch: Partial<AppSettings>): AppSettings {
    const current = this.load();
    const nextPatch: Partial<AppSettings> = { ...patch };
    if (typeof patch.customUpdateBaseUrl === "string") {
      nextPatch.customUpdateBaseUrl = assertValidHttpsUpdateUrl(
        patch.customUpdateBaseUrl,
        "自有官网更新源",
        false
      );
    }
    if (typeof patch.customMirrorPrefix === "string") {
      nextPatch.customMirrorPrefix = assertValidHttpsUpdateUrl(
        patch.customMirrorPrefix,
        "自定义镜像前缀",
        true
      );
    }
    if (patch.updateChannelMode !== undefined) {
      nextPatch.updateChannelMode = normalizeUpdateChannelMode(patch.updateChannelMode);
    }
    if (patch.acpToolPermissionMode !== undefined) {
      nextPatch.acpToolPermissionMode = normalizeAcpToolPermissionMode(patch.acpToolPermissionMode);
    }
    return this.save({
      ...current,
      ...nextPatch,
      providerConfigs: patch.providerConfigs
        ? { ...current.providerConfigs, ...patch.providerConfigs }
        : current.providerConfigs,
      assistantModelByChannel: patch.assistantModelByChannel
        ? { ...current.assistantModelByChannel, ...patch.assistantModelByChannel }
        : current.assistantModelByChannel,
      expansionModelByChannel: patch.expansionModelByChannel
        ? { ...current.expansionModelByChannel, ...patch.expansionModelByChannel }
        : current.expansionModelByChannel
    });
  }

  setChannelTarget(slot: AiChannelSlot, rawTarget: AiChannelTarget): AppSettings {
    return this.save(buildUpdatedChannelTargetSettings(this.load(), slot, rawTarget));
  }

  saveCustomCli(config: CustomCliConfig): AppSettings {
    const current = this.load();
    const list = [...(current.customClis ?? [])];
    const sanitizedList = sanitizeCustomClis([config]);
    if (sanitizedList.length === 0) {
      throw new Error("自定义 CLI 配置无效：请检查唯一 ID（仅小写字母/数字/-/_）、名称与可执行命令。");
    }
    const clean = sanitizedList[0];
    const idx = list.findIndex((c) => c.id === clean.id);
    if (idx >= 0) list[idx] = clean;
    else list.push(clean);
    return this.save({ ...current, customClis: list });
  }

  deleteCustomCli(cliId: string): AppSettings {
    const current = this.load();
    const cleanId = cliId.trim();
    const nextClis = (current.customClis ?? []).filter((c) => c.id !== cleanId);
    const fallbackTarget: AiChannelTarget = {
      kind: "builtin-pi",
      providerId: current.activeProviderId,
      modelId:
        current.providerConfigs[current.activeProviderId]?.model ||
        getDefaultModelForProvider(current.activeProviderId)
    };
    const nextAssistant =
      current.assistantTarget?.kind === "external-cli" &&
      current.assistantTarget.cliInstanceId === cleanId
        ? fallbackTarget
        : current.assistantTarget;
    const nextExpansion =
      current.expansionTarget?.kind === "external-cli" &&
      current.expansionTarget.cliInstanceId === cleanId
        ? fallbackTarget
        : current.expansionTarget;
    return this.save({
      ...current,
      customClis: nextClis,
      assistantTarget: nextAssistant,
      expansionTarget: nextExpansion
    });
  }

  setTheme(theme: ThemeMode): AppSettings {
    return this.update({ theme });
  }

  recordRecentWorkspace(entry: { path: string; name: string; mode: WorkspaceMode }): AppSettings {
    const current = this.load();
    const nowIso = new Date().toISOString();
    const key = process.platform === "win32" ? entry.path.toLowerCase() : entry.path;
    const filtered = current.recentWorkspaces.filter(
      (item) => (process.platform === "win32" ? item.path.toLowerCase() : item.path) !== key
    );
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
    const key = process.platform === "win32" ? targetPath.toLowerCase() : targetPath;
    const lastKey = current.lastWorkspacePath
      ? process.platform === "win32"
        ? current.lastWorkspacePath.toLowerCase()
        : current.lastWorkspacePath
      : null;
    return this.save({
      ...current,
      lastWorkspacePath: lastKey === key ? null : current.lastWorkspacePath,
      recentWorkspaces: current.recentWorkspaces.filter(
        (item) => (process.platform === "win32" ? item.path.toLowerCase() : item.path) !== key
      )
    });
  }

  setLastWorkspacePath(targetPath: string | null): AppSettings {
    return this.update({ lastWorkspacePath: targetPath });
  }

  addStandaloneBookPath(bookRoot: string): AppSettings {
    const clean = bookRoot.trim();
    if (!clean) return this.load();
    const current = this.load();
    const key = process.platform === "win32" ? clean.toLowerCase() : clean;
    const filtered = (current.standaloneBookPaths ?? []).filter(
      (p) => (process.platform === "win32" ? p.toLowerCase() : p) !== key
    );
    return this.save({
      ...current,
      standaloneBookPaths: [clean, ...filtered]
    });
  }

  removeStandaloneBookPath(bookRoot: string): AppSettings {
    const clean = bookRoot.trim();
    const current = this.load();
    if (!clean) return current;
    const key = process.platform === "win32" ? clean.toLowerCase() : clean;
    return this.save({
      ...current,
      standaloneBookPaths: (current.standaloneBookPaths ?? []).filter(
        (p) => (process.platform === "win32" ? p.toLowerCase() : p) !== key
      )
    });
  }
}

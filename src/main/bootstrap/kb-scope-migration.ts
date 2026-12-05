import { existsSync } from "node:fs";
import type { AppSettings } from "../../shared/types";
import { detectWorkspaceMode, listWorkspaceBooks } from "../book/workspace-scope";
import type { KbConnectorStore } from "../reference/kb-connector-store";
import type { KnowledgeBaseStore } from "../reference/kb-mount-manager";
import { canonicalizePath } from "../utils/path-utils";
import type { AppSettingsStore } from "../workspace/app-settings-store";
import { listBookshelfBookRoots } from "../workspace/bookshelf-catalog";

/**
 * One-time v0.7.0 per-store KB scope migration: preserves active legacy global mounts/connectors
 * for existing bookshelf & recent workspace books while decoupling global defaults for future books.
 */
export function runStartupKbScopeMigration(params: {
  initialSettings: AppSettings;
  settingsStore: AppSettingsStore;
  kbStore: KnowledgeBaseStore | null;
  kbConnectorStore: KbConnectorStore | null;
}): void {
  const { initialSettings, settingsStore, kbStore, kbConnectorStore } = params;
  const mountsAlreadyMigrated =
    initialSettings.kbMountsScopeMigrated ?? initialSettings.kbBookScopeMigrated === true;
  const connectorsAlreadyMigrated =
    initialSettings.kbConnectorsScopeMigrated ?? initialSettings.kbBookScopeMigrated === true;
  const needsMountsMigration = !mountsAlreadyMigrated && Boolean(kbStore);
  const needsConnectorsMigration = !connectorsAlreadyMigrated && Boolean(kbConnectorStore);

  if (!needsMountsMigration && !needsConnectorsMigration) return;

  try {
    const knownBookRoots = new Set<string>();
    const collectBooksFromWorkspace = (rawPath: string | null | undefined) => {
      if (!rawPath || !existsSync(rawPath)) return;
      try {
        const canon = canonicalizePath(rawPath);
        const mode = detectWorkspaceMode(canon);
        if (mode === "single-book") {
          knownBookRoots.add(canon);
        } else {
          for (const book of listWorkspaceBooks(canon).books) {
            knownBookRoots.add(canonicalizePath(book.bookRoot));
          }
        }
      } catch {
        // ignore inaccessible workspace during startup migration
      }
    };

    for (const entry of listBookshelfBookRoots(settingsStore).books) {
      knownBookRoots.add(canonicalizePath(entry.bookRoot));
    }
    collectBooksFromWorkspace(initialSettings.lastWorkspacePath);
    for (const recent of initialSettings.recentWorkspaces) {
      collectBooksFromWorkspace(recent.path);
    }

    const roots = Array.from(knownBookRoots);
    let nextMountsMigrated = mountsAlreadyMigrated;
    let nextConnectorsMigrated = connectorsAlreadyMigrated;

    if (needsMountsMigration && kbStore) {
      try {
        kbStore.migrateLegacyGlobalDefaultsToBooks(roots);
        nextMountsMigrated = true;
      } catch (err) {
        console.error("[NovelStudio] KB mounts scope migration failed:", err);
      }
    }
    if (needsConnectorsMigration && kbConnectorStore) {
      try {
        kbConnectorStore.migrateLegacyGlobalDefaultsToBooks(roots);
        nextConnectorsMigrated = true;
      } catch (err) {
        console.error("[NovelStudio] KB connectors scope migration failed:", err);
      }
    }

    const migrationPatch: Partial<AppSettings> = {};
    if (nextMountsMigrated && !initialSettings.kbMountsScopeMigrated) {
      migrationPatch.kbMountsScopeMigrated = true;
    }
    if (nextConnectorsMigrated && !initialSettings.kbConnectorsScopeMigrated) {
      migrationPatch.kbConnectorsScopeMigrated = true;
    }
    if (nextMountsMigrated && nextConnectorsMigrated && !initialSettings.kbBookScopeMigrated) {
      migrationPatch.kbBookScopeMigrated = true;
    }
    if (Object.keys(migrationPatch).length > 0) {
      settingsStore.update(migrationPatch);
    }
  } catch (err) {
    console.error("[NovelStudio] KB scope migration failed:", err);
  }
}

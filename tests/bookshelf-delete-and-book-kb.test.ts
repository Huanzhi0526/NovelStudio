import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  NEW_BOOK_PRESET_SUBFOLDERS,
  scaffoldBookFolder
} from "../src/main/book/workspace-scope";
import { KbConnectorStore } from "../src/main/reference/kb-connector-store";
import { KnowledgeBaseStore } from "../src/main/reference/kb-mount-manager";
import { AppSettingsStore } from "../src/main/workspace/app-settings-store";
import {
  createBookshelfBook,
  deleteBook,
  importLocalBookFolder,
  listBookshelfCatalog,
  setPrimaryVaultFolder
} from "../src/main/workspace/bookshelf-catalog";

const tempDirs: string[] = [];

function makeTempDir(prefix = "ns-m3-v07-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("v0.7.0 M3: bookshelf trash delete, per-book KB mount defaults/migration & character subdirs", () => {
  it("scaffolds 人物/主要人物 and 人物/次要人物 instead of 主角/配角", () => {
    expect(NEW_BOOK_PRESET_SUBFOLDERS).toContain("人物/主要人物");
    expect(NEW_BOOK_PRESET_SUBFOLDERS).toContain("人物/次要人物");
    expect(NEW_BOOK_PRESET_SUBFOLDERS).not.toContain("人物/主角");
    expect(NEW_BOOK_PRESET_SUBFOLDERS).not.toContain("人物/配角");

    const root = makeTempDir();
    const bookDir = join(root, "新书测试");
    const res = scaffoldBookFolder(bookDir, "新书测试", { includePresetSubfolders: true });
    expect(res.scaffolded).toBe(true);
    expect(existsSync(join(res.bookRoot, "人物", "主要人物"))).toBe(true);
    expect(existsSync(join(res.bookRoot, "人物", "次要人物"))).toBe(true);
    expect(existsSync(join(res.bookRoot, "人物", "主角"))).toBe(false);
    expect(existsSync(join(res.bookRoot, "人物", "配角"))).toBe(false);
  });

  it("trashes registered primary-vault & standalone books safely and blocks vault root, unregistered & symlink targets", async () => {
    const root = makeTempDir();
    const vaultDir = join(root, "主书库");
    const standaloneBook = join(root, "独立单书");
    const unregisteredDir = join(root, "未登记普通目录");
    const outsideTarget = join(root, "外部真实目录");
    const trashBinDir = join(root, "mock-trash");

    mkdirSync(vaultDir, { recursive: true });
    mkdirSync(join(standaloneBook, "正文"), { recursive: true });
    writeFileSync(join(standaloneBook, "正文", "第01章.md"), "独立单书内容。", "utf8");
    mkdirSync(unregisteredDir, { recursive: true });
    mkdirSync(join(outsideTarget, "正文"), { recursive: true });
    mkdirSync(trashBinDir, { recursive: true });

    const settingsStore = new AppSettingsStore({ settingsPath: join(root, "settings.json") });
    setPrimaryVaultFolder(settingsStore, vaultDir);
    const createdVaultBook = createBookshelfBook(settingsStore, { title: "雾海星图" });
    importLocalBookFolder(settingsStore, standaloneBook);
    settingsStore.setLastWorkspacePath(realpathSync(standaloneBook));

    const trashedPaths: string[] = [];
    const mockTrash = async (targetPath: string) => {
      trashedPaths.push(targetPath);
      rmSync(targetPath, { recursive: true, force: true });
    };

    // 1. Refuse deleting primary vault root itself
    await expect(deleteBook(settingsStore, vaultDir, mockTrash)).rejects.toThrow(
      /FORBIDDEN_BOOK_DELETE|主书库根目录/
    );
    expect(trashedPaths).toEqual([]);
    expect(existsSync(vaultDir)).toBe(true);

    // 2. Refuse deleting unregistered directory & nested subfolder inside a book
    await expect(deleteBook(settingsStore, unregisteredDir, mockTrash)).rejects.toThrow(
      /BOOK_NOT_FOUND|未在当前书架中注册/
    );
    await expect(
      deleteBook(settingsStore, join(createdVaultBook.bookRoot, "正文"), mockTrash)
    ).rejects.toThrow(/BOOK_NOT_FOUND|未在当前书架中注册/);
    expect(trashedPaths).toEqual([]);

    // 3. Refuse symlink pointing to a registered book or outside directory
    const symlinkToVaultBook = join(root, "evil-book-link");
    symlinkSync(createdVaultBook.bookRoot, symlinkToVaultBook);
    await expect(deleteBook(settingsStore, symlinkToVaultBook, mockTrash)).rejects.toThrow(
      /SYMLINK_FORBIDDEN|符号链接/
    );
    const symlinkInVault = join(vaultDir, "外链假书");
    symlinkSync(outsideTarget, symlinkInVault);
    await expect(deleteBook(settingsStore, symlinkInVault, mockTrash)).rejects.toThrow(
      /SYMLINK_FORBIDDEN|符号链接/
    );
    expect(trashedPaths).toEqual([]);

    // 4. Never fall back to rmSync when trashItem fails
    await expect(
      deleteBook(settingsStore, createdVaultBook.bookRoot, async () => {
        throw new Error("Trash service unavailable");
      })
    ).rejects.toThrow("Trash service unavailable");
    expect(existsSync(createdVaultBook.bookRoot)).toBe(true);

    // 5. Successfully trash primary-vault book
    const delVaultRes = await deleteBook(settingsStore, createdVaultBook.bookRoot, mockTrash);
    expect(delVaultRes.deleted).toBe(true);
    expect(delVaultRes.trashedPath).toBe(createdVaultBook.bookRoot);
    expect(trashedPaths[0]).toBe(createdVaultBook.bookRoot);
    expect(existsSync(createdVaultBook.bookRoot)).toBe(false);
    expect(delVaultRes.catalog.books.some((b) => b.bookRoot === createdVaultBook.bookRoot)).toBe(
      false
    );

    // 6. Successfully trash standalone book and clean up standaloneBookPaths / recentWorkspaces
    const delStandaloneRes = await deleteBook(settingsStore, standaloneBook, mockTrash);
    expect(delStandaloneRes.deleted).toBe(true);
    expect(trashedPaths).toHaveLength(2);
    expect(existsSync(standaloneBook)).toBe(false);
    expect(delStandaloneRes.catalog.books).toHaveLength(0);
    const loadedSettings = settingsStore.load();
    expect(loadedSettings.standaloneBookPaths ?? []).toEqual([]);
    expect(loadedSettings.lastWorkspacePath).toBeNull();
    expect(
      listBookshelfCatalog(settingsStore).books.some((b) => b.title === "独立单书")
    ).toBe(false);
  });

  it("defaults new KB mounts & connectors to enabledByDefault=false, isolates enableForBook, and idempotently migrates legacy globals", async () => {
    const root = makeTempDir();
    const kbLegacy = join(root, "kb-legacy");
    const kbNew = join(root, "kb-new");
    const kbExternal = join(root, "kb-ext");
    const bookA = join(root, "BookA");
    const bookB = join(root, "BookB");
    const bookC = join(root, "BookC");

    for (const dir of [kbLegacy, kbNew, kbExternal, bookA, bookB, bookC]) {
      mkdirSync(dir, { recursive: true });
    }
    writeFileSync(join(kbLegacy, "legacy.md"), "# 通用技法\n老库内容。", "utf8");
    writeFileSync(join(kbNew, "sci.md"), "# 科幻资料\n仅A书可见。", "utf8");
    writeFileSync(join(kbExternal, "ext.md"), "# 外部目录\n外部设定。", "utf8");

    const kbStore = new KnowledgeBaseStore({
      dbPath: join(root, "kb.sqlite"),
      enableWatch: false
    });
    const connectorStore = new KbConnectorStore({ userDataDir: join(root, "userData") });

    try {
      // 1. Default enabledByDefault is false for both stores
      const defaultMount = await kbStore.addMount({ rootPath: kbNew, name: "新参考库" });
      expect(defaultMount.enabledByDefault).toBe(false);
      expect(kbStore.listMounts(bookA).find((m) => m.id === defaultMount.id)?.effectiveEnabled).toBe(
        false
      );
      expect(kbStore.listMounts(bookB).find((m) => m.id === defaultMount.id)?.effectiveEnabled).toBe(
        false
      );

      const defaultConn = connectorStore.addConnector({
        kind: "local-data",
        name: "默认连接器",
        rootPath: kbExternal
      });
      expect(defaultConn.enabledByDefault).toBe(false);
      expect(connectorStore.getEnabledConnectorForBook(defaultConn.id, bookA)).toBeNull();
      expect(connectorStore.getEnabledConnectorForBook(defaultConn.id, bookB)).toBeNull();

      // 2. enableForBookKey / enableForBook enables ONLY the current book without polluting others
      const scopedMount = await kbStore.addMount(
        { rootPath: kbNew, name: "新参考库" },
        { syncNow: true, bookKey: bookA, enableForBookKey: bookA }
      );
      expect(scopedMount.enabledByDefault).toBe(false);
      expect(scopedMount.effectiveEnabled).toBe(true);
      expect(kbStore.listMounts(bookB).find((m) => m.id === scopedMount.id)?.effectiveEnabled).toBe(
        false
      );
      expect(kbStore.search("仅A书可见", { bookKey: bookA }).hits).toHaveLength(1);
      expect(kbStore.search("仅A书可见", { bookKey: bookB }).hits).toHaveLength(0);

      const scopedConn = connectorStore.addConnector(
        {
          kind: "local-data",
          name: "A书直连库",
          rootPath: kbExternal
        },
        { bookKey: bookA, enableForBook: true }
      );
      expect(scopedConn.enabledByDefault).toBe(false);
      expect(scopedConn.effectiveEnabled).toBe(true);
      expect(connectorStore.getEnabledConnectorForBook(scopedConn.id, bookA)?.id).toBe(
        scopedConn.id
      );
      expect(connectorStore.getEnabledConnectorForBook(scopedConn.id, bookB)).toBeNull();

      // 3. Legacy v0.6 migration: legacy enabledByDefault=true becomes explicit per-book bindings for existing books
      const legacyMount = await kbStore.addMount({
        rootPath: kbLegacy,
        name: "老全局参考库",
        enabledByDefault: true
      });
      // BookB explicitly opted out in v0.6 -> must stay false after migration
      kbStore.updateMountScope({ mountId: legacyMount.id, bookKey: bookB, bookEnabled: false });

      const legacyConn = connectorStore.addConnector({
        kind: "local-data",
        name: "老全局连接器",
        rootPath: kbExternal,
        enabledByDefault: true
      });
      connectorStore.updateConnectorScope({ id: legacyConn.id, bookKey: bookB, bookEnabled: false });

      expect(kbStore.migrateLegacyGlobalDefaultsToBooks([bookA, bookB])).toBe(1);
      expect(connectorStore.migrateLegacyGlobalDefaultsToBooks([bookA, bookB])).toBe(1);

      // Idempotent on repeated calls
      expect(kbStore.migrateLegacyGlobalDefaultsToBooks([bookA, bookB, bookC])).toBe(0);
      expect(connectorStore.migrateLegacyGlobalDefaultsToBooks([bookA, bookB, bookC])).toBe(0);

      // Existing BookA retained access, BookB retained explicit opt-out, future BookC is clean (false)
      const afterMountA = kbStore.listMounts(bookA).find((m) => m.id === legacyMount.id)!;
      const afterMountB = kbStore.listMounts(bookB).find((m) => m.id === legacyMount.id)!;
      const afterMountC = kbStore.listMounts(bookC).find((m) => m.id === legacyMount.id)!;
      expect(afterMountA.enabledByDefault).toBe(false);
      expect(afterMountA.effectiveEnabled).toBe(true);
      expect(afterMountB.effectiveEnabled).toBe(false);
      expect(afterMountC.effectiveEnabled).toBe(false);

      expect(connectorStore.getEnabledConnectorForBook(legacyConn.id, bookA)?.id).toBe(
        legacyConn.id
      );
      expect(connectorStore.getEnabledConnectorForBook(legacyConn.id, bookB)).toBeNull();
      expect(connectorStore.getEnabledConnectorForBook(legacyConn.id, bookC)).toBeNull();

      // 4. cleanupBookScope removes deleted book entries cleanly
      expect(kbStore.cleanupBookScope(bookA)).toBeGreaterThanOrEqual(2);
      expect(connectorStore.cleanupBookScope(bookA)).toBeGreaterThanOrEqual(2);
      expect(kbStore.listMounts(bookA).every((m) => m.currentBookOverride === null)).toBe(true);
      expect(connectorStore.listConnectors(bookA).every((c) => c.currentBookOverride === null)).toBe(
        true
      );
    } finally {
      await kbStore.dispose();
    }
  });
});

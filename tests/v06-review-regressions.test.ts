import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  importLegacyCanvasFilesIntoBoard,
  MAX_CANVAS_FILE_BYTES,
  MAX_CANVAS_NODES_PER_FILE
} from "../src/main/book/board-migration";
import { createEmptyBoard } from "../src/main/book/book-config-schema";
import { buildBookIndex } from "../src/main/book/book-index";
import { buildBookEntityGraph } from "../src/main/book/entity-graph";
import { VaultBookAdapter } from "../src/main/book/vault-book-adapter";
import { AppSettingsStore } from "../src/main/workspace/app-settings-store";
import {
  listBookshelfCatalog,
  setBookCoverPreset,
  setPrimaryVaultFolder
} from "../src/main/workspace/bookshelf-catalog";
import { DraftRecoveryStore } from "../src/main/workspace/draft-recovery-store";
import { WorkspaceSessionStore } from "../src/main/workspace/workspace-session-store";
import {
  normalizeBookCacheKey,
  useEditorPrefsStore
} from "../src/renderer/stores/editor-prefs-store";
import { useWorkspaceStore } from "../src/renderer/stores/workspace-store";
import {
  compileEntityMatcher,
  findFirstEntityOccurrencesInText
} from "../src/shared/entity-matcher";
import { findAllExpansionMatches } from "../src/shared/expansion-selection";
import type {
  BookCardCollection,
  EntityDictionaryItem,
  WorkspaceSnapshot
} from "../src/shared/types";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFile(filePath: string, content: string): void {
  mkdirSync(join(filePath, ".."), { recursive: true });
  writeFileSync(filePath, content, "utf8");
}

function makeBookSnapshot(workspaceRoot: string, title: string): WorkspaceSnapshot {
  return {
    workspaceRoot,
    workspaceName: title,
    mode: "single-book",
    books: [
      {
        id: ".",
        title,
        bookRoot: workspaceRoot,
        workspaceMode: "single-book"
      }
    ],
    tree: [
      {
        id: "正文",
        name: "正文",
        relPath: "正文",
        kind: "folder",
        children: [
          {
            id: "正文/第01章.md",
            name: "第01章.md",
            relPath: "正文/第01章.md",
            kind: "file",
            extension: ".md"
          }
        ]
      }
    ]
  };
}

afterEach(async () => {
  const win = (globalThis as Record<string, unknown>).window;
  if (win) {
    try {
      await useWorkspaceStore.getState().closeWorkspace();
    } catch {
      // ignore cleanup failures
    }
    delete (globalThis as Record<string, unknown>).window;
  }
  useEditorPrefsStore.getState().clearBookCaches();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("v0.6.0 Stage 2 Review Regressions (P0–P3)", () => {
  it("P0: blocks edits during transition commit window, aborts dirty switch when autosave is off, and pins workspaceRoot on file.rename", async () => {
    const snapA = makeBookSnapshot("/book-a", "作品甲");
    const snapB = makeBookSnapshot("/book-b", "作品乙");
    const openedTargets: Array<string | undefined> = [];
    const renameCalls: Array<{ relPath: string; newName: string; workspaceRoot?: string }> = [];
    let deferNextSessionSave = false;
    let notifySessionSaveEntered!: () => void;
    const sessionSaveEntered = new Promise<void>((resolve) => {
      notifySessionSaveEntered = resolve;
    });
    const sessionSaveReleaseRef: { fn: (() => void) | null } = { fn: null };

    (globalThis as Record<string, unknown>).window = {
      novelApi: {
        workspace: {
          getSettings: () =>
            Promise.resolve({
              ok: true,
              data: {
                version: 1,
                settingsSchemaVersion: 2,
                theme: "cornflower",
                autoSaveEnabled: false,
                lastWorkspacePath: "/book-a",
                recentWorkspaces: [],
                activeProviderId: "deepseek",
                providerConfigs: {},
                activeHarnessId: "auto",
                webSearchEnabled: true
              }
            }),
          open: (target?: string) => {
            openedTargets.push(target);
            return Promise.resolve({
              ok: true,
              data: target === "/book-b" ? snapB : snapA
            });
          },
          close: () => Promise.resolve({ ok: true, data: null })
        },
        session: {
          load: () => Promise.resolve({ ok: true, data: null }),
          save: () => {
            if (deferNextSessionSave) {
              deferNextSessionSave = false;
              notifySessionSaveEntered();
              return new Promise((resolve) => {
                sessionSaveReleaseRef.fn = () => resolve({ ok: true, data: null });
              });
            }
            return Promise.resolve({ ok: true, data: null });
          }
        },
        drafts: {
          listForWorkspace: () => Promise.resolve({ ok: true, data: [] }),
          clear: () => Promise.resolve({ ok: true, data: null })
        },
        file: {
          read: (relPath: string, wsRoot?: string) =>
            Promise.resolve({
              ok: true,
              data: {
                relPath,
                name: "第01章.md",
                extension: ".md",
                content: wsRoot === "/book-b" ? "乙正文" : "甲正文",
                contentHash: wsRoot === "/book-b" ? "hb" : "ha",
                workspaceRoot: wsRoot ?? "/book-a",
                mtimeMs: 1,
                size: 10
              }
            }),
          rename: (payload: { relPath: string; newName: string; workspaceRoot?: string }) => {
            renameCalls.push(payload);
            return Promise.resolve({
              ok: true,
              data: {
                oldRelPath: payload.relPath,
                newRelPath: `正文/${payload.newName}`,
                snapshot: snapA
              }
            });
          },
          write: () =>
            Promise.resolve({
              ok: true,
              data: { relPath: "正文/第01章.md", contentHash: "h2", mtimeMs: 2, size: 12 }
            })
        },
        book: {
          getIndex: () => Promise.resolve({ ok: false, error: "skip" }),
          getWritingStats: () => Promise.resolve({ ok: false, error: "skip" })
        }
      }
    };

    // Open Book A cleanly
    const openAPromise = useWorkspaceStore.getState().openWorkspace("/book-a");
    // Initial openWorkspace has no snapshot yet so session.save is skipped
    await openAPromise;
    await useWorkspaceStore.getState().openFile("正文/第01章.md");

    // Rename pins active workspaceRoot
    await useWorkspaceStore.getState().renameEntry("正文/第01章.md", "第01章_新标题.md");
    expect(renameCalls).toHaveLength(1);
    expect(renameCalls[0].workspaceRoot).toBe("/book-a");

    // Reload file cleanly, start switching to Book B while session.save is pending
    useWorkspaceStore.setState((s) => ({
      openBookTabs: [
        { bookRoot: "/book-a", title: "作品甲" },
        { bookRoot: "/book-b", title: "作品乙" }
      ],
      openFiles: {
        ...s.openFiles,
        "正文/第01章_新标题.md": {
          relPath: "正文/第01章_新标题.md",
          name: "第01章_新标题.md",
          extension: ".md",
          content: "甲正文",
          savedContent: "甲正文",
          contentHash: "ha",
          dirty: false,
          loading: false,
          saving: false
        }
      }
    }));

    deferNextSessionSave = true;
    const switchPromise = useWorkspaceStore.getState().switchBookTab("/book-b");
    await sessionSaveEntered;
    // Attempt to type during commit window must be rejected so no edits are silently dropped
    useWorkspaceStore
      .getState()
      .updateFileContent("正文/第01章_新标题.md", "在切换窗口中敲入的文字");
    expect(useWorkspaceStore.getState().openFiles["正文/第01章_新标题.md"]?.content).toBe("甲正文");

    sessionSaveReleaseRef.fn?.();
    const switched = await switchPromise;
    expect(switched).toBe(true);
    expect(useWorkspaceStore.getState().snapshot?.workspaceRoot).toBe("/book-b");
    expect(openedTargets).toEqual(["/book-a", "/book-b"]);

    // Now make Book B dirty with autoSaveEnabled: false -> switch back to Book A must prompt & NOT open Book A
    await useWorkspaceStore.getState().openFile("正文/第01章.md");
    useWorkspaceStore.getState().updateFileContent("正文/第01章.md", "乙未保存内容");
    const blockedSwitch = await useWorkspaceStore.getState().switchBookTab("/book-a");
    expect(blockedSwitch).toBe(false);
    expect(useWorkspaceStore.getState().unsavedModal?.action).toEqual({
      kind: "switch-book-tab",
      bookRoot: "/book-a"
    });
    expect(useWorkspaceStore.getState().snapshot?.workspaceRoot).toBe("/book-b");
    expect(useWorkspaceStore.getState().openFiles["正文/第01章.md"]?.content).toBe("乙未保存内容");
    expect(openedTargets).toEqual(["/book-a", "/book-b"]);
  });

  it("P1: setBookCoverPreset strictly validates preset IDs and commits book.json before removing custom cover", () => {
    const bookDir = createTempDir("ns-cover-preset-");
    mkdirSync(join(bookDir, "正文"), { recursive: true });
    const customCover = join(bookDir, ".novel-studio", "cover.png");
    writeFile(customCover, "fake-png-bytes");

    expect(() => setBookCoverPreset(bookDir, "non-existent-preset")).toThrow();
    expect(existsSync(customCover)).toBe(true);

    setBookCoverPreset(bookDir, "poster-05");
    expect(existsSync(customCover)).toBe(false);
    const meta = JSON.parse(
      readFileSync(join(bookDir, ".novel-studio", "book.json"), "utf8")
    ) as { coverPresetId?: string };
    expect(meta.coverPresetId).toBe("poster-05");
  });

  it("P1: migrates legacy multi-book vault drafts & session to single-book root without disturbing sibling books", () => {
    const base = createTempDir("ns-vault-migrate-");
    const vaultRoot = join(base, "我的总书库");
    const bookARoot = join(vaultRoot, "青萍录");
    const bookBRoot = join(vaultRoot, "沧海赋");
    writeFile(join(bookARoot, "正文/第01章.md"), "磁盘原文A");
    writeFile(join(bookBRoot, "正文/第01章.md"), "磁盘原文B");

    const draftStore = new DraftRecoveryStore({ storageDir: join(base, "drafts") });
    draftStore.saveDraft({
      workspaceRoot: vaultRoot,
      relPath: "青萍录/正文/第01章.md",
      content: "未保存草稿A",
      baseContentHash: "hash-a"
    });
    draftStore.saveDraft({
      workspaceRoot: vaultRoot,
      relPath: "沧海赋/正文/第01章.md",
      content: "未保存草稿B",
      baseContentHash: "hash-b"
    });

    const migratedCount = draftStore.migrateVaultBookDraftsToBookRoot(
      vaultRoot,
      "青萍录",
      bookARoot
    );
    expect(migratedCount).toBe(1);

    const bookADrafts = draftStore.listForWorkspace(bookARoot, { pruneMatchingDisk: false });
    expect(bookADrafts).toHaveLength(1);
    expect(bookADrafts[0].relPath).toBe("正文/第01章.md");
    expect(bookADrafts[0].content).toBe("未保存草稿A");

    // Sibling book draft in vault remains untouched
    const remainingVaultDrafts = draftStore.listForWorkspace(vaultRoot, { pruneMatchingDisk: false });
    expect(remainingVaultDrafts).toHaveLength(1);
    expect(remainingVaultDrafts[0].relPath).toBe("沧海赋/正文/第01章.md");

    // Session rebase migration
    const sessionStore = new WorkspaceSessionStore({ sessionPath: join(base, "sessions.json") });
    sessionStore.saveSession({
      workspaceRoot: vaultRoot,
      activeBookId: "青萍录",
      openRelPaths: ["青萍录/正文/第01章.md", "沧海赋/正文/第01章.md"],
      activeRelPath: "青萍录/正文/第01章.md",
      viewStates: {
        "青萍录/正文/第01章.md": { anchor: 42, head: 42, scrollTop: 120 },
        "沧海赋/正文/第01章.md": { anchor: 99, head: 99, scrollTop: 300 }
      }
    });

    const migratedSession = sessionStore.migrateVaultBookSessionToBookRoot(
      vaultRoot,
      "青萍录",
      bookARoot
    );
    expect(migratedSession).not.toBeNull();
    expect(migratedSession?.activeBookId).toBe(".");
    expect(migratedSession?.openRelPaths).toEqual(["正文/第01章.md"]);
    expect(migratedSession?.activeRelPath).toBe("正文/第01章.md");
    expect(migratedSession?.viewStates["正文/第01章.md"]).toEqual({
      anchor: 42,
      head: 42,
      scrollTop: 120
    });
  });

  it("P1: enforces .canvas size/node budgets, reuses deterministic card IDs on retry with zero duplicates, and keeps readBoard non-fatal", () => {
    const bookDir = createTempDir("ns-canvas-bounded-");
    mkdirSync(join(bookDir, "正文"), { recursive: true });
    mkdirSync(join(bookDir, "白板"), { recursive: true });

    // 1. Oversized .canvas file (> MAX_CANVAS_FILE_BYTES) is skipped before parsing
    writeFile(
      join(bookDir, "白板/oversized.canvas"),
      " ".repeat(MAX_CANVAS_FILE_BYTES + 32)
    );

    // 2. Too many nodes (> MAX_CANVAS_NODES_PER_FILE) is skipped cleanly
    const manyNodes = Array.from({ length: MAX_CANVAS_NODES_PER_FILE + 1 }, (_, idx) => ({
      id: `n-${idx}`,
      type: "text",
      text: `卡片 ${idx}`,
      x: idx * 10,
      y: 0,
      width: 200,
      height: 120
    }));
    writeFile(
      join(bookDir, "白板/huge-nodes.canvas"),
      JSON.stringify({ nodes: manyNodes, edges: [] })
    );

    // 3. Valid .canvas file imports cleanly
    writeFile(
      join(bookDir, "白板/plot.canvas"),
      JSON.stringify({
        nodes: [
          { id: "n1", type: "text", text: "第一幕\n冲突开始", x: 10, y: 20, width: 220, height: 140 }
        ],
        edges: []
      })
    );

    const emptyBoard = createEmptyBoard("2026-12-03T00:00:00.000Z");
    const emptyCards: BookCardCollection = {
      version: 1,
      updatedAt: "2026-12-03T00:00:00.000Z",
      cards: []
    };

    const firstPass = importLegacyCanvasFilesIntoBoard(bookDir, emptyBoard, emptyCards);
    expect(firstPass.changed).toBe(true);
    expect(firstPass.importedPageIds).toEqual(["canvas-import:plot.canvas"]);
    expect(firstPass.newCards).toHaveLength(1);
    expect(firstPass.skippedFiles.map((s) => s.file).sort()).toEqual([
      "huge-nodes.canvas",
      "oversized.canvas"
    ]);

    // Simulate interrupted write: cards.json committed, board.json rolled back to emptyBoard
    const retryPass = importLegacyCanvasFilesIntoBoard(bookDir, emptyBoard, firstPass.cards);
    expect(retryPass.changed).toBe(true);
    expect(retryPass.newCards).toHaveLength(0);
    expect(retryPass.cards.cards).toHaveLength(1);
    expect(retryPass.board.pages.find((p) => p.id === "canvas-import:plot.canvas")?.placements[0]?.cardId).toBe(
      firstPass.newCards[0].id
    );

    // VaultBookAdapter.readBoard succeeds without failing on skipped oversized/huge canvas files
    const adapter = new VaultBookAdapter({ bookRoot: bookDir });
    const loadedBoard = adapter.readBoard();
    expect(loadedBoard.pages.some((p) => p.id === "canvas-import:plot.canvas")).toBe(true);
  });

  it("P2: persists explicit primaryVaultPath and isolates single-book editor-prefs caches by canonical bookRoot", async () => {
    const base = createTempDir("ns-vault-primary-");
    const vaultDir = join(base, "主书库");
    mkdirSync(join(vaultDir, "书一", "正文"), { recursive: true });
    mkdirSync(join(vaultDir, "书二", "正文"), { recursive: true });

    const settingsStore = new AppSettingsStore({ settingsPath: join(base, "settings.json") });
    setPrimaryVaultFolder(settingsStore, vaultDir);
    expect(settingsStore.load().primaryVaultPath).toBeTruthy();

    // Even after opening a single-book workspace (lastWorkspacePath = 书一), primaryVaultPath stays bound to 主书库
    settingsStore.update({ lastWorkspacePath: join(vaultDir, "书一") });
    const catalog = listBookshelfCatalog(settingsStore);
    expect(catalog.books.map((b) => b.title).sort()).toEqual(["书一", "书二"]);

    // Canonical bookRoot cache keys isolate two single-book workspaces both having bookId === "."
    const keyA = normalizeBookCacheKey(".", "/books/alpha/");
    const keyB = normalizeBookCacheKey(".", "/books/beta");
    expect(keyA).toBe("/books/alpha");
    expect(keyB).toBe("/books/beta");
    expect(keyA).not.toBe(keyB);

    // Stale loadBookContextData response for Book A must NOT overwrite Book B's active toggles
    let resolvePrefsA!: (v: unknown) => void;
    (globalThis as Record<string, unknown>).window = {
      novelApi: {
        book: {
          getPrefs: ({ bookRoot }: { bookRoot?: string }) => {
            if (bookRoot === "/books/alpha") {
              return new Promise((r) => {
                resolvePrefsA = r;
              });
            }
            return Promise.resolve({
              ok: true,
              data: {
                version: 1,
                dailyWordGoal: 6000,
                firstLineIndent: false,
                entityHighlightEnabled: false,
                typewriterMode: true
              }
            });
          },
          getIndex: ({ bookRoot }: { bookRoot?: string }) =>
            Promise.resolve({
              ok: true,
              data: {
                bookId: ".",
                notes: [],
                entities: [],
                backlinksByTarget: {},
                outgoingBySource: {},
                ...(bookRoot ? {} : {})
              }
            }),
          getWritingStats: ({ bookRoot }: { bookRoot?: string }) =>
            Promise.resolve({
              ok: true,
              data: {
                bookId: ".",
                totalManuscriptWords: bookRoot === "/books/beta" ? 8888 : 1111,
                todayDelta: 500,
                dailyWordGoal: 6000,
                progressPercent: 8,
                date: "2026-12-03"
              }
            })
        }
      }
    };

    const loadA = useEditorPrefsStore.getState().loadBookContextData(".", "/books/alpha");
    const loadB = useEditorPrefsStore.getState().loadBookContextData(".", "/books/beta");
    await loadB;
    resolvePrefsA({
      ok: true,
      data: {
        version: 1,
        dailyWordGoal: 2000,
        firstLineIndent: true,
        entityHighlightEnabled: true,
        typewriterMode: false
      }
    });
    await loadA;

    const state = useEditorPrefsStore.getState();
    expect(state.dailyWordGoal).toBe(6000);
    expect(state.firstLineIndent).toBe(false);
    expect(state.typewriterMode).toBe(true);
    expect(state.writingStatsById[keyA]?.totalManuscriptWords).toBe(1111);
    expect(state.writingStatsById[keyB]?.totalManuscriptWords).toBe(8888);
  });

  it("P2: compiled Trie matcher & linear nested paren scan run fast and honor configured expansionOptions across book-index and entity-graph", () => {
    // 1. Deeply nested parens (depth 1000) run in linear time without quadratic blowup
    const deepNested = `${"(".repeat(1000)}陈晨${")".repeat(1000)}`;
    const t0 = performance.now();
    const nestedMatches = findAllExpansionMatches(deepNested, { syntax: "double" });
    const nestedElapsed = performance.now() - t0;
    expect(nestedElapsed).toBeLessThan(200);
    expect(nestedMatches.length).toBeGreaterThan(0);

    // Unbalanced nested parens are rejected accurately
    expect(findAllExpansionMatches("((a（b)c)", { syntax: "paren" })).toEqual([]);
    expect(findAllExpansionMatches("((a)(b))", { syntax: "double" })).toEqual([]);

    // 2. Compiled Trie matcher handles 300 same-prefix entities over 40KB text quickly
    const entities: EntityDictionaryItem[] = Array.from({ length: 300 }, (_, i) => ({
      term: `青云宗长老${String(i).padStart(3, "0")}`,
      relPath: `人物/长老${i}.md`,
      bookRelPath: `人物/长老${i}.md`,
      title: `青云宗长老${i}`,
      kind: "character",
      summary: "",
      aliases: []
    }));
    const compiled = compileEntityMatcher(entities);
    const largeChapter = `${"青云山脉云雾缭绕，弟子们晨起练剑。".repeat(2000)}青云宗长老299缓缓走出大殿。`;
    const t1 = performance.now();
    const firstHits = findFirstEntityOccurrencesInText(largeChapter, entities, {
      compiledMatcher: compiled,
      selfRelPath: "人物\\长老0.md"
    });
    const matchElapsed = performance.now() - t1;
    expect(matchElapsed).toBeLessThan(250);
    expect(firstHits.map((m) => m.entity.term)).toEqual(["青云宗长老299"]);

    // 3. Configured expansionOptions parity in buildBookIndex & buildBookEntityGraph
    const bookDir = createTempDir("ns-exp-parity-");
    writeFile(join(bookDir, "人物/陈晨.md"), "# 陈晨\n\n主角。\n");
    writeFile(
      join(bookDir, "人物/林晚.md"),
      "# 林晚\n\n（普通括号提到陈晨）与（（双括号扩写提到陈晨））。\n"
    );
    writeFile(
      join(bookDir, "正文/第01章.md"),
      "（普通旁白提到陈晨）后文不再重复。\n"
    );

    // Under default "double" syntax, single-paren narration IS prose (not an expansion prompt), so 陈晨 links!
    const idxDouble = buildBookIndex(bookDir, bookDir, "single-book", ".", {
      expansionOptions: { syntax: "double", prefix: "AI" }
    });
    expect(idxDouble.outgoingBySource?.["正文/第01章.md"]?.map((h) => h.term)).toEqual(["陈晨"]);

    // Under "paren" syntax, single-paren text is treated as pending expansion prompt -> skipped!
    const idxParen = buildBookIndex(bookDir, bookDir, "single-book", ".", {
      expansionOptions: { syntax: "paren", prefix: "AI" }
    });
    expect(idxParen.outgoingBySource?.["正文/第01章.md"] ?? []).toEqual([]);

    const graphDouble = buildBookEntityGraph(bookDir, bookDir, "single-book", ".", {
      expansionOptions: { syntax: "double", prefix: "AI" }
    });
    expect(
      graphDouble.links.some(
        (l) => l.source === "人物/林晚.md" && l.target === "人物/陈晨.md"
      )
    ).toBe(true);
  });

  it("P3: AppSettingsStore.load() persists v1 -> v2 schema migration to disk immediately", () => {
    const dir = createTempDir("ns-settings-v2-");
    const settingsPath = join(dir, "settings.json");
    writeFile(
      settingsPath,
      JSON.stringify({
        version: 1,
        theme: "light",
        autoSaveEnabled: false
      })
    );

    const store = new AppSettingsStore({ settingsPath });
    const loaded = store.load();
    expect(loaded.settingsSchemaVersion).toBe(2);
    expect(loaded.autoSaveEnabled).toBe(true);

    // Verify migration was persisted on disk right away
    const rawOnDisk = JSON.parse(readFileSync(settingsPath, "utf8")) as {
      settingsSchemaVersion?: number;
      autoSaveEnabled?: boolean;
    };
    expect(rawOnDisk.settingsSchemaVersion).toBe(2);
    expect(rawOnDisk.autoSaveEnabled).toBe(true);

    // Explicit user opt-out after v2 migration stays false
    store.update({ autoSaveEnabled: false });
    expect(store.load().autoSaveEnabled).toBe(false);
  });
});

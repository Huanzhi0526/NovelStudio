import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DraftRecoveryStore } from "../src/main/workspace/draft-recovery-store";
import { WorkspaceSessionStore } from "../src/main/workspace/workspace-session-store";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ns-draft-sess-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("DraftRecoveryStore & WorkspaceSessionStore", () => {
  it("saves, lists, clears, isolates across workspaces, and prunes matching disk drafts", () => {
    const root = makeTempDir();
    const store = new DraftRecoveryStore({ storageDir: join(root, "drafts") });
    const wsA = join(root, "ws-a");
    const wsB = join(root, "ws-b");
    mkdirSync(join(wsA, "正文"), { recursive: true });
    mkdirSync(join(wsB, "正文"), { recursive: true });

    writeFileSync(join(wsA, "正文", "01.md"), "磁盘已保存版本", "utf8");
    writeFileSync(join(wsB, "正文", "01.md"), "书库B原文", "utf8");

    store.saveDraft({
      workspaceRoot: wsA,
      relPath: "正文/01.md",
      baseContentHash: "hash-a",
      content: "书库A未保存草稿"
    });
    store.saveDraft({
      workspaceRoot: wsB,
      relPath: "正文/01.md",
      baseContentHash: "hash-b",
      content: "书库B未保存草稿"
    });

    const listA = store.listForWorkspace(wsA);
    expect(listA).toHaveLength(1);
    expect(listA[0].relPath).toBe("正文/01.md");
    expect(listA[0].content).toBe("书库A未保存草稿");

    const listB = store.listForWorkspace(wsB);
    expect(listB).toHaveLength(1);
    expect(listB[0].content).toBe("书库B未保存草稿");

    // If disk file now matches draft content, listForWorkspace automatically prunes it
    writeFileSync(join(wsA, "正文", "01.md"), "书库A未保存草稿", "utf8");
    expect(store.listForWorkspace(wsA)).toHaveLength(0);

    // Explicit clear removes wsB draft
    expect(store.clearDraft(wsB, "正文/01.md")).toBe(true);
    expect(store.clearDraft(wsB, "正文/01.md")).toBe(false);
    expect(store.listForWorkspace(wsB)).toHaveLength(0);
  });

  it("migrates draft relPaths cleanly on swaps and folder renames", () => {
    const root = makeTempDir();
    const store = new DraftRecoveryStore({ storageDir: join(root, "drafts") });
    const ws = join(root, "ws");
    mkdirSync(join(ws, "正文"), { recursive: true });

    store.saveDraft({ workspaceRoot: ws, relPath: "正文/01.md", content: "草稿一" });
    store.saveDraft({ workspaceRoot: ws, relPath: "正文/02.md", content: "草稿二" });

    const moved = store.migrateRelPaths(ws, [
      { from: "正文/01.md", to: "正文/02.md" },
      { from: "正文/02.md", to: "正文/01.md" }
    ]);
    expect(moved).toBe(2);

    const list = store.listForWorkspace(ws, { pruneMatchingDisk: false });
    expect(list.find((d) => d.relPath === "正文/02.md")?.content).toBe("草稿一");
    expect(list.find((d) => d.relPath === "正文/01.md")?.content).toBe("草稿二");
  });

  it("persists and reloads per-workspace open tabs, active file, and sanitized cursor/scroll viewStates", () => {
    const root = makeTempDir();
    const sessionStore = new WorkspaceSessionStore({
      sessionPath: join(root, "workspace-sessions.json")
    });
    const ws1 = join(root, "vault-1");
    const ws2 = join(root, "vault-2");
    mkdirSync(ws1, { recursive: true });
    mkdirSync(ws2, { recursive: true });

    expect(sessionStore.loadSession(ws1)).toBeNull();

    sessionStore.saveSession({
      workspaceRoot: ws1,
      activeBookId: "雾港信箱",
      openRelPaths: ["雾港信箱/正文/01.md", "雾港信箱/人物/林舟.md"],
      activeRelPath: "雾港信箱/正文/01.md",
      viewStates: {
        "雾港信箱/正文/01.md": { anchor: 42, head: 48, scrollTop: 310 },
        "雾港信箱/人物/林舟.md": { anchor: -5, head: 10, scrollTop: -12 }
      }
    });

    sessionStore.saveSession({
      workspaceRoot: ws2,
      activeBookId: ".",
      openRelPaths: ["正文/序章.md"],
      activeRelPath: "正文/序章.md",
      viewStates: {
        "正文/序章.md": { anchor: 5, head: 5, scrollTop: 0 }
      }
    });

    const loaded1 = sessionStore.loadSession(ws1);
    expect(loaded1).not.toBeNull();
    expect(loaded1!.activeBookId).toBe("雾港信箱");
    expect(loaded1!.openRelPaths).toEqual(["雾港信箱/正文/01.md", "雾港信箱/人物/林舟.md"]);
    expect(loaded1!.activeRelPath).toBe("雾港信箱/正文/01.md");
    expect(loaded1!.viewStates["雾港信箱/正文/01.md"]).toEqual({
      anchor: 42,
      head: 48,
      scrollTop: 310
    });
    expect(loaded1!.viewStates["雾港信箱/人物/林舟.md"]).toEqual({
      anchor: 0,
      head: 10,
      scrollTop: 0
    });

    const loaded2 = sessionStore.loadSession(ws2);
    expect(loaded2?.openRelPaths).toEqual(["正文/序章.md"]);
  });
});

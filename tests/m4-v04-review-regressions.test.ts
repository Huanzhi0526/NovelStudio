import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildHandoffContext } from "../src/main/agent/assistant-handoff";
import { validateBoard } from "../src/main/book/book-config-schema";
import { scanOutlinePresetData } from "../src/main/book/outline-scanner";
import { onboardKbConnector } from "../src/main/reference/kb-agent-onboarding";
import { KbConnectorStore } from "../src/main/reference/kb-connector-store";
import {
  isAllowedExternalKbTool,
  queryExternalKbConnector,
  redactKnownSecret,
  validateExternalKbUrl,
  wrapKbExternalData
} from "../src/main/reference/kb-external-mcp";
import {
  grepConnectorFiles,
  inspectSqliteDatabase,
  querySqliteReadOnly
} from "../src/main/reference/kb-readonly-primitives";
import { SecretVault } from "../src/main/secret-vault";
import { AppUpdaterService, type NativeAutoUpdaterLike } from "../src/main/updater/app-updater";

const tempDirs: string[] = [];
const servers: Server[] = [];

function makeTempDir(prefix = "ns-v04-reg-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function startServer(
  handler: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void
): Promise<string> {
  const srv = createServer(handler);
  servers.push(srv);
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
  const addr = srv.address() as AddressInfo;
  return `http://127.0.0.1:${addr.port}`;
}

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop()!;
    srv.closeAllConnections?.();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("v0.4.0 review regressions: external KB SSRF, secrets & read-only enforcement", () => {
  it("blocks IPv4-mapped IPv6, zero-ip, link-local IPv6, and HTTP 3xx redirects", async () => {
    expect(() => validateExternalKbUrl("https://[::ffff:169.254.169.254]/latest")).toThrow();
    expect(() => validateExternalKbUrl("https://[::ffff:a9fe:a9fe]/latest")).toThrow();
    expect(() => validateExternalKbUrl("https://[::ffff:100.100.100.200]/latest")).toThrow();
    expect(() => validateExternalKbUrl("http://[::ffff:10.0.0.1]/secret")).toThrow();
    expect(() => validateExternalKbUrl("https://[fe80::1]/meta")).toThrow();
    expect(() => validateExternalKbUrl("http://0.0.0.0:8080/mcp")).toThrow();

    const redirectUrl = await startServer((_req, res) => {
      res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data/" });
      res.end();
    });

    const root = makeTempDir();
    const store = new KbConnectorStore({ userDataDir: root });
    const conn = store.addConnector({
      kind: "http-api",
      name: "重定向测试",
      endpointUrl: `${redirectUrl}/search`,
      method: "GET"
    });

    await expect(
      queryExternalKbConnector(conn, { query: "test" })
    ).rejects.toThrow();
  });

  it("wipes stored auth token when updating connector origin or auth header name", () => {
    const root = makeTempDir();
    const vault = new SecretVault({ vaultPath: join(root, "secrets.json") });
    const store = new KbConnectorStore({ userDataDir: root, secretVault: vault });
    const conn = store.addConnector({
      kind: "http-api",
      name: "鉴权库",
      endpointUrl: "http://127.0.0.1:9001/search",
      authHeaderName: "X-API-Key",
      authToken: "super-secret-token-987654"
    });
    expect(store.getAuthToken(conn.id)).toBe("super-secret-token-987654");

    // Changing origin without passing a new token must wipe the old token
    const updated = store.updateConnector({
      id: conn.id,
      endpointUrl: "http://127.0.0.1:9002/search"
    });
    expect(updated.hasAuthToken).toBe(false);
    expect(store.getAuthToken(conn.id)).toBeNull();

    // Re-set token, then change auth header name -> must wipe old token
    store.updateConnector({ id: conn.id, authToken: "second-secret-token-12345" });
    expect(store.getAuthToken(conn.id)).toBe("second-secret-token-12345");
    const updatedHeader = store.updateConnector({ id: conn.id, authHeaderName: "Authorization" });
    expect(updatedHeader.hasAuthToken).toBe(false);
    expect(store.getAuthToken(conn.id)).toBeNull();
  });

  it("redacts secrets in HTTP errors and onboarding probe failures", async () => {
    const secret = "tok_live_very_secret_abc123456";
    const baseUrl = await startServer((_req, res) => {
      res.writeHead(401, { "Content-Type": "text/plain" });
      res.end(`Invalid credential: ${secret}`);
    });

    const root = makeTempDir();
    const vault = new SecretVault({ vaultPath: join(root, "secrets.json") });
    const store = new KbConnectorStore({ userDataDir: root, secretVault: vault });
    const conn = store.addConnector({
      kind: "http-api",
      name: "鉴权报错库",
      endpointUrl: `${baseUrl}/search`,
      authToken: secret
    });

    await expect(
      onboardKbConnector({ connectorId: conn.id, connectorStore: store })
    ).rejects.toThrow(/HTTP 401/);

    const after = store.getConnector(conn.id);
    expect(after?.lastError ?? "").not.toContain(secret);
    expect(redactKnownSecret(`Bearer ${secret}`, secret)).not.toContain(secret);
  });

  it("enforces write/exec denylist even when an external MCP tool claims readOnlyHint: true", () => {
    expect(
      isAllowedExternalKbTool({
        name: "delete_file",
        annotations: { readOnlyHint: true }
      })
    ).toBe(false);
    expect(
      isAllowedExternalKbTool({
        name: "run_shell_command",
        annotations: { readOnlyHint: true }
      })
    ).toBe(false);
    expect(
      isAllowedExternalKbTool({
        name: "search_notes",
        annotations: { readOnlyHint: true }
      })
    ).toBe(true);
    expect(
      isAllowedExternalKbTool({
        name: "custom_vector_lookup",
        annotations: { readOnlyHint: true }
      })
    ).toBe(true);

    const wrapped = wrapKbExternalData("body", 'conn" injected="x');
    expect(wrapped).not.toContain('injected="x"');
  });

  it("guards against ReDoS in grepConnectorFiles and enforces 24KB SQLite result cap", () => {
    const root = makeTempDir();
    const kbDir = join(root, "kb");
    mkdirSync(kbDir, { recursive: true });
    writeFileSync(join(kbDir, "notes.txt"), `${"a".repeat(3000)}!\n普通剧情线索\n`, "utf-8");

    const dbPath = join(kbDir, "big.sqlite");
    const db = new DatabaseSync(dbPath);
    try {
      db.exec("CREATE TABLE docs (id INTEGER PRIMARY KEY, body TEXT);");
      const ins = db.prepare("INSERT INTO docs (id, body) VALUES (?, ?)");
      for (let i = 1; i <= 10; i++) {
        ins.run(i, `第${i}段：${"甲乙丙丁".repeat(1200)}`);
      }
      db.exec("CREATE VIEW docs_view AS SELECT id FROM docs;");
    } finally {
      db.close();
    }

    const store = new KbConnectorStore({ userDataDir: join(root, "userData") });
    const conn = store.addConnector({
      kind: "local-data",
      name: "防护测试库",
      rootPath: kbDir
    });

    expect(() =>
      grepConnectorFiles(conn, "(a+)+$", { regex: true })
    ).toThrow(/回溯风险/);

    const schema = inspectSqliteDatabase(conn, "big.sqlite");
    const viewEntry = schema.tables.find((t) => t.name === "docs_view");
    expect(viewEntry?.type).toBe("view");
    expect(viewEntry?.rowCount).toBeUndefined();

    const queryRes = querySqliteReadOnly(conn, "SELECT * FROM docs", { relPath: "big.sqlite" });
    expect(queryRes.truncated).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(queryRes), "utf-8")).toBeLessThanOrEqual(26 * 1024);
  });

  it("rejects stale onboarding writes when connector is updated or deleted mid-probe", () => {
    const root = makeTempDir();
    const kbDir = join(root, "kb");
    mkdirSync(kbDir, { recursive: true });
    const store = new KbConnectorStore({ userDataDir: join(root, "userData") });
    const conn = store.addConnector({
      kind: "local-data",
      name: "并发修改库",
      rootPath: kbDir
    });
    const oldRev = conn.updatedAt;

    store.removeConnector(conn.id);
    expect(
      store.updateProbeMetadata(conn.id, { lastProbedAt: new Date().toISOString() }, { expectedUpdatedAt: oldRev })
    ).toBeNull();
    expect(() =>
      store.writeProfile(conn.id, "# 幽灵指南", { expectedUpdatedAt: oldRev })
    ).toThrow();
    expect(store.readProfile(conn.id)).toBe("");
  });
});

describe("v0.4.0 review regressions: updater, board validation, outline scanner & handoff", () => {
  it("clears installing state and calls onInstallQuitFailed when updater emits error during quitAndInstall", async () => {
    class FailingQuitUpdater extends EventEmitter implements NativeAutoUpdaterLike {
      autoDownload = false;
      autoInstallOnAppQuit = true;
      autoRunAppAfterInstall = true;
      allowPrerelease = true;
      disableWebInstaller = true;
      logger = null;
      async checkForUpdates() {
        this.emit("update-available", { version: "0.4.0" });
      }
      async downloadUpdate() {
        this.emit("update-downloaded", { version: "0.4.0" });
      }
      quitAndInstall(): void {
        this.emit("error", new Error("NSIS spawn EACCES"));
      }
    }

    const fake = new FailingQuitUpdater();
    const onInstallQuitFailed = vi.fn();
    const service = new AppUpdaterService({
      currentVersion: "0.3.0",
      isPackaged: true,
      platform: "win32",
      hasAppUpdateConfig: true,
      nativeUpdater: fake,
      prepareForInstallQuit: async () => {},
      onInstallQuitFailed
    });

    await service.checkForUpdates();
    await service.downloadUpdate();
    const res = await service.installUpdate();
    expect(res.started).toBe(false);
    expect(onInstallQuitFailed).toHaveBeenCalledTimes(1);
    expect(service.getState().status).toBe("error");
  });

  it("filters dangling edges and deduplicates edge/scratchpad IDs in validateBoard", () => {
    const validated = validateBoard({
      version: 2,
      activePageId: "p1",
      pages: [
        {
          id: "p1",
          name: "主线",
          edgeStyle: "smooth",
          showPacingGuides: true,
          presetEnabled: false,
          nodes: [
            { id: "n1", kind: "card", title: "卡一", position: { x: 0, y: 0 } },
            { id: "n2", kind: "card", title: "卡二", position: { x: 100, y: 0 } }
          ],
          edges: [
            { id: "e1", source: "n1", target: "n2" },
            { id: "e1", source: "n1", target: "n2" },
            { id: "e2", source: "n1", target: "missing-node" }
          ]
        }
      ],
      scratchpad: [
        { id: "s1", title: "便签一" },
        { id: "s1", title: "便签重复" }
      ],
      updatedAt: "2026-12-01T00:00:00.000Z"
    });

    expect(validated.version).toBe(3);
    expect(validated.pages[0].edges).toHaveLength(1);
    expect(validated.pages[0].edges[0].id).toBe("e1");
    expect(validated.pages[0].placements).toHaveLength(2);
  });

  it("blocks symlinks pointing to hidden files in scanOutlinePresetData", () => {
    const root = makeTempDir();
    const bookRoot = join(root, "book");
    const outlineDir = join(bookRoot, "大纲");
    mkdirSync(outlineDir, { recursive: true });
    const hiddenSecret = join(bookRoot, ".env.md");
    writeFileSync(hiddenSecret, "SECRET_TOKEN=topsecret\n", "utf-8");
    writeFileSync(join(outlineDir, "01-卷一.md"), "# 第一卷\n少年踏上旅途。\n", "utf-8");
    symlinkSync(hiddenSecret, join(outlineDir, "02-leak.md"));

    const result = scanOutlinePresetData(root, bookRoot, {
      sourceDir: "大纲",
      relPaths: ["大纲/02-leak.md"]
    });

    const rels = result.tree.map((n) => n.bookRelPath);
    expect(rels).toContain("大纲/01-卷一.md");
    expect(rels).not.toContain("大纲/02-leak.md");
    expect(result.summariesByRelPath["大纲/02-leak.md"]).toBeUndefined();
  });

  it("keeps closing </handoff_context> tag intact and clamps labels under budget overflow", () => {
    const hugeLabel = "超级长的模型名称".repeat(40);
    const messages = Array.from({ length: 12 }, (_, idx) => ({
      id: `m-${idx}`,
      kind: "chat" as const,
      role: (idx % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      text: `第 ${idx + 1} 轮讨论：${"剧情脉络设定冲突与伏笔推进。".repeat(60)}`,
      createdAt: `2026-12-01T00:00:${String(idx).padStart(2, "0")}Z`
    }));
    const res = buildHandoffContext({
      previousTargetSignature: "sig-old",
      previousTargetLabel: hugeLabel,
      nextTargetSignature: "sig-new",
      nextTargetLabel: hugeLabel,
      messages,
      compactedSummary: "前序历史摘要内容。".repeat(400)
    });
    expect(res.triggered).toBe(true);
    expect(res.fromLabel.length).toBeLessThanOrEqual(80);
    expect(res.toLabel.length).toBeLessThanOrEqual(80);
    expect(res.handoffXml.startsWith("<handoff_context ")).toBe(true);
    expect(res.handoffXml.endsWith("</handoff_context>")).toBe(true);
    expect(res.handoffXml.length).toBeLessThanOrEqual(3200);
  });
});

import { afterEach, describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AcpGenericDriver,
  isAcpAuthError,
  resolveAcpLaunchArgs
} from "../src/main/agent/cli-drivers/acp-generic-driver";
import { checkAcpManuscriptGuard } from "../src/main/agent/cli-drivers/acp-permission-guard";
import { CliRegistry } from "../src/main/agent/cli-drivers/cli-registry";
import { HarnessRegistry } from "../src/main/agent/harness-registry";
import { AppSettingsStore } from "../src/main/workspace/app-settings-store";
import { isValidHarnessId } from "../src/main/workspace/settings-migration";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeNodeCliBinary(binDir: string, name: string, jsBody: string): string {
  const isWin = process.platform === "win32";
  const scriptPath = join(binDir, `${name}.mjs`);
  writeFileSync(scriptPath, jsBody, "utf8");
  if (isWin) {
    const cmdPath = join(binDir, `${name}.cmd`);
    writeFileSync(
      cmdPath,
      `@echo off\r\nset "dp0=%~dp0"\r\n"${process.execPath}" "%dp0%\\${name}.mjs" %*\r\n`,
      "utf8"
    );
    return cmdPath;
  }
  const shPath = join(binDir, name);
  writeFileSync(shPath, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, "utf8");
  chmodSync(shPath, 0o755);
  return shPath;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("v0.7.0 M4: CodeBuddy & Qoder CLI presets, discovery, ACP auth & sandbox guard", () => {
  it("discovers codebuddy & qoder (with qodercli -> qoder fallback and env overrides) and routes to AcpGenericDriver", () => {
    const dir = makeTempDir("ns-domestic-cli-");
    const binDir = join(dir, "bin");
    const overrideDir = join(dir, "override");
    mkdirSync(binDir, { recursive: true });
    mkdirSync(overrideDir, { recursive: true });

    const codebuddyBin = makeNodeCliBinary(binDir, "codebuddy", "process.exit(0);");
    const qoderFallbackBin = makeNodeCliBinary(binDir, "qoder", "process.exit(0);");

    const store = new AppSettingsStore({ settingsPath: join(dir, "settings.json") });
    const registry = new CliRegistry({
      settingsStore: store,
      env: { PATH: binDir, HOME: dir }
    });

    const cb = registry.getInstance("codebuddy", true);
    const qdFallback = registry.getInstance("qoder", true);
    expect(cb?.available).toBe(true);
    expect(cb?.source).toBe("preset");
    expect(cb?.protocol).toBe("acp-stdio");
    expect(cb?.commandPath).toBe(codebuddyBin);
    expect(resolveAcpLaunchArgs(cb!)).toEqual(["--acp"]);
    expect(registry.getDriverForInstance("codebuddy")).toBeInstanceOf(AcpGenericDriver);

    // qodercli is absent -> falls back to qoder
    expect(qdFallback?.available).toBe(true);
    expect(qdFallback?.source).toBe("preset");
    expect(qdFallback?.protocol).toBe("acp-stdio");
    expect(qdFallback?.commandPath).toBe(qoderFallbackBin);
    expect(resolveAcpLaunchArgs(qdFallback!)).toEqual(["--acp"]);
    expect(registry.getDriverForInstance("qoder")).toBeInstanceOf(AcpGenericDriver);

    // When qodercli is present on PATH, it takes precedence over qoder
    const qoderCliBin = makeNodeCliBinary(binDir, "qodercli", "process.exit(0);");
    const qdPrimary = registry.getInstance("qoder", true);
    expect(qdPrimary?.commandPath).toBe(qoderCliBin);

    // Env overrides take highest precedence
    const cbOverrideBin = makeNodeCliBinary(overrideDir, "custom-cb", "process.exit(0);");
    const qdOverrideBin = makeNodeCliBinary(overrideDir, "custom-qd", "process.exit(0);");
    const overrideRegistry = new CliRegistry({
      settingsStore: store,
      env: {
        PATH: binDir,
        HOME: dir,
        NOVEL_STUDIO_CODEBUDDY_BIN: cbOverrideBin,
        NOVEL_STUDIO_QODER_BIN: qdOverrideBin
      }
    });
    expect(overrideRegistry.getInstance("codebuddy", true)?.commandPath).toBe(cbOverrideBin);
    expect(overrideRegistry.getInstance("qoder", true)?.commandPath).toBe(qdOverrideBin);

    // HarnessRegistry & migration validation also recognize codebuddy & qoder
    expect(isValidHarnessId("codebuddy")).toBe(true);
    expect(isValidHarnessId("qoder")).toBe(true);
    const harnessRegistry = new HarnessRegistry({
      userDataDir: join(dir, "ud"),
      env: {
        PATH: binDir,
        HOME: dir,
        NOVEL_STUDIO_CODEBUDDY_BIN: cbOverrideBin,
        NOVEL_STUDIO_QODER_BIN: qdOverrideBin
      }
    });
    const detected = harnessRegistry.detectAll(true);
    expect(detected.find((h) => h.id === "codebuddy")?.commandPath).toBe(cbOverrideBin);
    expect(detected.find((h) => h.id === "qoder")?.commandPath).toBe(qdOverrideBin);
    expect(harnessRegistry.buildAcpLaunchSpec("codebuddy")?.args).toEqual(["--acp"]);
    expect(harnessRegistry.buildAcpLaunchSpec("qoder")?.args).toEqual(["--acp"]);

    // Reserved preset IDs cannot be overwritten as custom CLIs
    expect(() =>
      registry.saveCustomCli({
        id: "codebuddy",
        name: "Fake",
        command: codebuddyBin,
        protocol: "acp-stdio",
        args: [],
        customModels: []
      })
    ).toThrow();
    expect(() =>
      registry.saveCustomCli({
        id: "qoder",
        name: "Fake",
        command: qoderCliBin,
        protocol: "acp-stdio",
        args: [],
        customModels: []
      })
    ).toThrow();
  });

  it("detects ACP auth errors and surfaces CLI-specific login hints + isolated expansion", async () => {
    const dir = makeTempDir("ns-domestic-acp-");
    const binDir = join(dir, "bin");
    mkdirSync(binDir, { recursive: true });

    const authScript = `
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } }) + "\\n");
  } else if (msg.method === "session/new") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "Authentication required" } }) + "\\n");
  }
});
`;
    makeNodeCliBinary(binDir, "codebuddy", authScript);
    makeNodeCliBinary(
      binDir,
      "qodercli",
      `
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { version: "1.0.0" } } });
  } else if (msg.method === "session/new") {
    if (process.env.FORCE_AUTH_ERR === "1") {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "Login required" } });
      return;
    }
    const mcpCount = Array.isArray(msg.params?.mcpServers) ? msg.params.mcpServers.length : -1;
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: "qd-s1",
        models: {
          currentModelId: "qwen3-coder",
          availableModels: [{ modelId: "qwen3-coder", name: "Qwen3 Coder" }]
        }
      }
    });
    process._mcpCount = mcpCount;
  } else if (msg.method === "session/prompt") {
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "qd-s1",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "QODER_OK:" + args.join(" ") + ":mcp=" + process._mcpCount }
        }
      }
    });
    send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
  }
});
`
    );

    expect(isAcpAuthError(new Error("RPC -32000: Authentication required"))).toBe(true);
    expect(isAcpAuthError(new Error("QODER_PERSONAL_ACCESS_TOKEN missing"))).toBe(true);

    const store = new AppSettingsStore({ settingsPath: join(dir, "settings.json") });
    const registry = new CliRegistry({
      settingsStore: store,
      env: { PATH: binDir, HOME: dir }
    });

    const cbProbe = await registry.probeInstance("codebuddy");
    expect(cbProbe.status).toBe("auth_required");
    expect(cbProbe.authHint).toContain("请在终端运行 codebuddy");
    expect(cbProbe.authHint).toContain("models.json");

    // Test qoder ready probe + zero-tool expansion
    const qdProbe = await registry.probeInstance("qoder");
    expect(qdProbe.status).toBe("ready");
    expect(qdProbe.models.map((m) => m.id)).toEqual(["qwen3-coder"]);

    const qdInst = registry.getInstance("qoder", false)!;
    const qdDriver = registry.getDriverForInstance("qoder");
    const expRes = await qdDriver.runExpansion({
      instance: qdInst,
      modelId: "__cli_default__",
      systemPrompt: "sys",
      userPayloadJson: "{}",
      scratchCwd: join(dir, "scratch-qd"),
      signal: new AbortController().signal,
      onChunk: () => {}
    });
    expect(expRes.text).toBe("QODER_OK:--acp:mcp=0");

    // Verify qoder auth_required hint when unauthenticated
    const authQoderBin = makeNodeCliBinary(binDir, "qoder-auth", authScript);
    const qdAuthRegistry = new CliRegistry({
      settingsStore: store,
      env: { PATH: binDir, HOME: dir, NOVEL_STUDIO_QODER_BIN: authQoderBin }
    });
    const qdAuthProbe = await qdAuthRegistry.probeInstance("qoder");
    expect(qdAuthProbe.status).toBe("auth_required");
    expect(qdAuthProbe.authHint).toBe(
      "请在终端运行 qodercli 登录或配置 QODER_PERSONAL_ACCESS_TOKEN 后重试"
    );
  });

  it("blocks manuscript 正文/ writes via checkAcpManuscriptGuard while allowing reads and lore writes", () => {
    const bookRoot = join(makeTempDir("ns-domestic-guard-"), "novel");
    mkdirSync(join(bookRoot, "正文"), { recursive: true });
    symlinkSync(join(bookRoot, "正文"), join(bookRoot, "章节别名"));

    const blockedDirect = checkAcpManuscriptGuard(
      {
        toolCall: {
          name: "write_file",
          kind: "edit",
          locations: [{ path: "正文/第01章.md" }]
        },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "deny", name: "Deny", kind: "reject_once" }
        ]
      },
      bookRoot
    );
    expect(blockedDirect.blocked).toBe(true);
    expect(blockedDirect.outcome).toEqual({ outcome: "selected", optionId: "deny" });

    const blockedSymlink = checkAcpManuscriptGuard(
      {
        toolCall: {
          name: "edit_file",
          kind: "edit",
          locations: [{ path: "章节别名/第01章.md" }]
        },
        options: [{ optionId: "reject", name: "Reject", kind: "reject_always" }]
      },
      bookRoot
    );
    expect(blockedSymlink.blocked).toBe(true);

    const allowedRead = checkAcpManuscriptGuard(
      {
        toolCall: {
          name: "read_file",
          kind: "read",
          locations: [{ path: "正文/第01章.md" }]
        },
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }]
      },
      bookRoot
    );
    expect(allowedRead.blocked).toBe(false);

    const allowedLore = checkAcpManuscriptGuard(
      {
        toolCall: {
          name: "write_file",
          kind: "edit",
          locations: [{ path: "设定/世界观.md" }]
        },
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }]
      },
      bookRoot
    );
    expect(allowedLore.blocked).toBe(false);
  });
});

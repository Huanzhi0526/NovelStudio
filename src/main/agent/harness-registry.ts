import { constants, accessSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync, renameSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import type {
  ActiveHarnessConfig,
  HarnessDetectionInfo,
  HarnessId,
  ProviderPresetId,
  ProviderProtocol,
  ResolvedHarnessId
} from "../../shared/types";

export interface HarnessRegistryOptions {
  userDataDir: string;
  bundledBinDir?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

export interface IsolatedOpencodeConfigInput {
  providerId: ProviderPresetId;
  protocol: ProviderProtocol;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  apiKey?: string;
  mcpUrl?: string;
  mcpToken?: string;
  mode?: "chat" | "expansion";
  readOnlySkillsDir?: string;
}

export interface IsolatedOpencodeConfigResult {
  configDir: string;
  configPath: string;
  envVars: Record<string, string>;
}

export interface AcpLaunchSpec {
  harnessId: ResolvedHarnessId;
  command: string;
  args: string[];
  envVars: Record<string, string>;
  stripEnvPrefixes?: string[];
}

function isExecutableFile(filePath: string, plat: NodeJS.Platform): boolean {
  if (!existsSync(filePath)) return false;
  try {
    if (!statSync(filePath).isFile()) return false;
    if (plat === "win32") return true;
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function binaryCandidatesForName(name: string, plat: NodeJS.Platform): string[] {
  if (plat === "win32") {
    return [`${name}.exe`, `${name}.cmd`, `${name}.bat`, name];
  }
  return [name];
}

function collectSearchDirs(env: NodeJS.ProcessEnv, plat: NodeJS.Platform): string[] {
  const dirs: string[] = [];
  const rawPath = env.PATH || env.Path || "";
  for (const part of rawPath.split(delimiter)) {
    const clean = part.trim();
    if (clean) dirs.push(clean);
  }

  const home = env.HOME || env.USERPROFILE || homedir();
  if (plat === "win32") {
    const localAppData = env.LOCALAPPDATA || join(home, "AppData", "Local");
    const appData = env.APPDATA || join(home, "AppData", "Roaming");
    dirs.push(
      join(appData, "npm"),
      join(localAppData, "Programs", "opencode"),
      join(localAppData, "agy", "bin"),
      join(localAppData, "Programs", "agy", "bin"),
      join(home, ".opencode", "bin"),
      join(home, ".local", "bin")
    );
  } else {
    dirs.push(
      join(home, ".local", "bin"),
      join(home, ".opencode", "bin"),
      join(home, ".npm-global", "bin"),
      join(home, ".bun", "bin"),
      "/opt/homebrew/bin",
      "/usr/local/bin"
    );
  }

  return Array.from(new Set(dirs));
}

function findBinaryInDirs(
  name: string,
  dirs: readonly string[],
  plat: NodeJS.Platform
): string | null {
  const candidates = binaryCandidatesForName(name, plat);
  for (const dir of dirs) {
    for (const fileName of candidates) {
      const full = join(dir, fileName);
      if (isExecutableFile(full, plat)) {
        return resolve(full);
      }
    }
  }
  return null;
}

/**
 * Cross-platform scanner and config isolator for bundled OpenCode and local CLI harnesses.
 */
export class HarnessRegistry {
  private readonly userDataDir: string;
  private readonly bundledBinDir: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly platform: NodeJS.Platform;
  private cachedDetections: HarnessDetectionInfo[] | null = null;

  constructor(options: HarnessRegistryOptions) {
    this.userDataDir = resolve(options.userDataDir);
    this.bundledBinDir = options.bundledBinDir
      ? resolve(options.bundledBinDir)
      : this.resolveDefaultBundledBinDir();
    this.env = options.env ?? process.env;
    this.platform = options.platform ?? process.platform;
  }

  private resolveDefaultBundledBinDir(): string {
    const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
    if (resourcesPath) {
      const prodBin = join(resourcesPath, "bin");
      if (existsSync(prodBin)) return prodBin;
    }
    return resolve(process.cwd(), "resources", "bin");
  }

  detectAll(forceRefresh = false): HarnessDetectionInfo[] {
    if (this.cachedDetections && !forceRefresh) {
      return this.cachedDetections;
    }

    const dirs = collectSearchDirs(this.env, this.platform);
    const bundledName = this.platform === "win32" ? "opencode.exe" : "opencode";
    const bundledPath = join(this.bundledBinDir, bundledName);
    const hasBundled = isExecutableFile(bundledPath, this.platform);

    const systemOpencode = findBinaryInDirs("opencode", dirs, this.platform);
    const geminiPath = findBinaryInDirs("gemini", dirs, this.platform);
    const claudePath = findBinaryInDirs("claude", dirs, this.platform);
    const codexPath = findBinaryInDirs("codex", dirs, this.platform);
    const agyPath =
      (this.env.NOVEL_STUDIO_AGY_BIN &&
        isExecutableFile(this.env.NOVEL_STUDIO_AGY_BIN, this.platform) &&
        resolve(this.env.NOVEL_STUDIO_AGY_BIN)) ||
      findBinaryInDirs("agy", dirs, this.platform);

    const list: HarnessDetectionInfo[] = [
      {
        id: "direct",
        name: "内置直连引擎（零 CLI）",
        available: true,
        commandPath: null,
        source: "builtin-direct",
        description: "直接使用设置中心配置的 API Key 驱动 16 工具循环与流式对话，无需外部 CLI。",
        supportsAcp: false
      },
      {
        id: "opencode-bundled",
        name: "OpenCode（内置引擎）",
        available: hasBundled,
        commandPath: hasBundled ? bundledPath : null,
        source: "bundled",
        description: "内置 MIT 开源 opencode acp 二进制，通过隔离配置注入当前平台 Key 与 MCP。",
        detail: hasBundled ? bundledPath : `未检测到 ${bundledPath}（可运行 npm run fetch:opencode 下载）`,
        supportsAcp: true
      },
      {
        id: "opencode-system",
        name: "OpenCode（本机 CLI）",
        available: Boolean(systemOpencode),
        commandPath: systemOpencode,
        source: "system",
        description: "复用本机已安装的全局 opencode acp。",
        supportsAcp: true
      },
      {
        id: "gemini",
        name: "Gemini CLI",
        available: Boolean(geminiPath),
        commandPath: geminiPath,
        source: "system",
        description: "本机 Google Gemini CLI（gemini --acp）。",
        supportsAcp: true
      },
      {
        id: "claude",
        name: "Claude Code CLI",
        available: Boolean(claudePath),
        commandPath: claudePath,
        source: "system",
        description: "探测本机 Claude Code CLI（claude）。",
        supportsAcp: true
      },
      {
        id: "codex",
        name: "Codex CLI",
        available: Boolean(codexPath),
        commandPath: codexPath,
        source: "system",
        description: "探测本机 OpenAI Codex CLI（codex）。",
        supportsAcp: true
      },
      {
        id: "agy",
        name: "Antigravity CLI (agy)",
        available: Boolean(agyPath),
        commandPath: agyPath,
        source: "system",
        description: "本机 agy acp --sandbox --include-default-customizations=false。",
        supportsAcp: true
      }
    ];

    this.cachedDetections = list;
    return list;
  }

  getActiveConfig(selectedHarness: HarnessId, hasConfiguredApiKey: boolean): ActiveHarnessConfig {
    const harnesses = this.detectAll(false);
    const resolved = this.resolveHarness(selectedHarness, hasConfiguredApiKey, harnesses);
    return {
      selectedHarness,
      resolvedHarness: resolved,
      harnesses
    };
  }

  resolveHarness(
    selected: HarnessId,
    hasConfiguredApiKey: boolean,
    harnesses = this.detectAll(false)
  ): ResolvedHarnessId {
    const isAvail = (id: ResolvedHarnessId) =>
      harnesses.some((h) => h.id === id && h.available);

    if (selected !== "auto") {
      if (isAvail(selected)) return selected;
    }

    // Auto priority:
    // 1. If user configured an API key (or key-optional provider like Ollama), always use builtin direct 16-tool sandbox.
    if (hasConfiguredApiKey) {
      return "direct";
    }

    // 2. Without a key, only allow pinned bundled OpenCode (strict permission lock); never auto-select system or third-party CLIs.
    if (isAvail("opencode-bundled")) return "opencode-bundled";
    return "direct";
  }

  resolveFirstAvailableAcpHarness(): "opencode-bundled" | null {
    const harnesses = this.detectAll(false);
    if (harnesses.some((h) => h.id === "opencode-bundled" && h.available)) {
      return "opencode-bundled";
    }
    return null;
  }

  /**
   * Generates a fully isolated OpenCode sandbox under <userData>/opencode-sandbox/<mode>/
   * ({home, config, data, state, cache}) without touching ~/.config/opencode/.
   * Secrets are referenced solely via {env:...} placeholders and tool permissions are locked down.
   */
  writeIsolatedOpencodeConfig(input: IsolatedOpencodeConfigInput): IsolatedOpencodeConfigResult {
    const mode = input.mode ?? "chat";
    const sandboxRoot = join(this.userDataDir, "opencode-sandbox", mode);
    const homeDir = join(sandboxRoot, "home");
    const configDir = join(sandboxRoot, "config");
    const dataDir = join(sandboxRoot, "data");
    const stateDir = join(sandboxRoot, "state");
    const cacheDir = join(sandboxRoot, "cache");
    for (const dir of [homeDir, configDir, dataDir, stateDir, cacheDir]) {
      mkdirSync(dir, { recursive: true });
    }
    const configPath = join(configDir, "opencode.json");

    const npmPackage =
      input.protocol === "anthropic" ? "@ai-sdk/anthropic" : "@ai-sdk/openai-compatible";
    const providerKey = `novel_studio_${input.providerId}`;

    let permission: Record<string, unknown>;
    if (mode === "expansion") {
      permission = { "*": "deny" };
    } else {
      const readPerm: Record<string, string> = { "*": "deny" };
      if (input.readOnlySkillsDir?.trim()) {
        const normalizedSkills = resolve(input.readOnlySkillsDir)
          .replace(/\\/g, "/")
          .replace(/\/+$/, "");
        readPerm[`${normalizedSkills}/**`] = "allow";
      }
      permission = {
        "*": "deny",
        bash: "deny",
        edit: "deny",
        write: "deny",
        webfetch: "deny",
        task: "deny",
        external_directory: "deny",
        read: readPerm,
        skill: "allow",
        "novel-studio_*": "allow",
        "novel_studio_*": "allow"
      };
    }

    const configObj: Record<string, unknown> = {
      $schema: "https://opencode.ai/config.json",
      model: `${providerKey}/${input.model}`,
      permission,
      provider: {
        [providerKey]: {
          npm: npmPackage,
          name: `Novel Studio (${input.providerId})`,
          options: {
            baseURL: input.baseUrl,
            ...(input.hasApiKey ? { apiKey: "{env:NOVEL_STUDIO_PROVIDER_KEY}" } : {})
          },
          models: {
            [input.model]: {
              name: input.model
            }
          }
        }
      }
    };

    if (mode !== "expansion" && input.mcpUrl) {
      configObj.mcp = {
        novel_studio: {
          type: "remote",
          url: input.mcpUrl,
          enabled: true,
          oauth: false,
          headers: {
            Authorization: "Bearer {env:NOVEL_STUDIO_MCP_TOKEN}"
          }
        }
      };
    }

    const tmpPath = `${configPath}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tmpPath, `${JSON.stringify(configObj, null, 2)}\n`, {
        encoding: "utf8",
        flag: "wx"
      });
      renameSync(tmpPath, configPath);
    } finally {
      try {
        rmSync(tmpPath, { force: true });
      } catch {
        // ignore cleanup failure
      }
    }

    const envVars: Record<string, string> = {
      HOME: homeDir,
      USERPROFILE: homeDir,
      XDG_CONFIG_HOME: configDir,
      APPDATA: configDir,
      XDG_DATA_HOME: dataDir,
      LOCALAPPDATA: dataDir,
      XDG_STATE_HOME: stateDir,
      XDG_CACHE_HOME: cacheDir,
      OPENCODE_PURE: "1",
      OPENCODE_DISABLE_PROJECT_CONFIG: "1",
      OPENCODE_DISABLE_AUTOUPDATE: "1",
      OPENCODE_CONFIG: configPath,
      OPENCODE_CONFIG_DIR: configDir,
      OPENCODE_CONFIG_CONTENT: JSON.stringify(configObj),
      OPENCODE_PERMISSION: JSON.stringify(permission)
    };
    if (input.hasApiKey && input.apiKey) {
      envVars.NOVEL_STUDIO_PROVIDER_KEY = input.apiKey;
    }
    if (input.mcpToken) {
      envVars.NOVEL_STUDIO_MCP_TOKEN = input.mcpToken;
    }

    return { configDir, configPath, envVars };
  }

  buildAcpLaunchSpec(
    harnessId: ResolvedHarnessId,
    opencodeInput?: IsolatedOpencodeConfigInput
  ): AcpLaunchSpec | null {
    const info = this.detectAll(false).find((h) => h.id === harnessId);
    if (!info || !info.available || !info.supportsAcp || !info.commandPath) {
      return null;
    }

    switch (harnessId) {
      case "opencode-bundled":
      case "opencode-system": {
        const isolated = opencodeInput ? this.writeIsolatedOpencodeConfig(opencodeInput) : null;
        return {
          harnessId,
          command: info.commandPath,
          args: ["acp"],
          envVars: isolated ? isolated.envVars : {},
          stripEnvPrefixes: ["OPENCODE_"]
        };
      }
      case "gemini":
        return { harnessId, command: info.commandPath, args: ["--acp"], envVars: {} };
      case "agy":
        return {
          harnessId,
          command: info.commandPath,
          args: ["acp", "--sandbox", "--include-default-customizations=false"],
          envVars: {}
        };
      case "claude": {
        const dirs = collectSearchDirs(this.env, this.platform);
        const adapter = findBinaryInDirs("claude-agent-acp", dirs, this.platform);
        return adapter
          ? { harnessId, command: adapter, args: [], envVars: {} }
          : { harnessId, command: info.commandPath, args: ["--acp"], envVars: {} };
      }
      case "codex": {
        const dirs = collectSearchDirs(this.env, this.platform);
        const adapter = findBinaryInDirs("codex-acp", dirs, this.platform);
        return adapter
          ? { harnessId, command: adapter, args: [], envVars: {} }
          : { harnessId, command: info.commandPath, args: ["--acp"], envVars: {} };
      }
      default:
        return null;
    }
  }
}

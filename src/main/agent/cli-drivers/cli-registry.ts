import type {
  CliInstanceInfo,
  CliModelOption,
  CliProbeResult,
  CustomCliConfig
} from "../../../shared/types";
import type { AppSettingsStore } from "../../workspace/app-settings-store";
import { AcpGenericDriver, mergeModelOptions } from "./acp-generic-driver";
import { AgyCliDriver } from "./agy-driver";
import { resolveCommandBinary } from "./binary-discovery";
import { ClaudeCliDriver, hasClaudeAuth } from "./claude-driver";
import { CodeBuddyCliDriver, mergeCodeBuddyModels, readCodeBuddyCustomModels } from "./codebuddy-driver";
import { CodexCliDriver, hasCodexAuth } from "./codex-driver";
import { HeadlessTemplateDriver } from "./headless-template-driver";
import type { CliDriver } from "./types";

interface PresetCliDefinition {
  id: string;
  name: string;
  command: string;
  fallbackCommands?: readonly string[];
  envOverrideKey?: string;
  protocol: "acp-stdio" | "headless-cli";
  description: string;
}

const PRESET_CLIS: readonly PresetCliDefinition[] = [
  {
    id: "agy",
    name: "Antigravity",
    command: "agy",
    envOverrideKey: "NOVEL_STUDIO_AGY_BIN",
    protocol: "acp-stdio",
    description: "连接本机已登录的 Antigravity 服务"
  },
  {
    id: "codex",
    name: "Codex",
    command: "codex",
    protocol: "headless-cli",
    description: "连接本机已登录的 OpenAI Codex"
  },
  {
    id: "claude",
    name: "Claude Code",
    command: "claude",
    protocol: "headless-cli",
    description: "连接本机已登录的 Claude 服务"
  },
  {
    id: "gemini",
    name: "Gemini",
    command: "gemini",
    protocol: "acp-stdio",
    description: "连接本机已登录的 Gemini 服务"
  },
  {
    id: "opencode-system",
    name: "OpenCode",
    command: "opencode",
    protocol: "acp-stdio",
    description: "连接本机已安装的 OpenCode"
  },
  {
    id: "codebuddy",
    name: "CodeBuddy",
    command: "codebuddy",
    fallbackCommands: ["codebuddy-code", "cbc"],
    envOverrideKey: "NOVEL_STUDIO_CODEBUDDY_BIN",
    protocol: "acp-stdio",
    description: "连接本机已登录的腾讯云 CodeBuddy CLI"
  },
  {
    id: "qoder",
    name: "Qoder",
    command: "qodercli",
    fallbackCommands: ["qoder"],
    envOverrideKey: "NOVEL_STUDIO_QODER_BIN",
    protocol: "acp-stdio",
    description: "连接本机已登录的 Qoder CLI"
  }
];

export interface CliRegistryOptions {
  settingsStore: AppSettingsStore;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

export class CliRegistry {
  private readonly settingsStore: AppSettingsStore;
  private readonly env: NodeJS.ProcessEnv;
  private readonly platform: NodeJS.Platform;
  private readonly pathCache = new Map<string, string | null>();
  private readonly probeCache = new Map<string, CliProbeResult>();

  private readonly agyDriver: AgyCliDriver;
  private readonly codexDriver: CodexCliDriver;
  private readonly claudeDriver: ClaudeCliDriver;
  private readonly codeBuddyDriver: CodeBuddyCliDriver;
  private readonly acpGenericDriver: AcpGenericDriver;
  private readonly headlessTemplateDriver: HeadlessTemplateDriver;

  constructor(options: CliRegistryOptions) {
    this.settingsStore = options.settingsStore;
    this.env = options.env ?? process.env;
    this.platform = options.platform ?? process.platform;
    this.agyDriver = new AgyCliDriver();
    this.codexDriver = new CodexCliDriver(this.env);
    this.claudeDriver = new ClaudeCliDriver(this.env);
    this.codeBuddyDriver = new CodeBuddyCliDriver(this.env);
    this.acpGenericDriver = new AcpGenericDriver();
    this.headlessTemplateDriver = new HeadlessTemplateDriver();
  }

  private resolveBinary(
    cacheKey: string,
    command: string,
    envOverrideKey?: string,
    fallbackCommands?: readonly string[]
  ): string | null {
    const cached = this.pathCache.get(cacheKey);
    if (cached !== undefined) return cached;

    let found: string | null = null;
    const explicitOverride = envOverrideKey ? this.env[envOverrideKey]?.trim() : "";
    if (explicitOverride) {
      // Never silently fall back to PATH default when user explicitly pinned an override path.
      found = resolveCommandBinary(explicitOverride, this.env, this.platform);
      this.pathCache.set(cacheKey, found);
      return found;
    }

    found = resolveCommandBinary(command, this.env, this.platform);
    if (!found && fallbackCommands) {
      for (const fallbackCmd of fallbackCommands) {
        found = resolveCommandBinary(fallbackCmd, this.env, this.platform);
        if (found) break;
      }
    }
    this.pathCache.set(cacheKey, found);
    return found;
  }

  private buildInitialProbe(
    id: string,
    command: string,
    commandPath: string | null,
    curatedModels: readonly CliModelOption[] = [],
    customModels: readonly string[] = [],
    defaultModel?: string,
    envOverrideKey?: string
  ): CliProbeResult {
    const cached = this.probeCache.get(id);
    if (cached && cached.commandPath === commandPath) {
      return {
        ...cached,
        models: mergeModelOptions(mergeCodeBuddyModels(cached.models, curatedModels), customModels),
        defaultModelId: defaultModel ?? cached.defaultModelId
      };
    }

    const models = mergeModelOptions(curatedModels, customModels);
    if (!commandPath) {
      const explicitOverride = envOverrideKey ? this.env[envOverrideKey]?.trim() : "";
      return {
        cliId: id,
        status: "not_installed",
        available: false,
        models,
        defaultModelId: defaultModel ?? models[0]?.id,
        commandPath: null,
        message: explicitOverride
          ? `环境变量 ${envOverrideKey} 指定的路径无效或不可执行：${explicitOverride}`
          : `未检测到 ${command}`
      };
    }

    if (id === "codex" && !hasCodexAuth(this.env)) {
      return {
        cliId: id,
        status: "auth_required",
        available: true,
        authHint: "请在终端运行 codex login 完成登录后重试",
        models,
        defaultModelId: defaultModel ?? models[0]?.id,
        commandPath,
        message: "已安装但未登录"
      };
    }

    if (id === "claude" && !hasClaudeAuth(this.env)) {
      return {
        cliId: id,
        status: "auth_required",
        available: true,
        authHint: "请在终端运行 claude 完成登录后重试",
        models,
        defaultModelId: defaultModel ?? models[0]?.id,
        commandPath,
        message: "已安装但未登录"
      };
    }

    return {
      cliId: id,
      status: "ready",
      available: true,
      models,
      defaultModelId: defaultModel ?? models[0]?.id,
      commandPath,
      message: models.length > 0 ? `可用 · ${models.length} 个模型` : "已连接（可刷新可用模型）"
    };
  }

  listInstances(forceRefresh = false): CliInstanceInfo[] {
    if (forceRefresh) {
      this.pathCache.clear();
    }

    const instances: CliInstanceInfo[] = [];
    for (const preset of PRESET_CLIS) {
      const commandPath = this.resolveBinary(
        `preset:${preset.id}`,
        preset.command,
        preset.envOverrideKey,
        preset.fallbackCommands
      );
      const curatedModels =
        preset.id === "codebuddy" ? readCodeBuddyCustomModels(this.env) : [];
      const probe = this.buildInitialProbe(
        preset.id,
        preset.command,
        commandPath,
        curatedModels,
        [],
        undefined,
        preset.envOverrideKey
      );
      instances.push({
        id: preset.id,
        name: preset.name,
        description: preset.description,
        source: "preset",
        protocol: preset.protocol,
        command: preset.command,
        commandPath,
        available: Boolean(commandPath),
        supportsExpansion: true,
        probe
      });
    }

    const customClis = this.settingsStore.load().customClis ?? [];
    for (const cfg of customClis) {
      const commandPath = this.resolveBinary(`custom:${cfg.id}:${cfg.command}`, cfg.command);
      const probe = this.buildInitialProbe(
        cfg.id,
        cfg.command,
        commandPath,
        [],
        cfg.customModels,
        cfg.defaultModel
      );
      instances.push({
        id: cfg.id,
        name: cfg.name,
        description:
          cfg.description || `自定义本机工具（${cfg.name}）`,
        source: "custom",
        protocol: cfg.protocol,
        command: cfg.command,
        commandPath,
        available: Boolean(commandPath),
        supportsExpansion: true,
        customConfig: cfg,
        probe
      });
    }

    return instances;
  }

  getInstance(id: string, forceRefresh = false): CliInstanceInfo | null {
    const clean = id.trim();
    if (!clean) return null;
    return this.listInstances(forceRefresh).find((item) => item.id === clean) ?? null;
  }

  getDriverForInstance(id: string): CliDriver {
    if (id === "agy") return this.agyDriver;
    if (id === "codex") return this.codexDriver;
    if (id === "claude") return this.claudeDriver;
    if (id === "codebuddy") return this.codeBuddyDriver;
    if (
      id === "gemini" ||
      id === "opencode-system" ||
      id === "qoder"
    ) {
      return this.acpGenericDriver;
    }

    const custom = this.settingsStore.load().customClis?.find((c) => c.id === id);
    if (custom?.protocol === "headless-cli") {
      return this.headlessTemplateDriver;
    }
    return this.acpGenericDriver;
  }

  async probeInstance(id: string, signal?: AbortSignal): Promise<CliProbeResult> {
    const instance = this.getInstance(id, true);
    if (!instance) {
      return {
        cliId: id,
        status: "error",
        available: false,
        models: [],
        commandPath: null,
        message: `未知 CLI 实例: ${id}`
      };
    }

    const driver = this.getDriverForInstance(id);
    const result = await driver.probe(instance, signal);
    this.probeCache.set(id, result);
    return result;
  }

  saveCustomCli(config: CustomCliConfig): CliInstanceInfo[] {
    this.settingsStore.saveCustomCli(config);
    this.pathCache.delete(`custom:${config.id}:${config.command}`);
    this.probeCache.delete(config.id);
    return this.listInstances(true);
  }

  deleteCustomCli(id: string): CliInstanceInfo[] {
    this.settingsStore.deleteCustomCli(id);
    this.probeCache.delete(id);
    return this.listInstances(true);
  }
}

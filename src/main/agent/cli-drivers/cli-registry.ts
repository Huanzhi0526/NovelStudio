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
import { CLAUDE_CURATED_MODELS, ClaudeCliDriver, hasClaudeAuth } from "./claude-driver";
import { CODEX_CURATED_MODELS, CodexCliDriver, hasCodexAuth } from "./codex-driver";
import { HeadlessTemplateDriver } from "./headless-template-driver";
import type { CliDriver } from "./types";

interface PresetCliDefinition {
  id: string;
  name: string;
  command: string;
  envOverrideKey?: string;
  protocol: "acp-stdio" | "headless-cli";
  description: string;
  curatedModels?: readonly CliModelOption[];
}

const PRESET_CLIS: readonly PresetCliDefinition[] = [
  {
    id: "agy",
    name: "Antigravity CLI (agy)",
    command: "agy",
    envOverrideKey: "NOVEL_STUDIO_AGY_BIN",
    protocol: "acp-stdio",
    description: "原生 agy ACP 沙盒对话 + stream-json 无状态扩写（支持模型列表与登录态探测）。"
  },
  {
    id: "codex",
    name: "Codex CLI",
    command: "codex",
    protocol: "headless-cli",
    description: "原生 codex exec --json --sandbox read-only 协议（支持独立扩写与模型选择）。",
    curatedModels: CODEX_CURATED_MODELS
  },
  {
    id: "claude",
    name: "Claude Code CLI",
    command: "claude",
    protocol: "headless-cli",
    description: "原生 claude -p --output-format stream-json 协议（受控 MCP + 禁用原生写盘工具）。",
    curatedModels: CLAUDE_CURATED_MODELS
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    command: "gemini",
    protocol: "acp-stdio",
    description: "本机 Google Gemini CLI（gemini --acp）。"
  },
  {
    id: "opencode-system",
    name: "OpenCode（本机 CLI）",
    command: "opencode",
    protocol: "acp-stdio",
    description: "复用本机已安装的全局 opencode acp（沙盒隔离配置）。"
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
  private readonly acpGenericDriver: AcpGenericDriver;
  private readonly headlessTemplateDriver: HeadlessTemplateDriver;

  constructor(options: CliRegistryOptions) {
    this.settingsStore = options.settingsStore;
    this.env = options.env ?? process.env;
    this.platform = options.platform ?? process.platform;
    this.agyDriver = new AgyCliDriver();
    this.codexDriver = new CodexCliDriver(this.env);
    this.claudeDriver = new ClaudeCliDriver(this.env);
    this.acpGenericDriver = new AcpGenericDriver();
    this.headlessTemplateDriver = new HeadlessTemplateDriver();
  }

  private resolveBinary(cacheKey: string, command: string, envOverrideKey?: string): string | null {
    const cached = this.pathCache.get(cacheKey);
    if (cached !== undefined) return cached;

    let found: string | null = null;
    if (envOverrideKey && this.env[envOverrideKey]?.trim()) {
      found = resolveCommandBinary(this.env[envOverrideKey]!.trim(), this.env, this.platform);
    }
    if (!found) {
      found = resolveCommandBinary(command, this.env, this.platform);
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
    defaultModel?: string
  ): CliProbeResult {
    const cached = this.probeCache.get(id);
    if (cached && cached.commandPath === commandPath) {
      return {
        ...cached,
        models: mergeModelOptions(cached.models, customModels),
        defaultModelId: defaultModel ?? cached.defaultModelId
      };
    }

    const models = mergeModelOptions(curatedModels, customModels);
    if (!commandPath) {
      return {
        cliId: id,
        status: "not_installed",
        available: false,
        models,
        defaultModelId: defaultModel ?? models[0]?.id,
        commandPath: null,
        message: `未检测到 ${command}`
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
      message: models.length > 0 ? `可用 · ${models.length} 个预设模型` : "已检测到可执行文件（可点击探测模型）"
    };
  }

  listInstances(forceRefresh = false): CliInstanceInfo[] {
    if (forceRefresh) {
      this.pathCache.clear();
    }

    const instances: CliInstanceInfo[] = [];
    for (const preset of PRESET_CLIS) {
      const commandPath = this.resolveBinary(`preset:${preset.id}`, preset.command, preset.envOverrideKey);
      const probe = this.buildInitialProbe(
        preset.id,
        preset.command,
        commandPath,
        preset.curatedModels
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
          cfg.description ||
          `自定义 ${cfg.protocol === "acp-stdio" ? "ACP stdio" : "非交互命令行"} CLI (${cfg.command})`,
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
    if (id === "gemini" || id === "opencode-system") return this.acpGenericDriver;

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

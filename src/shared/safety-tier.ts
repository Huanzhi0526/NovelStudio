import type { AiChannelTarget, CliProtocol, ProviderPresetId } from "./agent-types";

export const CLI_DEFAULT_MODEL_ID = "__cli_default__";

export const DEFAULT_MODEL_BY_PROVIDER: Record<ProviderPresetId, string> = {
  deepseek: "deepseek-chat",
  kimi: "moonshot-v1-32k",
  siliconflow: "Qwen/Qwen2.5-72B-Instruct",
  dashscope: "qwen-plus",
  zhipu: "glm-4-plus",
  openrouter: "anthropic/claude-sonnet-4",
  openai: "gpt-4o",
  anthropic: "claude-sonnet-4-20250514",
  gemini: "gemini-2.5-flash",
  ollama: "qwen2.5:14b"
};

export type ChannelSafetyTier = "sandbox-strict" | "external-cli";

export interface ChannelSafetyBadgeInfo {
  tier: ChannelSafetyTier;
  badgeLabel: string;
  summary: string;
  detail: string;
}

export function getDefaultModelForProvider(providerId?: ProviderPresetId): string {
  return (providerId && DEFAULT_MODEL_BY_PROVIDER[providerId]) || "deepseek-chat";
}

export function makeChannelKey(
  target: Pick<AiChannelTarget, "kind" | "connectionId" | "providerId" | "cliInstanceId">
): string {
  if (target.kind === "external-cli") {
    return `external-cli:${target.cliInstanceId?.trim() || "agy"}`;
  }
  const connId = target.connectionId?.trim() || target.providerId || "deepseek";
  return `builtin-pi:${connId}`;
}

export function getChannelSafetyBadge(
  target:
    | Pick<AiChannelTarget, "kind" | "cliInstanceId">
    | {
        resolvedHarness?: string;
        activeTarget?: Pick<AiChannelTarget, "kind" | "cliInstanceId">;
        activeCliProtocol?: CliProtocol;
      }
    | null
    | undefined,
  cliProtocol?: CliProtocol
): ChannelSafetyBadgeInfo {
  const isExternal =
    target &&
    ("kind" in target
      ? target.kind === "external-cli"
      : target.activeTarget
        ? target.activeTarget.kind === "external-cli"
        : Boolean(target.resolvedHarness && target.resolvedHarness !== "builtin-pi"));

  const cliId =
    target && "kind" in target
      ? target.cliInstanceId
      : target?.activeTarget?.cliInstanceId ?? target?.resolvedHarness;

  const effectiveProtocol =
    cliProtocol ??
    (target && "activeCliProtocol" in target ? target.activeCliProtocol : undefined);

  if (isExternal) {
    if (cliId === "codex" || cliId === "claude") {
      return {
        tier: "external-cli",
        badgeLabel: "外部工具协同 · 请留意权限",
        summary: "外部工具协同 · 请留意权限",
        detail:
          "已为该工具启用正文只读保护；外部工具的能力受本机版本与配置影响，审批操作时请留意权限范围。"
      };
    }
    if (effectiveProtocol === "headless-cli") {
      return {
        tier: "external-cli",
        badgeLabel: "自定义命令行工具 · 请留意权限",
        summary: "自定义命令行工具 · 请留意权限",
        detail:
          "当前使用自定义命令行工具独立运行，请确保该工具配置安全且不会误修正文。"
      };
    }
    return {
      tier: "external-cli",
      badgeLabel: "外部工具协同 · 请留意权限",
      summary: "外部工具协同 · 请留意权限",
      detail:
        "已开启正文保护，自动拦截对正文目录的改动；外部工具仍可能请求其他操作权限，确认前请核对。"
    };
  }

  return {
    tier: "sandbox-strict",
    badgeLabel: "内置安全模式 · 正文只读",
    summary: "内置安全模式 · 正文只读",
    detail:
      "内置创作引擎仅可辅助阅读正文与编辑大纲设定，不会直接改动正文章节。"
  };
}

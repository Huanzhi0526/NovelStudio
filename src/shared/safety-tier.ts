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
        badgeLabel: "外部 CLI 协同模式（受控 MCP 已挂载 · 请留意外部工具自身权限）",
        summary: "外部 CLI 协同模式（受控 MCP 已挂载 · 请留意外部工具自身权限）",
        detail:
          "已挂载本地受控 MCP（VaultBookAdapter 硬性禁止写入 正文/）并启用该 CLI 的只读沙盒/禁用原生写盘参数；外部 CLI 自身能力受其本机版本与配置影响，请留意权限边界。"
      };
    }
    if (effectiveProtocol === "headless-cli") {
      return {
        tier: "external-cli",
        badgeLabel: "外部非交互 CLI（未挂载受控 MCP · 请留意外部工具自身权限）",
        summary: "外部非交互 CLI（未挂载受控 MCP · 请留意外部工具自身权限）",
        detail:
          "当前为自定义非交互命令行模板（headless-cli），未挂载受控 MCP 与 ACP 权限回调；命令由本机 CLI 独立执行，请确保该 CLI 配置安全且不误改 正文/。"
      };
    }
    return {
      tier: "external-cli",
      badgeLabel: "外部 CLI 协同模式（受控 MCP 已挂载 · 请留意外部工具自身权限）",
      summary: "外部 CLI 协同模式（受控 MCP 已挂载 · 请留意外部工具自身权限）",
      detail:
        "已挂载本地受控 MCP（VaultBookAdapter 硬性禁止写入 正文/），并在 ACP 权限回调中自动拦截针对 正文/ 的写/改/删与命令请求；外部 CLI 自身可能仍具备工作区文件或终端能力，审批权限时请仔细确认。"
    };
  }

  return {
    tier: "sandbox-strict",
    badgeLabel: "内置受控沙盒 · 正文/ 绝对只读",
    summary: "内置受控沙盒 · 正文/ 绝对只读",
    detail:
      "主进程内置 Pi 创作引擎仅暴露受控沙盒工具，无终端与任意写盘能力，VaultBookAdapter 对 正文/ 执行硬性只读拦截。"
  };
}

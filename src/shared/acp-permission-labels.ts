import type { AcpToolPermissionMode } from "./agent-types";

export interface AcpPermissionModeOption {
  value: AcpToolPermissionMode;
  label: string;
  description: string;
}

export const ACP_TOOL_PERMISSION_SECTION_LABEL = "外部 AI 工具调用权限";

export const ACP_TOOL_PERMISSION_OPTIONS: readonly AcpPermissionModeOption[] = [
  {
    value: "balanced",
    label: "创作省心模式（默认）",
    description: "自动放行知识库检索、只读查阅与联网搜索；写入文件或原生终端命令仍弹窗确认"
  },
  {
    value: "autonomous",
    label: "全自动免打扰",
    description: "严守「正文」只读、系统凭据硬拦截与原生终端边界，其余资料读写与检索工具全程自动放行"
  },
  {
    value: "strict",
    label: "严格逐次确认",
    description: "除内置技能只读查阅外均逐次弹窗确认，可验证的非终端工具支持「本会话始终允许」"
  }
];

export function getAcpPermissionModeLabel(mode: AcpToolPermissionMode): string {
  return (
    ACP_TOOL_PERMISSION_OPTIONS.find((opt) => opt.value === mode)?.label ??
    ACP_TOOL_PERMISSION_OPTIONS[0].label
  );
}

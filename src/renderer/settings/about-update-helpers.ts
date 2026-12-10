import type { UpdateChannelMode } from "../../shared/types";
import type { FlatSelectOption } from "../components/ui";

export const CHANNEL_MODE_OPTIONS: readonly FlatSelectOption[] = [
  {
    value: "auto",
    label: "智能加速（推荐）",
    description: "官网主源 → 国内加速镜像池 → GitHub 官方源，强制 SHA-512 核验"
  },
  {
    value: "github-direct",
    label: "仅 GitHub 官方源",
    description: "跳过所有第三方加速节点，全程直连 GitHub 官方服务器"
  },
  {
    value: "official-custom",
    label: "仅官网主源（huanzhi.me）",
    description: "仅连接内置官网主源 huanzhi.me 或已填写的自定义官网地址，不请求 GitHub，国内检查更新最快"
  }
];

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export function formatDateTime(iso?: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  });
}

export function formatPlatformLabel(platform?: NodeJS.Platform, arch?: string): string {
  const osName =
    platform === "win32"
      ? "Windows"
      : platform === "darwin"
        ? "macOS"
        : platform === "linux"
          ? "Linux"
          : platform ?? "Desktop";
  return arch ? `${osName} (${arch})` : osName;
}

export function getChannelModeDisplayName(mode?: UpdateChannelMode): string {
  switch (mode) {
    case "official-custom":
      return "仅官网主源（huanzhi.me）";
    case "github-direct":
      return "仅 GitHub 官方源";
    case "auto":
    default:
      return "智能加速（三级回退）";
  }
}

import {
  CLI_DEFAULT_MODEL_ID,
  type ApiConnectionState,
  type AppSettings,
  type AssistantActiveDocument,
  type AssistantRuntimeState,
  type CliInstanceInfo
} from "../../shared/types";
import { useWorkspaceStore } from "../stores/workspace-store";

export interface SlashCommandDef {
  cmd: string;
  desc: string;
  needsArg?: boolean;
}

export const SLASH_COMMANDS: readonly SlashCommandDef[] = [
  { cmd: "/search", desc: "检索本地参考书架", needsArg: true },
  { cmd: "/compact", desc: "压缩当前会话并写入创作日志" },
  { cmd: "/clear", desc: "归档日志并开启新对话" },
  { cmd: "/status", desc: "查看当前通道、模型与本书状态" },
  { cmd: "/memory", desc: "查看或更新本书记忆" },
  { cmd: "/log", desc: "查看最近 5 条创作日志" },
  { cmd: "/init", desc: "检查并初始化本书记忆文件" }
];

export function resolveCurrentTargetInfo(
  runtime: AssistantRuntimeState | null,
  appSettings: AppSettings | null | undefined,
  apiConnections: readonly ApiConnectionState[],
  clis: readonly CliInstanceInfo[]
): { signature: string; label: string; hasModel: boolean } {
  if (runtime?.currentTargetSignature) {
    return {
      signature: runtime.currentTargetSignature,
      label: runtime.currentTargetLabel || runtime.activeModel || "当前模型",
      hasModel: true
    };
  }
  const raw = appSettings?.assistantTarget;
  if (raw?.kind === "external-cli") {
    const cliId = raw.cliInstanceId?.trim() || "agy";
    const cli = clis.find((c) => c.id === cliId);
    const modelId = raw.modelId?.trim() || CLI_DEFAULT_MODEL_ID;
    const modelLabel =
      modelId === CLI_DEFAULT_MODEL_ID
        ? cli?.probe.defaultModelId
          ? `默认 (${cli.probe.defaultModelId})`
          : "CLI 默认模型"
        : modelId;
    return {
      signature: `external-cli:${cliId}:${modelId}`,
      label: `${cli?.name ?? cliId} (${modelLabel})`,
      hasModel: true
    };
  }

  const fallbackConn = apiConnections[0];
  const connId =
    raw?.connectionId?.trim() ||
    raw?.providerId ||
    appSettings?.activeProviderId ||
    fallbackConn?.id ||
    "builtin";
  const conn = apiConnections.find((c) => c.id === connId);
  const modelId = raw?.modelId?.trim() || conn?.defaultModel || conn?.enabledModels[0] || "";
  return {
    signature: `builtin-pi:${connId}:${modelId}`,
    label: `${conn?.name ?? connId} (${modelId || "未选择模型"})`,
    hasModel: Boolean(modelId)
  };
}

export function buildActiveDocumentPayload(
  activeRelPath: string | null
): AssistantActiveDocument | undefined {
  if (!activeRelPath) return undefined;
  const ws = useWorkspaceStore.getState();
  const buf = ws.openFiles[activeRelPath];
  if (!buf || buf.loading || buf.error) return undefined;

  const raw = buf.content;
  const head = ws.viewStates[activeRelPath]?.head ?? 0;
  const clampedHead = Math.max(0, Math.min(head, raw.length));
  const maxTransferChars = 3600;
  if (raw.length <= maxTransferChars) {
    const cursorLine = raw.slice(0, clampedHead).split("\n").length;
    return {
      relPath: activeRelPath,
      content: raw,
      cursorLine,
      startLine: 1,
      dirty: buf.dirty
    };
  }

  const half = Math.floor(maxTransferChars / 2);
  let winStart = Math.max(0, clampedHead - half);
  let winEnd = Math.min(raw.length, winStart + maxTransferChars);
  winStart = Math.max(0, winEnd - maxTransferChars);
  const prevNl = winStart > 0 ? raw.lastIndexOf("\n", winStart) : -1;
  if (prevNl >= 0 && winStart - prevNl < 200) winStart = prevNl + 1;
  const nextNl = raw.indexOf("\n", winEnd);
  if (nextNl >= 0 && nextNl - winEnd < 200) winEnd = nextNl;
  const startLine = raw.slice(0, winStart).split("\n").length;
  const relCursorLine = raw.slice(winStart, clampedHead).split("\n").length;
  return {
    relPath: activeRelPath,
    content: raw.slice(winStart, winEnd),
    cursorLine: relCursorLine,
    startLine,
    dirty: buf.dirty
  };
}

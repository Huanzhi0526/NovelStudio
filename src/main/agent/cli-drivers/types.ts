import type {
  AssistantToolStep,
  CliInstanceInfo,
  CliProbeResult,
  ReasoningEffortLevel
} from "../../../shared/types";
import type { AcpClient, AcpPermissionOutcome, AcpPermissionParams } from "../acp-client";

export interface CliDriverTurnInput {
  instance: CliInstanceInfo;
  modelId: string;
  reasoningEffort?: ReasoningEffortLevel;
  systemPrompt: string;
  historyMessages?: Array<{ role: "user" | "assistant"; content: string }>;
  userPrompt: string;
  cwd: string;
  bookRoot: string | null;
  mcpUrl: string;
  mcpToken: string;
  signal: AbortSignal;
  existingClient?: AcpClient | null;
  existingSessionId?: string | null;
  onAcpClientCreated?: (client: AcpClient, sessionId: string) => void;
  onAcpClientRetired?: () => void;
  onDelta: (delta: string) => void;
  onThought: (delta: string) => void;
  onToolStep: (step: AssistantToolStep) => void;
  onPermissionRequest: (params: AcpPermissionParams) => Promise<AcpPermissionOutcome>;
  opencodeEnvVars?: Record<string, string>;
}

export interface CliDriverExpansionInput {
  instance: CliInstanceInfo;
  modelId: string;
  reasoningEffort?: ReasoningEffortLevel;
  systemPrompt: string;
  userPayloadJson: string;
  scratchCwd: string;
  signal: AbortSignal;
  onChunk: (delta: string) => void;
  opencodeEnvVars?: Record<string, string>;
}

export function formatExternalCliPrompt(params: {
  systemPrompt?: string;
  historyMessages?: Array<{ role: "user" | "assistant"; content: string }>;
  userPrompt: string;
}): string {
  const parts: string[] = [];
  if (params.systemPrompt?.trim()) {
    parts.push(`<system_instructions>\n${params.systemPrompt.trim()}\n</system_instructions>`);
  }
  const history = (params.historyMessages ?? []).slice(-12);
  if (history.length > 0) {
    const lines: string[] = ["【最近对话历史】"];
    let budget = 8_000;
    const collected: string[] = [];
    for (let i = history.length - 1; i >= 0 && budget > 0; i--) {
      const m = history[i];
      const roleLabel = m.role === "user" ? "作者" : "助手";
      const snippet = m.content.trim().slice(0, 1200);
      if (!snippet) continue;
      const entry = `${roleLabel}：${snippet}`;
      collected.unshift(entry);
      budget -= entry.length;
    }
    if (collected.length > 0) {
      lines.push(...collected);
      parts.push(lines.join("\n\n"));
    }
  }
  parts.push(`<user_turn>\n【作者本轮消息】\n${params.userPrompt}\n</user_turn>`);
  return parts.join("\n\n");
}

export interface CliDriver {
  probe(instance: CliInstanceInfo, signal?: AbortSignal): Promise<CliProbeResult>;
  runChatTurn(input: CliDriverTurnInput): Promise<{ text: string; thought: string }>;
  runExpansion(
    input: CliDriverExpansionInput
  ): Promise<{ text: string; model?: string; provider?: string }>;
}

export function assertSafeCliModelId(modelId: string): string {
  const clean = modelId.trim();
  if (!clean) return "";
  if (clean.length > 160 || clean.startsWith("-") || /[\x00-\x1f\x7f\s]/.test(clean)) {
    throw new Error(`模型名称包含不安全字符或格式无效：${clean.slice(0, 64)}`);
  }
  return clean;
}

const STRIPPED_SECRET_ENV_KEYS = new Set([
  "NOVEL_STUDIO_PROVIDER_KEY",
  "NOVEL_STUDIO_MCP_TOKEN",
  "DEEPSEEK_API_KEY",
  "MOONSHOT_API_KEY",
  "SILICONFLOW_API_KEY",
  "DASHSCOPE_API_KEY",
  "ZHIPU_API_KEY",
  "OPENROUTER_API_KEY"
]);

/**
 * Builds a clean child environment for external CLIs without leaking Novel Studio
 * internal provider keys or Electron node-run flags.
 */
export function buildExternalCliEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  extraEnv?: Record<string, string | undefined>,
  stripPrefixes?: readonly string[]
): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...baseEnv };
  for (const key of Object.keys(merged)) {
    const upper = key.toUpperCase();
    if (STRIPPED_SECRET_ENV_KEYS.has(upper)) {
      delete merged[key];
      continue;
    }
    if (stripPrefixes?.some((p) => key.toLowerCase().startsWith(p.toLowerCase()))) {
      delete merged[key];
    }
  }
  delete merged.ELECTRON_RUN_AS_NODE;

  if (extraEnv) {
    for (const [k, v] of Object.entries(extraEnv)) {
      if (v === undefined) delete merged[k];
      else merged[k] = v;
    }
  }

  const existing = [merged.NO_PROXY, merged.no_proxy]
    .filter(Boolean)
    .join(",")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const host of ["127.0.0.1", "localhost", "::1"]) {
    if (!existing.includes(host)) existing.push(host);
  }
  const bypass = existing.join(",");
  merged.NO_PROXY = bypass;
  merged.no_proxy = bypass;
  return merged;
}

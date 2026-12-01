import type { spawn } from "node:child_process";

export class AcpClientError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "AcpClientError";
    this.code = code;
  }
}

export interface AcpMcpServerConfig {
  type: "http";
  name: string;
  url: string;
  headers?: Array<{ name: string; value: string }>;
}

export interface AcpSessionUpdate {
  sessionUpdate?: string;
  content?: { type?: string; text?: string };
  toolCallId?: string;
  title?: string;
  kind?: string;
  status?: string;
  rawInput?: unknown;
  rawOutput?: unknown;
  locations?: Array<{ path?: string }>;
  used?: number;
  size?: number;
  availableCommands?: Array<{ name?: string; description?: string }>;
}

export interface AcpPermissionParams {
  sessionId?: string;
  toolCall?: {
    toolCallId?: string;
    name?: string;
    title?: string;
    kind?: string;
    rawInput?: unknown;
    locations?: Array<{ path?: string }>;
  };
  options?: Array<{ optionId: string; name: string; kind: string }>;
}

export type AcpPermissionOutcome =
  | { outcome: "selected"; optionId: string }
  | { outcome: "cancelled" };

export interface AcpClientOptions {
  command: string;
  args: string[];
  cwd: string;
  env?: Record<string, string | undefined>;
  /** When true, `env` is used as the complete child environment without re-merging `process.env`. */
  useExactEnv?: boolean;
  stripEnvPrefixes?: readonly string[];
  initializeTimeoutMs?: number;
  requestTimeoutMs?: number;
  spawnImpl?: typeof spawn;
  onUpdate?: (sessionId: string, update: AcpSessionUpdate) => void;
  onPermissionRequest?: (params: AcpPermissionParams) => Promise<AcpPermissionOutcome>;
  onStderr?: (chunk: string) => void;
}

export function buildAcpChildEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  extraEnv?: Record<string, string | undefined>,
  stripEnvPrefixes?: readonly string[]
): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...baseEnv };
  if (stripEnvPrefixes && stripEnvPrefixes.length > 0) {
    const lowerPrefixes = stripEnvPrefixes.map((p) => p.toLowerCase()).filter(Boolean);
    if (lowerPrefixes.length > 0) {
      for (const k of Object.keys(merged)) {
        const lowerKey = k.toLowerCase();
        if (lowerPrefixes.some((prefix) => lowerKey.startsWith(prefix))) {
          delete merged[k];
        }
      }
    }
  }
  if (extraEnv) {
    for (const [k, v] of Object.entries(extraEnv)) {
      if (v === undefined) delete merged[k];
      else merged[k] = v;
    }
  }
  delete merged.ELECTRON_RUN_AS_NODE;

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

export type ProviderPresetId =
  | "deepseek"
  | "kimi"
  | "siliconflow"
  | "dashscope"
  | "zhipu"
  | "openrouter"
  | "openai"
  | "anthropic"
  | "gemini"
  | "ollama";

export type ProviderProtocol = "openai" | "anthropic";

export interface ProviderPreset {
  id: ProviderPresetId;
  name: string;
  subtitle: string;
  protocol: ProviderProtocol;
  defaultBaseUrl: string;
  defaultModel: string;
  suggestedModels: string[];
  apiKeyOptional?: boolean;
  docHint?: string;
}

export interface ProviderCustomConfig {
  baseUrl?: string;
  model?: string;
}

export interface ProviderProfileState {
  id: ProviderPresetId;
  name: string;
  subtitle: string;
  protocol: ProviderProtocol;
  defaultBaseUrl: string;
  defaultModel: string;
  suggestedModels: string[];
  apiKeyOptional: boolean;
  docHint?: string;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  maskedApiKey: string | null;
}

export interface ProviderSavePayload {
  providerId: ProviderPresetId;
  apiKey?: string;
  clearApiKey?: boolean;
  baseUrl?: string;
  model?: string;
  setActive?: boolean;
  applyTo?: "assistant" | "expansion" | "both" | "none";
}

export type CliProtocol = "acp-stdio" | "headless-cli";

export type AiChannelSlot = "assistant" | "expansion";

export type ReasoningEffortLevel =
  | "default"
  | "off"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max"
  | "ultra";

export type ApiProtocolKind = "openai" | "anthropic" | "gemini" | "ollama";

export interface ApiConnectionConfig {
  id: string;
  name: string;
  protocol: ApiProtocolKind;
  baseUrl: string;
  enabledModels: string[];
  defaultModel: string;
  apiKeyOptional?: boolean;
}

export interface ApiConnectionState extends ApiConnectionConfig {
  hasApiKey: boolean;
  maskedApiKey: string | null;
}

export interface ApiConnectionSavePayload {
  id?: string;
  name: string;
  protocol: ApiProtocolKind;
  baseUrl: string;
  apiKey?: string;
  clearApiKey?: boolean;
  enabledModels: string[];
  defaultModel: string;
  apiKeyOptional?: boolean;
  applyTo?: "assistant" | "expansion" | "both" | "none";
}

export interface ApiFetchModelsResult {
  models: string[];
  message?: string;
}

export interface ApiConnectionTestResult {
  ok: boolean;
  connectionId?: string;
  model: string;
  latencyMs: number;
  message: string;
  errorCode?: string;
}

export interface NormalizedModelOption {
  id: string;
  name: string;
  description?: string;
  supportedEfforts?: ReasoningEffortLevel[];
  defaultEffort?: ReasoningEffortLevel;
  isDefault?: boolean;
  variantIdByEffort?: Partial<Record<ReasoningEffortLevel, string>>;
}

export interface AiChannelTarget {
  kind: "builtin-pi" | "external-cli";
  connectionId?: string;
  providerId?: ProviderPresetId;
  cliInstanceId?: string;
  modelId: string;
  reasoningEffort?: ReasoningEffortLevel;
  options?: Record<string, string | boolean>;
}

export interface CustomCliConfig {
  id: string;
  name: string;
  command: string;
  protocol: CliProtocol;
  args: string[];
  expansionArgs?: string[];
  envVars?: Record<string, string>;
  customModels: string[];
  defaultModel?: string;
  description?: string;
}

export interface CliModelOption {
  id: string;
  name: string;
  description?: string;
  source: "probed" | "curated" | "custom";
  supportedEfforts?: ReasoningEffortLevel[];
  defaultEffort?: ReasoningEffortLevel;
  isDefault?: boolean;
}

export type CliProbeStatus = "ready" | "not_installed" | "auth_required" | "error";

export interface CliProbeResult {
  cliId: string;
  status: CliProbeStatus;
  available: boolean;
  authHint?: string;
  models: CliModelOption[];
  defaultModelId?: string;
  version?: string;
  commandPath?: string | null;
  message?: string;
  probedAt?: string;
}

export interface CliInstanceInfo {
  id: string;
  name: string;
  description: string;
  source: "preset" | "custom";
  protocol: CliProtocol;
  command: string;
  commandPath: string | null;
  available: boolean;
  supportsExpansion: boolean;
  customConfig?: CustomCliConfig;
  probe: CliProbeResult;
}

export interface ProviderTestResult {
  ok: boolean;
  providerId: ProviderPresetId;
  model: string;
  latencyMs: number;
  message: string;
  errorCode?: string;
}

export type HarnessId =
  | "auto"
  | "builtin-pi"
  | "opencode-system"
  | "gemini"
  | "claude"
  | "codex"
  | "agy"
  | "codebuddy"
  | "qoder";

export type ResolvedHarnessId = Exclude<HarnessId, "auto"> | "custom-cli";

export interface HarnessDetectionInfo {
  id: ResolvedHarnessId;
  name: string;
  available: boolean;
  commandPath: string | null;
  source: "builtin-pi" | "system";
  description: string;
  detail?: string;
  supportsAcp: boolean;
}

export interface ActiveHarnessConfig {
  selectedHarness: HarnessId;
  resolvedHarness: ResolvedHarnessId;
  harnesses: HarnessDetectionInfo[];
}

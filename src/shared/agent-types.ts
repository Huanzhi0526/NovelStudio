import type {
  ExpansionTargetLength,
  SelectionQuickAction
} from "./editor-types";
import type { KbCitation } from "./kb-types";
import type { ReferenceSearchResult } from "./m5-types";
import type { ExpansionTriggerSyntax, LineDiffOp, ToolStepLike } from "./types";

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

export interface AssistantActiveDocument {
  relPath: string;
  content: string;
  cursorLine?: number;
  startLine?: number;
  dirty?: boolean;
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

export interface SkillPackageInfo {
  id: string;
  name: string;
  description: string;
  path: string;
  files: string[];
  enabledGlobally: boolean;
  enabledForBook: boolean | null;
  effectiveEnabled: boolean;
}

export interface SkillsOverviewState {
  skillsDir: string;
  skills: SkillPackageInfo[];
}

export interface AssistantToolStep extends ToolStepLike {}

export interface AssistantFileChange {
  changeId: string;
  relPath: string;
  existedBefore: boolean;
  addedLines: number;
  removedLines: number;
  diffLines: LineDiffOp[];
  undone?: boolean;
  summary?: string;
}

export interface AssistantAttachmentRef {
  filePath: string;
  startLine: number;
  endLine: number;
  preview: string;
}

export interface AssistantHandoffMeta {
  fromLabel: string;
  toLabel: string;
  omittedCount: number;
  handoffSummary?: string;
}

export interface AssistantMessage {
  id: string;
  kind: "chat" | "compact" | "system" | "handoff";
  role: "user" | "assistant" | "system";
  text: string;
  createdAt: string;
  thought?: string;
  toolSteps?: AssistantToolStep[];
  fileChanges?: AssistantFileChange[];
  mentions?: string[];
  attachments?: AssistantAttachmentRef[];
  referenceSearch?: ReferenceSearchResult;
  kbCitations?: KbCitation[];
  handoffMeta?: AssistantHandoffMeta;
}

export interface AssistantThreadSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  modelId?: string;
}

export interface AssistantThreadDetail {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  modelId?: string;
  lastTargetSignature?: string;
  lastTargetLabel?: string;
  acpSessionId: string | null;
  compactedSummary: string;
  messages: AssistantMessage[];
}

export interface AssistantCheckpoint {
  changeId: string;
  threadId: string;
  relPath: string;
  existedBefore: boolean;
  beforeContent: string;
  afterContent: string;
  addedLines: number;
  removedLines: number;
  diffLines: LineDiffOp[];
  undone: boolean;
  summary: string;
  createdAt: string;
}

export interface AssistantPermissionOption {
  optionId: string;
  name: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always" | string;
}

export interface AssistantPermissionPrompt {
  id: string;
  title: string;
  toolName?: string;
  targetPath?: string;
  inputPreview?: string;
  options: AssistantPermissionOption[];
}

export interface AssistantRuntimeState {
  bookKey: string;
  bookId: string;
  bookRoot: string | null;
  bookTitle: string;
  activeThreadId: string;
  threads: AssistantThreadSummary[];
  activeThread: AssistantThreadDetail;
  busy: boolean;
  requestId: string | null;
  activity: string;
  partial: string;
  partialThought: string;
  liveToolSteps: AssistantToolStep[];
  liveFileChanges: AssistantFileChange[];
  permissions: AssistantPermissionPrompt[];
  activeHarness: HarnessId;
  resolvedHarness: ResolvedHarnessId;
  activeProviderId: ProviderPresetId;
  activeModel: string;
  activeTarget?: AiChannelTarget;
  activeChannelLabel?: string;
  currentTargetSignature?: string;
  currentTargetLabel?: string;
  activeCliProtocol?: CliProtocol;
  activeKbCount?: number;
  lastError: { code?: string; message: string } | null;
  pendingScopeSync: boolean;
}

export type AssistantStreamEvent =
  | {
      bookKey: string;
      type: "snapshot" | "done";
      state: AssistantRuntimeState;
    }
  | {
      bookKey: string;
      type: "delta";
      requestId: string;
      delta: string;
      partial: string;
    }
  | {
      bookKey: string;
      type: "thought";
      requestId: string;
      delta: string;
      partialThought: string;
    }
  | {
      bookKey: string;
      type: "tool_step";
      requestId: string;
      activity: string;
      steps: AssistantToolStep[];
    }
  | {
      bookKey: string;
      type: "file_change";
      requestId: string;
      fileChanges: AssistantFileChange[];
    }
  | {
      bookKey: string;
      type: "permission";
      permissions: AssistantPermissionPrompt[];
    }
  | {
      bookKey: string;
      type: "error";
      requestId?: string;
      error: string;
      code?: string;
      state?: AssistantRuntimeState;
    };

export interface ExpansionStreamEvent {
  requestId: string;
  chunk: string;
  accumulated: string;
  done?: boolean;
}

export interface AssistantBookScopePayload {
  bookId?: string;
  bookRoot?: string | null;
  bookTitle?: string;
}

export interface AssistantSendPayload extends AssistantBookScopePayload {
  threadId?: string;
  text: string;
  mentions?: string[];
  attachments?: Array<{
    relPath: string;
    startLine: number;
    endLine: number;
    text: string;
  }>;
  activeDocument?: AssistantActiveDocument;
  kbPriorityEnabled?: boolean;
  modelId?: string;
  requestId?: string;
}

export interface ExpansionGlobalPreferences {
  syntax: ExpansionTriggerSyntax;
  prefix: string;
  quickMode: boolean;
  defaultLength: ExpansionTargetLength;
  autoIncludeMaterials: boolean;
  selectionQuickActions?: SelectionQuickAction[];
}

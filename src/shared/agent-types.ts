import type {
  ExpansionTargetLength,
  SelectionQuickAction
} from "./editor-types";
import type { KbCitation } from "./kb-types";
import type { ReferenceSearchResult } from "./m5-types";
import type { ExpansionTriggerSyntax, LineDiffOp, ToolStepLike } from "./types";
import type {
  AssistantManuscriptPermissionState,
  AssistantModeSpec
} from "./assistant-mode-types";
import type {
  AiChannelTarget,
  CliProtocol,
  HarnessId,
  ProviderPresetId,
  ResolvedHarnessId
} from "./agent-channel-types";

export * from "./agent-channel-types";
export * from "./assistant-mode-types";

export interface AssistantActiveDocument {
  relPath: string;
  content: string;
  cursorLine?: number;
  startLine?: number;
  dirty?: boolean;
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
  builtInPreset?: boolean;
  customizedFromPreset?: boolean;
  presetModeId?: string;
}

export interface SkillsOverviewState {
  skillsDir: string;
  skills: SkillPackageInfo[];
}

export interface AssistantToolStep extends ToolStepLike {}

export interface AssistantFileChange {
  changeId: string;
  relPath: string;
  renamedFrom?: string;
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
  modeId?: string;
  lastTargetSignature?: string;
  lastTargetLabel?: string;
  acpSessionId: string | null;
  compactedSummary: string;
  messages: AssistantMessage[];
}

export interface AssistantCheckpointRelatedFile {
  relPath: string;
  existedBefore: boolean;
  beforeContent: string;
  afterContent: string;
}

export interface AssistantCheckpoint {
  changeId: string;
  threadId: string;
  bookRoot?: string;
  origin?: "controlled-tool";
  pending?: boolean;
  opKind?: "write" | "rename";
  relPath: string;
  renamedFrom?: string;
  tempRenamePath?: string;
  existedBefore: boolean;
  beforeContent: string;
  afterContent: string;
  relatedFiles?: AssistantCheckpointRelatedFile[];
  addedLines: number;
  removedLines: number;
  diffLines: LineDiffOp[];
  undone: boolean;
  summary: string;
  createdAt: string;
}

export type AcpToolPermissionMode = "balanced" | "autonomous" | "strict";

export const DEFAULT_ACP_TOOL_PERMISSION_MODE: AcpToolPermissionMode = "balanced";

export function normalizeAcpToolPermissionMode(raw: unknown): AcpToolPermissionMode {
  return raw === "autonomous" || raw === "strict" || raw === "balanced"
    ? raw
    : DEFAULT_ACP_TOOL_PERMISSION_MODE;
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
  /** Whether this permission request can safely be memorized for the current session. */
  canRememberForSession?: boolean;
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
  activeModeId?: string;
  modes?: AssistantModeSpec[];
  manuscriptEditPermission?: AssistantManuscriptPermissionState;
  acpToolPermissionMode?: AcpToolPermissionMode;
  manuscriptWriteChannelSupported?: boolean;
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
  modeId?: string;
  modelId?: string;
  requestId?: string;
}

export interface ExpansionGlobalPreferences {
  syntax: ExpansionTriggerSyntax;
  prefix: string;
  quickMode: boolean;
  defaultLength: ExpansionTargetLength;
  autoIncludeMaterials: boolean;
  stylePrompt?: string;
  selectionQuickActions?: SelectionQuickAction[];
}

import type {
  AssistantBookScopePayload,
  AssistantFileChange,
  AssistantPermissionOption,
  AssistantPermissionPrompt,
  AssistantRuntimeState,
  AssistantStreamEvent,
  AssistantToolStep,
  BoardChangedEvent,
  FileWriteSnapshot,
  HarnessId,
  KbCitation,
  ResolvedHarnessId
} from "../../shared/types";
import type { BookTimeMachineService } from "../book/time-machine";
import type { VaultBookAdapter } from "../book/vault-book-adapter";
import type { ApiConnectionManager } from "../llm/api-connection-manager";
import type { ProviderManager } from "../llm/provider-presets";
import type { KbConnectorStore } from "../reference/kb-connector-store";
import type { KnowledgeBaseStore } from "../reference/kb-mount-manager";
import type { AppSettingsStore } from "../workspace/app-settings-store";
import type { AcpClient, AcpPermissionOutcome } from "./acp-client";
import type { AssistantModeStore } from "./assistant-mode-store";
import type { ManuscriptPermissionStore } from "./manuscript-permission-store";
import type { CliRegistry } from "./cli-drivers/cli-registry";
import type { HarnessRegistry } from "./harness-registry";
import type { McpHttpServer } from "./mcp-server";
import type { ReferenceProvider, ToolExecutionContext } from "./mcp-tools";
import type { AssistantSessionStore } from "./session-store";
import type { SkillsManager } from "./skills-manager";

export const GLOBAL_BOOK_KEY = "__global__";

export interface PendingPermissionEntry {
  prompt: AssistantPermissionPrompt;
  options: AssistantPermissionOption[];
  resolve: (outcome: AcpPermissionOutcome) => void;
  approvalKey?: string | null;
  policyEpoch?: number;
  turnRequestId?: string | null;
  capturedMode?: import("../../shared/types").AcpToolPermissionMode;
}

export interface BookEntry {
  bookKey: string;
  bookId: string;
  bookRoot: string | null;
  bookTitle: string;
  adapter: VaultBookAdapter | null;
  store: AssistantSessionStore;
  mcpServer: McpHttpServer | null;
  acpClient: AcpClient | null;
  acpSessionId: string | null;
  acpHarnessId: string | null;
  acpLaunchFingerprint: string | null;
  acpMcpGrantToken?: string | null;
  acpMcpGrantRevoke?: (() => void) | null;
  acpPolicyEpoch?: number;
  busy: boolean;
  mutating: boolean;
  requestId: string | null;
  turnController: AbortController | null;
  activeTurnToken: symbol | null;
  activeTurnThreadId: string | null;
  activeTurnAllowManuscriptWrite: boolean;
  activeTurnEffectiveSkillIds: string[];
  activity: string;
  partial: string;
  partialThought: string;
  liveToolSteps: AssistantToolStep[];
  liveFileChanges: AssistantFileChange[];
  liveKbCitations: KbCitation[];
  pendingPermissions: Map<string, PendingPermissionEntry>;
  sessionApprovedToolKeys?: Set<string>;
  lastError: { code?: string; message: string } | null;
  pendingScopeSync: boolean;
  sessionManuscriptWriteAllowed?: boolean;
}

export interface AssistantServiceOptions {
  userDataDir: string;
  settingsStore: AppSettingsStore;
  providerManager: ProviderManager;
  apiConnectionManager?: ApiConnectionManager;
  harnessRegistry: HarnessRegistry;
  cliRegistry?: CliRegistry;
  skillsManager: SkillsManager;
  modeStore?: AssistantModeStore;
  manuscriptPermissionStore?: ManuscriptPermissionStore;
  timeMachineService?: BookTimeMachineService | null;
  referenceProvider?: ReferenceProvider | null;
  kbStore?: KnowledgeBaseStore | null;
  kbConnectorStore?: KbConnectorStore | null;
  resolveAuthorizedBookScope?: (
    scope?: AssistantBookScopePayload
  ) => AssistantBookScopePayload | undefined;
  onEvent?: (event: AssistantStreamEvent) => void;
  onBoardChanged?: (event: BoardChangedEvent) => void;
  onFileRenamed?: (event: {
    bookId: string;
    bookRoot: string;
    oldRelPath: string;
    newRelPath: string;
  }) => void;
}

export interface AssistantCommandDeps {
  providerManager: ProviderManager;
  apiConnectionManager?: ApiConnectionManager;
  resolveCompactConnection?: () => import("../llm/pi-model-factory").PiModelConnectionInput | null;
  skillsManager: SkillsManager;
  signal?: AbortSignal;
  resolveHarness: () => { selected: HarnessId; resolved: ResolvedHarnessId };
  createToolContext: (entry: BookEntry) => ToolExecutionContext;
  buildRuntimeState: (entry: BookEntry) => AssistantRuntimeState;
  closeEntryAcp: (entry: BookEntry) => Promise<void>;
  newThread: (entry: BookEntry) => Promise<AssistantRuntimeState> | AssistantRuntimeState;
  emit: (event: AssistantStreamEvent) => void;
  recordCheckpoint: (
    entry: BookEntry,
    snap: FileWriteSnapshot,
    summary: string
  ) => AssistantFileChange;
}

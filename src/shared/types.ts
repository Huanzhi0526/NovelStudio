export type WorkspaceMode = "vault" | "single-book";

export const THEME_MODES = ["cornflower", "bamboo", "iris", "light", "sepia", "dark"] as const;

export type ThemeMode = (typeof THEME_MODES)[number];

export function isThemeMode(value: unknown): value is ThemeMode {
  return typeof value === "string" && (THEME_MODES as readonly string[]).includes(value);
}

export type MaterialKind = "outline" | "character" | "setting";

export interface BookContextInfo {
  id: string;
  title: string;
  bookRoot: string;
  workspaceMode: WorkspaceMode;
}

export interface MaterialCandidate {
  path: string;
  name: string;
  rawContent: string;
  aliases?: string[];
  frontmatterKind?: unknown;
}

export interface ResolvedMaterial {
  path: string;
  name: string;
  kind: MaterialKind;
  title: string;
  excerpt: string;
  score: number;
  matchedBy: "wikilink" | "mention" | "manual" | "fallback";
  selected: boolean;
}

export type {
  BoardPatchOp,
  BookVisualBoard,
  BookVisualBoardV1,
  BookVisualBoardV2,
  CurvePoint,
  CurveSeries,
  OutlinePresetData,
  OutlinePresetDirItem,
  OutlinePresetFileItem,
  OutlinePresetTreeItem,
  OutlineTreeNode,
  StoryBoardEdge,
  StoryBoardNode,
  StoryCanvasCardPlacement,
  StoryCanvasFrame,
  StoryCanvasPage,
  StoryCanvasPageV2,
  StoryEdgeStyle,
  StoryNodeKind,
  StoryScratchCard,
  StorylineCard,
  StorylineEdge,
  StorylineLane
} from "./board-types";
export { MAX_STORY_GROUP_DEPTH } from "./board-types";

export {
  BOOK_CARD_COLORS,
  isBookCardColor,
  normalizeCardColor,
  type BookCard,
  type BookCardChangedEvent,
  type BookCardColor,
  type BookCardCollection,
  type BookCardOrigin,
  type BookCardUpsertInput,
  type ExportCardToMdResult
} from "./card-types";

export interface BookOrderConfig {
  version: 1;
  updatedAt: string;
  orderByDir: Record<string, string[]>;
}

export interface BookPreferences {
  version: 1;
  dailyWordGoal: number;
  firstLineIndent: boolean;
  entityHighlightEnabled: boolean;
  typewriterMode: boolean;
  theme?: ThemeMode;
  coverPresetId?: string;
}

export interface LineDiffOp {
  type: "context" | "add" | "del";
  text: string;
}

export interface LineDiffResult {
  addedLines: number;
  removedLines: number;
  diffLines: LineDiffOp[];
}

export interface DiffSegment {
  text: string;
  changed: boolean;
}

export interface ToolStepLike {
  id: string;
  tool: string;
  label: string;
  targetPath?: string;
  status: "running" | "done" | "error";
  detail?: string;
  durationMs?: number;
}

export type CollapsedToolStep<T extends ToolStepLike = ToolStepLike> = T & {
  count: number;
};

export type ExpansionTriggerSyntax = "paren" | "double" | "prefixed";

export interface ExpansionSyntaxOptions {
  syntax?: ExpansionTriggerSyntax;
  prefix?: string;
}

export interface ExpansionMatch {
  from: number;
  to: number;
  prompt: string;
}

export interface FileWriteSnapshot extends LineDiffResult {
  relPath: string;
  renamedFrom?: string;
  opKind?: "write" | "rename";
  relatedFiles?: Array<{
    relPath: string;
    existedBefore: boolean;
    beforeContent: string;
    afterContent: string;
  }>;
  existedBefore: boolean;
  beforeContent: string;
  afterContent: string;
}

export interface AppInfo {
  appName: string;
  appId: string;
  version: string;
  platform: NodeJS.Platform;
  arch: string;
  electronVersion: string;
  nodeVersion: string;
}

export type IpcResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; code?: string };

export { DEFAULT_COVER_PRESET_IDS } from "./workspace-types";
export type {
  AppSettings,
  BookshelfBookEntry,
  BookshelfCatalogState,
  DefaultCoverPresetId,
  DeleteBookshelfBookResult,
  DraftRecoveryEntry,
  FileTreeNode,
  NormalizeChapterItem,
  NormalizeChaptersResult,
  ReadWorkspaceFileResult,
  RecentWorkspaceEntry,
  RenameWorkspaceEntryResult,
  WindowCloseCheckPayload,
  WorkspaceChangeEvent,
  WorkspaceEntriesRenamedEvent,
  WorkspaceRenamedPair,
  WorkspaceSearchCategory,
  WorkspaceSearchMatch,
  WorkspaceSessionState,
  WorkspaceSnapshot,
  WorkspaceTemplateItem,
  WorkspaceViewState,
  WriteWorkspaceFileResult
} from "./workspace-types";

export type {
  BacklinkHit,
  BookIndexData,
  BookNoteIndexItem,
  BookNoteKind,
  BookWritingStats,
  EntityDictionaryItem,
  ExpansionGenerateRequest,
  ExpansionGenerateResponse,
  ExpansionPromptMaterial,
  ExpansionResolvedMaterialsResult,
  ExpansionTargetLength,
  OutgoingLinkHit,
  ResolveExpansionMaterialsPayload,
  SelectionAttachment,
  SelectionQuickAction
} from "./editor-types";

export type {
  AutoOutlineItem,
  BoardChangedEvent,
  EntityGraphData,
  EntityGraphLink,
  EntityGraphNode,
  JsonCanvasColor,
  JsonCanvasDocument,
  JsonCanvasEdge,
  JsonCanvasEdgeEnd,
  JsonCanvasFileNode,
  JsonCanvasGroupNode,
  JsonCanvasLinkNode,
  JsonCanvasNode,
  JsonCanvasNodeBase,
  JsonCanvasSide,
  JsonCanvasTextNode,
  ParseJsonCanvasResult
} from "./canvas-graph-types";

export {
  BUILTIN_PRESET_SKILL_IDS,
  DEFAULT_ACP_TOOL_PERMISSION_MODE,
  DEFAULT_ASSISTANT_MODE_ID,
  normalizeAcpToolPermissionMode
} from "./agent-types";
export type {
  AcpToolPermissionMode,
  ActiveHarnessConfig,
  AiChannelSlot,
  AiChannelTarget,
  ApiConnectionConfig,
  ApiConnectionSavePayload,
  ApiConnectionState,
  ApiConnectionTestResult,
  ApiFetchModelsResult,
  ApiProtocolKind,
  AssistantActiveDocument,
  AssistantAttachmentRef,
  AssistantBookScopePayload,
  AssistantCheckpoint,
  AssistantFileChange,
  AssistantHandoffMeta,
  AssistantManuscriptPermissionScope,
  AssistantManuscriptPermissionState,
  AssistantMessage,
  AssistantModeIcon,
  AssistantModeSavePayload,
  AssistantModesOverview,
  AssistantModeSpec,
  AssistantPermissionOption,
  AssistantPermissionPrompt,
  AssistantRuntimeState,
  AssistantSendPayload,
  AssistantStreamEvent,
  AssistantThreadDetail,
  AssistantThreadSummary,
  AssistantToolStep,
  BuiltinAssistantModeId,
  BuiltinPresetSkillId,
  CliInstanceInfo,
  CliModelOption,
  CliProbeResult,
  CliProbeStatus,
  CliProtocol,
  CustomCliConfig,
  ExpansionGlobalPreferences,
  ExpansionStreamEvent,
  HarnessDetectionInfo,
  HarnessId,
  NormalizedModelOption,
  ProviderCustomConfig,
  ProviderPreset,
  ProviderPresetId,
  ProviderProfileState,
  ProviderProtocol,
  ProviderSavePayload,
  ProviderTestResult,
  ReasoningEffortLevel,
  ResolvedHarnessId,
  SkillPackageInfo,
  SkillsOverviewState
} from "./agent-types";

export {
  CLI_DEFAULT_MODEL_ID,
  DEFAULT_MODEL_BY_PROVIDER,
  getChannelSafetyBadge,
  getDefaultModelForProvider,
  makeChannelKey,
  type ChannelSafetyBadgeInfo,
  type ChannelSafetyTier
} from "./safety-tier";

export type {
  BookExportFormat,
  BookExportPreviewChapter,
  BookExportPreviewResult,
  BookExportRequest,
  BookExportResult,
  BookExportTitleMode,
  BookVolumeChoice,
  ReferenceImportDialogResult,
  ReferenceParagraphItem,
  ReferencePickExternalDbResult,
  ReferenceReadRangeResult,
  ReferenceSearchHit,
  ReferenceSearchResult,
  ReferenceShelfOverview,
  ReferenceSourceKind,
  ReferenceWorkInfo,
  TimeMachineRestoreResult,
  TimeMachineSnapshotDetail,
  TimeMachineSnapshotMeta,
  TimeMachineTrigger
} from "./m5-types";

export type {
  ReleaseMetaAsset,
  ReleaseMetaManifest,
  UpdateChannelMode,
  UpdateDownloadProgress,
  UpdateSourcePreferences,
  UpdateStateSnapshot,
  UpdateStatus,
  UpdateSupportMode,
  UpdateTrustLevel
} from "./updater-types";

export type {
  BookForeshadowStore,
  ForeshadowChangedEvent,
  ForeshadowItem,
  ForeshadowStatus,
  ForeshadowUpsertInput
} from "./foreshadow-types";

export type {
  KbCitation,
  KbDocFormat,
  KbDocKind,
  KbDocSummary,
  KbFolderSummary,
  KbMountConfig,
  KbMountStatus,
  KbOverview,
  KbParagraphItem,
  KbPickMountResult,
  KbReadDocResult,
  KbReadRangeResult,
  KbSearchHit,
  KbSearchResult,
  KbSyncProgressEvent,
  KbTreeResult
} from "./kb-types";

export * from "./kb-connector-types";

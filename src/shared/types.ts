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

export interface StorylineLane {
  id: string;
  name: string;
  color: string;
}

export interface StorylineCard {
  id: string;
  title: string;
  summary?: string;
  laneId?: string;
  linkedRelPath?: string;
  position: { x: number; y: number };
  width?: number;
}

export interface StorylineEdge {
  id: string;
  source: string;
  target: string;
  label?: string;
  dashed?: boolean;
}

export interface CurvePoint {
  id: string;
  order: number;
  label: string;
  value: number;
  note?: string;
  linkedRelPath?: string;
}

export interface CurveSeries {
  id: string;
  name: string;
  color: string;
  visible: boolean;
  points: CurvePoint[];
}

export interface OutlineTreeNode {
  id: string;
  parentId: string | null;
  title: string;
  synopsis?: string;
  linkedRelPath?: string;
  order: number;
}

export interface BookVisualBoard {
  version: 1;
  updatedAt: string;
  storylineBoard: {
    lanes: StorylineLane[];
    cards: StorylineCard[];
    edges: StorylineEdge[];
  };
  curveChart: {
    yMin: number;
    yMax: number;
    series: CurveSeries[];
  };
  outlineTree: {
    mode: "auto_from_files" | "custom";
    nodes: OutlineTreeNode[];
  };
}

export type BoardPatchOp =
  | { op: "upsertLane"; lane: StorylineLane }
  | { op: "deleteLane"; id: string }
  | { op: "upsertCard"; card: StorylineCard }
  | { op: "deleteCard"; id: string }
  | { op: "upsertEdge"; edge: StorylineEdge }
  | { op: "deleteEdge"; id: string }
  | { op: "setCurveRange"; yMin: number; yMax: number }
  | { op: "upsertSeries"; series: CurveSeries }
  | { op: "deleteSeries"; id: string }
  | { op: "upsertPoint"; seriesId: string; point: CurvePoint }
  | { op: "deletePoint"; seriesId: string; pointId: string }
  | { op: "setOutlineMode"; mode: "auto_from_files" | "custom" }
  | { op: "upsertOutlineNode"; node: OutlineTreeNode }
  | { op: "deleteOutlineNode"; id: string };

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

export type {
  AppSettings,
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

export type {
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
  AssistantMessage,
  AssistantPermissionOption,
  AssistantPermissionPrompt,
  AssistantRuntimeState,
  AssistantSendPayload,
  AssistantStreamEvent,
  AssistantThreadDetail,
  AssistantThreadSummary,
  AssistantToolStep,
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
  UpdateDownloadProgress,
  UpdateStateSnapshot,
  UpdateStatus,
  UpdateSupportMode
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

import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from "electron";
import type {
  ActiveHarnessConfig,
  AiChannelSlot,
  AiChannelTarget,
  ApiConnectionSavePayload,
  ApiConnectionState,
  ApiConnectionTestResult,
  ApiFetchModelsResult,
  ApiProtocolKind,
  AppInfo,
  AppSettings,
  AssistantBookScopePayload,
  AssistantRuntimeState,
  AssistantSendPayload,
  AssistantStreamEvent,
  AutoOutlineItem,
  BoardChangedEvent,
  BoardPatchOp,
  BookCard,
  BookCardChangedEvent,
  BookCardCollection,
  BookCardUpsertInput,
  BookContextInfo,
  BookExportPreviewResult,
  BookExportRequest,
  BookExportResult,
  BookExportTitleMode,
  BookForeshadowStore,
  BookIndexData,
  BookPreferences,
  BookshelfCatalogState,
  BookVisualBoard,
  BookVolumeChoice,
  BookWritingStats,
  CliInstanceInfo,
  CliProbeResult,
  CustomCliConfig,
  DeleteBookshelfBookResult,
  DraftRecoveryEntry,
  EntityGraphData,
  ExpansionGenerateRequest,
  ExpansionGenerateResponse,
  ExpansionStreamEvent,
  ExportCardToMdResult,
  ForeshadowChangedEvent,
  ForeshadowItem,
  ForeshadowStatus,
  ForeshadowUpsertInput,
  HarnessId,
  IpcResult,
  KbConnectorAddPayload,
  KbConnectorOverview,
  KbConnectorPickLocalResult,
  KbConnectorStatus,
  KbConnectorUpdatePayload,
  KbDocKind,
  KbMountStatus,
  KbOnboardingResult,
  KbOverview,
  KbPickMountResult,
  KbReadDocResult,
  KbReadRangeResult,
  KbSearchResult,
  KbSyncProgressEvent,
  KbTreeResult,
  NormalizeChaptersResult,
  OutlinePresetData,
  ProviderPresetId,
  ProviderProfileState,
  ProviderSavePayload,
  ProviderTestResult,
  ReadWorkspaceFileResult,
  ReferenceImportDialogResult,
  ReferencePickExternalDbResult,
  ReferenceReadRangeResult,
  ReferenceSearchResult,
  ReferenceShelfOverview,
  ReferenceSourceKind,
  ReferenceWorkInfo,
  RenameWorkspaceEntryResult,
  ResolvedMaterial,
  SkillPackageInfo,
  SkillsOverviewState,
  ThemeMode,
  TimeMachineRestoreResult,
  TimeMachineSnapshotDetail,
  TimeMachineSnapshotMeta,
  TimeMachineTrigger,
  UpdateStateSnapshot,
  WindowCloseCheckPayload,
  WorkspaceChangeEvent,
  WorkspaceEntriesRenamedEvent,
  WorkspaceRenamedPair,
  WorkspaceSearchMatch,
  WorkspaceSessionState,
  WorkspaceSnapshot,
  WorkspaceTemplateItem,
  WorkspaceViewState,
  WriteWorkspaceFileResult
} from "../shared/types";

export interface NovelBridgeApi {
  readonly platform: NodeJS.Platform;
  getPathForFile(file: File): string;
  getAppInfo(): Promise<IpcResult<AppInfo>>;
  workspace: {
    getSettings(): Promise<IpcResult<AppSettings>>;
    setTheme(theme: ThemeMode): Promise<IpcResult<AppSettings>>;
    pickFolder(): Promise<IpcResult<{ canceled: boolean; path?: string }>>;
    open(workspaceRoot?: string): Promise<IpcResult<WorkspaceSnapshot | null>>;
    createDemoVault(parentDir?: string): Promise<IpcResult<WorkspaceSnapshot | null>>;
    refresh(): Promise<IpcResult<WorkspaceSnapshot | null>>;
    close(): Promise<IpcResult<null>>;
    removeRecent(path: string): Promise<IpcResult<AppSettings>>;
    createBook(title: string): Promise<IpcResult<{ book: BookContextInfo; snapshot: WorkspaceSnapshot }>>;
    search(payload: { query: string; bookId?: string }): Promise<IpcResult<WorkspaceSearchMatch[]>>;
    reorderDirectory(payload: {
      bookRoot: string;
      dirRelPath: string;
      orderedNames: string[];
    }): Promise<IpcResult<WorkspaceSnapshot>>;
    normalizeChapters(payload: {
      bookRoot: string;
      dirRelPath: string;
    }): Promise<
      IpcResult<{
        result: NormalizeChaptersResult;
        snapshot: WorkspaceSnapshot;
        renamedRelPaths: WorkspaceRenamedPair[];
      }>
    >;
    listTemplates(payload?: {
      bookRoot?: string;
      bookId?: string;
    }): Promise<IpcResult<WorkspaceTemplateItem[]>>;
  };
  bookshelf: {
    list(): Promise<IpcResult<BookshelfCatalogState>>;
    setPrimaryVault(
      folderPath?: string
    ): Promise<IpcResult<{ canceled: boolean; catalog: BookshelfCatalogState }>>;
    importLocalBook(
      folderPath?: string
    ): Promise<IpcResult<{ canceled: boolean; catalog: BookshelfCatalogState }>>;
    createBook(payload: {
      title: string;
      parentDir?: string;
      coverImagePath?: string;
      coverPresetId?: string;
      kbMountIds?: string[];
      kbConnectorIds?: string[];
    }): Promise<
      IpcResult<{
        bookRoot: string;
        workspaceRoot: string;
        bookId: string;
        catalog: BookshelfCatalogState;
      }>
    >;
    pickCoverImage(): Promise<IpcResult<{ canceled: boolean; path?: string }>>;
    setCover(payload: {
      bookRoot: string;
      imagePath: string;
    }): Promise<IpcResult<BookshelfCatalogState>>;
    setCoverPreset(payload: {
      bookRoot: string;
      presetId: string;
    }): Promise<IpcResult<BookshelfCatalogState>>;
    clearCover(payload: { bookRoot: string }): Promise<IpcResult<BookshelfCatalogState>>;
    removeFromShelf(payload: { bookRoot: string }): Promise<IpcResult<BookshelfCatalogState>>;
    deleteBook(payload: {
      bookRoot: string;
      expectedTitle?: string;
    }): Promise<IpcResult<DeleteBookshelfBookResult>>;
    revealFolder(payload: { bookRoot: string }): Promise<IpcResult<{ revealed: boolean }>>;
  };
  drafts: {
    save(payload: {
      workspaceRoot?: string;
      relPath: string;
      baseContentHash?: string;
      content: string;
    }): Promise<IpcResult<DraftRecoveryEntry>>;
    clear(payload: {
      workspaceRoot?: string;
      relPath: string;
    }): Promise<IpcResult<{ cleared: boolean }>>;
    listForWorkspace(workspaceRoot?: string): Promise<IpcResult<DraftRecoveryEntry[]>>;
  };
  session: {
    load(workspaceRoot?: string): Promise<IpcResult<WorkspaceSessionState | null>>;
    save(payload: {
      workspaceRoot?: string;
      activeBookId: string | null;
      openRelPaths: string[];
      activeRelPath: string | null;
      viewStates: Record<string, WorkspaceViewState>;
    }): Promise<IpcResult<WorkspaceSessionState>>;
  };
  file: {
    read(relPath: string, workspaceRoot?: string): Promise<IpcResult<ReadWorkspaceFileResult>>;
    write(payload: {
      relPath: string;
      content: string;
      expectedHash?: string;
      workspaceRoot?: string;
    }): Promise<IpcResult<WriteWorkspaceFileResult>>;
    create(payload: {
      relPath: string;
      content?: string;
      workspaceRoot?: string;
    }): Promise<IpcResult<{ relPath: string; snapshot: WorkspaceSnapshot }>>;
    createFolder(
      relPath: string,
      workspaceRoot?: string
    ): Promise<IpcResult<{ relPath: string; scaffolded: boolean; snapshot: WorkspaceSnapshot }>>;
    rename(payload: {
      relPath: string;
      newName: string;
      workspaceRoot?: string;
    }): Promise<IpcResult<RenameWorkspaceEntryResult & { snapshot: WorkspaceSnapshot }>>;
    delete(
      relPath: string,
      workspaceRoot?: string
    ): Promise<IpcResult<{ relPath: string; snapshot: WorkspaceSnapshot }>>;
    readImageDataUrl(payload: {
      relPath: string;
      bookRoot?: string;
      canvasRelPath?: string;
    }): Promise<IpcResult<{ dataUrl: string; mimeType: string; relPath: string }>>;
  };
  board: {
    read(payload?: { bookId?: string; bookRoot?: string }): Promise<IpcResult<BookVisualBoard>>;
    write(payload: {
      bookId?: string;
      bookRoot?: string;
      board: BookVisualBoard;
    }): Promise<IpcResult<BookVisualBoard>>;
    patch(payload: {
      bookId?: string;
      bookRoot?: string;
      ops: BoardPatchOp[];
    }): Promise<IpcResult<BookVisualBoard>>;
    getAutoOutline(payload?: { bookId?: string; bookRoot?: string }): Promise<IpcResult<AutoOutlineItem[]>>;
    getOutlinePresetData(payload?: {
      bookId?: string;
      bookRoot?: string;
      sourceDir?: string;
      relPaths?: string[];
    }): Promise<IpcResult<OutlinePresetData>>;
  };
  foreshadow: {
    list(payload?: { bookId?: string; bookRoot?: string }): Promise<IpcResult<BookForeshadowStore>>;
    upsert(payload: {
      bookId?: string;
      bookRoot?: string;
      input: ForeshadowUpsertInput;
    }): Promise<IpcResult<{ store: BookForeshadowStore; item: ForeshadowItem }>>;
    toggleStatus(payload: {
      bookId?: string;
      bookRoot?: string;
      id: string;
      status: ForeshadowStatus;
      resolvedRelPath?: string;
    }): Promise<IpcResult<{ store: BookForeshadowStore; item: ForeshadowItem }>>;
    delete(payload: {
      bookId?: string;
      bookRoot?: string;
      id: string;
    }): Promise<IpcResult<{ store: BookForeshadowStore; deleted: boolean }>>;
  };
  cards: {
    list(payload?: { bookId?: string; bookRoot?: string }): Promise<IpcResult<BookCardCollection>>;
    upsert(payload: {
      bookId?: string;
      bookRoot?: string;
      input: BookCardUpsertInput;
    }): Promise<IpcResult<{ collection: BookCardCollection; card: BookCard }>>;
    delete(payload: {
      bookId?: string;
      bookRoot?: string;
      id: string;
    }): Promise<IpcResult<{ collection: BookCardCollection; deleted: boolean }>>;
    exportToMd(payload: {
      bookId?: string;
      bookRoot?: string;
      cardId?: string;
      title?: string;
      content?: string;
      targetDir?: string;
      bindOrigin?: boolean;
    }): Promise<IpcResult<ExportCardToMdResult>>;
  };
  graph: {
    getEntityGraph(payload?: {
      bookId?: string;
      bookRoot?: string;
      includeOutline?: boolean;
    }): Promise<IpcResult<EntityGraphData>>;
  };
  book: {
    getIndex(payload: { bookId: string; bookRoot?: string }): Promise<IpcResult<BookIndexData>>;
    getWritingStats(payload: { bookId: string; bookRoot?: string }): Promise<IpcResult<BookWritingStats>>;
    getPrefs(payload: { bookId: string; bookRoot?: string }): Promise<IpcResult<BookPreferences>>;
    savePrefs(payload: {
      bookId: string;
      bookRoot?: string;
      prefs: BookPreferences;
    }): Promise<IpcResult<BookPreferences>>;
    resolveExpansionMaterials(payload: {
      bookId?: string;
      bookRoot: string;
      prompt: string;
      before: string;
      after: string;
      maxTotalChars?: number;
      maxNoteChars?: number;
      maxNotes?: number;
    }): Promise<IpcResult<ResolvedMaterial[]>>;
    listAllMaterials(payload: {
      bookId?: string;
      bookRoot: string;
    }): Promise<IpcResult<ResolvedMaterial[]>>;
  };
  expansion: {
    generate(payload: ExpansionGenerateRequest): Promise<IpcResult<ExpansionGenerateResponse>>;
    cancel(requestId: string): Promise<IpcResult<{ cancelled: boolean }>>;
  };
  settings: {
    getApp(): Promise<IpcResult<AppSettings>>;
    updateApp(patch: Partial<AppSettings>): Promise<IpcResult<AppSettings>>;
    getProviders(): Promise<IpcResult<ProviderProfileState[]>>;
    saveProvider(payload: ProviderSavePayload): Promise<IpcResult<ProviderProfileState[]>>;
    testProvider(payload: {
      providerId: ProviderPresetId;
      apiKey?: string;
      baseUrl?: string;
      model?: string;
    }): Promise<IpcResult<ProviderTestResult>>;
    listApiConnections(): Promise<IpcResult<ApiConnectionState[]>>;
    saveApiConnection(payload: ApiConnectionSavePayload): Promise<IpcResult<ApiConnectionState[]>>;
    deleteApiConnection(id: string): Promise<IpcResult<ApiConnectionState[]>>;
    fetchApiModels(payload: {
      id?: string;
      protocol: ApiProtocolKind;
      baseUrl: string;
      apiKey?: string;
      apiKeyOptional?: boolean;
    }): Promise<IpcResult<ApiFetchModelsResult>>;
    testApiConnection(payload: {
      id?: string;
      name?: string;
      protocol: ApiProtocolKind;
      baseUrl: string;
      apiKey?: string;
      model?: string;
      apiKeyOptional?: boolean;
    }): Promise<IpcResult<ApiConnectionTestResult>>;
    getHarnesses(): Promise<IpcResult<ActiveHarnessConfig>>;
    refreshHarnesses(): Promise<IpcResult<ActiveHarnessConfig>>;
    setActiveHarness(harnessId: HarnessId): Promise<IpcResult<ActiveHarnessConfig>>;
    setChannelTarget(payload: {
      slot: AiChannelSlot;
      target: AiChannelTarget;
    }): Promise<IpcResult<AppSettings>>;
    listClis(forceRefresh?: boolean): Promise<IpcResult<CliInstanceInfo[]>>;
    probeCli(cliId: string): Promise<IpcResult<CliProbeResult>>;
    saveCustomCli(
      config: CustomCliConfig
    ): Promise<IpcResult<{ clis: CliInstanceInfo[]; settings: AppSettings }>>;
    deleteCustomCli(
      cliId: string
    ): Promise<IpcResult<{ clis: CliInstanceInfo[]; settings: AppSettings }>>;
  };
  skills: {
    list(bookKey?: string): Promise<IpcResult<SkillsOverviewState>>;
    importFolder(
      bookKey?: string
    ): Promise<IpcResult<{ imported: SkillPackageInfo | null; overview: SkillsOverviewState }>>;
    importZip(
      bookKey?: string
    ): Promise<IpcResult<{ imported: SkillPackageInfo | null; overview: SkillsOverviewState }>>;
    importPath(
      path: string,
      bookKey?: string
    ): Promise<IpcResult<{ imported: SkillPackageInfo; overview: SkillsOverviewState }>>;
    delete(payload: { skillId: string; bookKey?: string }): Promise<IpcResult<SkillsOverviewState>>;
    setGlobalEnabled(payload: {
      skillId: string;
      enabled: boolean;
      bookKey?: string;
    }): Promise<IpcResult<SkillsOverviewState>>;
    setBookEnabled(payload: {
      bookKey: string;
      skillId: string;
      enabled: boolean | null;
    }): Promise<IpcResult<SkillsOverviewState>>;
    openFolder(): Promise<IpcResult<{ path: string }>>;
  };
  assistant: {
    getState(scope?: AssistantBookScopePayload): Promise<IpcResult<AssistantRuntimeState>>;
    setBookScope(scope: AssistantBookScopePayload): Promise<IpcResult<AssistantRuntimeState>>;
    send(payload: AssistantSendPayload): Promise<IpcResult<AssistantRuntimeState>>;
    stop(scope?: AssistantBookScopePayload): Promise<IpcResult<{ stopped: boolean }>>;
    newThread(
      payload?: AssistantBookScopePayload & { title?: string }
    ): Promise<IpcResult<AssistantRuntimeState>>;
    selectThread(
      payload: AssistantBookScopePayload & { threadId: string }
    ): Promise<IpcResult<AssistantRuntimeState>>;
    renameThread(
      payload: AssistantBookScopePayload & { threadId: string; title: string }
    ): Promise<IpcResult<AssistantRuntimeState>>;
    deleteThread(
      payload: AssistantBookScopePayload & { threadId: string }
    ): Promise<IpcResult<AssistantRuntimeState>>;
    countLaterChanges(
      payload: AssistantBookScopePayload & { changeId: string }
    ): Promise<IpcResult<{ count: number }>>;
    undoCheckpoint(
      payload: AssistantBookScopePayload & { changeId: string; includeLater: boolean }
    ): Promise<IpcResult<AssistantRuntimeState>>;
    respondPermission(
      payload: AssistantBookScopePayload & { id: string; optionId: string }
    ): Promise<IpcResult<{ ok: boolean }>>;
  };
  reference: {
    listOverview(): Promise<IpcResult<ReferenceShelfOverview>>;
    importDialog(): Promise<IpcResult<ReferenceImportDialogResult>>;
    importFile(filePath: string): Promise<IpcResult<ReferenceWorkInfo>>;
    deleteWork(workId: string): Promise<IpcResult<ReferenceShelfOverview>>;
    search(payload: {
      query: string;
      mode?: string;
      workIds?: string[];
      categories?: string[];
      limit?: number;
    }): Promise<IpcResult<ReferenceSearchResult>>;
    readRange(payload: {
      workId?: string;
      volumeId: string;
      revisionId?: string;
      source?: ReferenceSourceKind;
      startOrdinal?: number;
      endOrdinal?: number;
      beforeCount?: number;
      afterCount?: number;
    }): Promise<IpcResult<ReferenceReadRangeResult>>;
    setExternalDb(dbPath: string | null): Promise<IpcResult<ReferenceShelfOverview>>;
    pickExternalDb(): Promise<IpcResult<ReferencePickExternalDbResult>>;
  };
  kb: {
    getOverview(bookKey?: string | null): Promise<IpcResult<KbOverview>>;
    pickAndAddMount(payload?: {
      bookKey?: string | null;
      rootPath?: string;
      name?: string;
      enabledByDefault?: boolean;
      enableForBook?: boolean;
    }): Promise<IpcResult<KbPickMountResult>>;
    removeMount(payload: { mountId: string; bookKey?: string | null }): Promise<IpcResult<KbOverview>>;
    updateMountScope(payload: {
      mountId: string;
      enabledByDefault?: boolean;
      bookKey?: string | null;
      bookEnabled?: boolean | null;
      name?: string;
    }): Promise<IpcResult<KbOverview>>;
    syncMount(payload: { mountId: string; bookKey?: string | null }): Promise<IpcResult<KbMountStatus>>;
    syncAll(bookKey?: string | null): Promise<IpcResult<KbOverview>>;
    listTree(payload?: {
      bookKey?: string | null;
      mountId?: string;
      folderPrefix?: string;
      docKind?: KbDocKind;
      limit?: number;
    }): Promise<IpcResult<KbTreeResult>>;
    search(payload: {
      query: string;
      bookKey?: string | null;
      mountId?: string;
      folderPrefix?: string;
      docKind?: KbDocKind;
      limit?: number;
    }): Promise<IpcResult<KbSearchResult>>;
    readDoc(docId: string, bookKey?: string | null): Promise<IpcResult<KbReadDocResult>>;
    readRange(payload: {
      docId: string;
      bookKey?: string | null;
      startIdx?: number;
      endIdx?: number;
      beforeCount?: number;
      afterCount?: number;
    }): Promise<IpcResult<KbReadRangeResult>>;
  };
  kbConnector: {
    getOverview(bookKey?: string | null): Promise<IpcResult<KbConnectorOverview>>;
    pickLocalPath(payload?: {
      mode?: "directory" | "sqlite-file";
    }): Promise<IpcResult<KbConnectorPickLocalResult>>;
    add(
      payload: KbConnectorAddPayload
    ): Promise<IpcResult<{ connector: KbConnectorStatus; overview: KbConnectorOverview }>>;
    update(
      payload: KbConnectorUpdatePayload
    ): Promise<IpcResult<{ connector: KbConnectorStatus; overview: KbConnectorOverview }>>;
    remove(payload: { id: string; bookKey?: string | null }): Promise<IpcResult<KbConnectorOverview>>;
    updateScope(payload: {
      id: string;
      enabledByDefault?: boolean;
      bookKey?: string | null;
      bookEnabled?: boolean | null;
      name?: string;
    }): Promise<IpcResult<KbConnectorOverview>>;
    onboard(payload: {
      id: string;
      bookKey?: string | null;
    }): Promise<IpcResult<KbOnboardingResult & { overview: KbConnectorOverview }>>;
    readProfile(payload: { id: string }): Promise<IpcResult<{ id: string; content: string }>>;
    saveProfile(payload: {
      id: string;
      content: string;
      bookKey?: string | null;
    }): Promise<IpcResult<{ id: string; content: string; overview: KbConnectorOverview }>>;
  };
  timeMachine: {
    record(payload: {
      bookRoot?: string;
      bookId?: string;
      relPath: string;
      content: string;
      trigger: TimeMachineTrigger;
    }): Promise<IpcResult<TimeMachineSnapshotMeta | null>>;
    list(payload: {
      bookRoot?: string;
      bookId?: string;
      relPath: string;
      limit?: number;
    }): Promise<IpcResult<TimeMachineSnapshotMeta[]>>;
    get(payload: {
      bookRoot?: string;
      bookId?: string;
      snapshotId: string;
    }): Promise<IpcResult<TimeMachineSnapshotDetail | null>>;
    restore(payload: {
      bookRoot?: string;
      bookId?: string;
      snapshotId: string;
      currentEditorContent?: string;
    }): Promise<IpcResult<TimeMachineRestoreResult>>;
  };
  export: {
    listVolumes(payload: {
      bookRoot?: string;
      bookId?: string;
    }): Promise<IpcResult<BookVolumeChoice[]>>;
    preview(payload: {
      bookRoot?: string;
      bookId?: string;
      volumeNames?: string[];
      titleMode?: BookExportTitleMode;
    }): Promise<IpcResult<BookExportPreviewResult>>;
    run(payload: BookExportRequest): Promise<IpcResult<BookExportResult>>;
  };
  window: {
    openPopout(payload: { relPath: string; title?: string }): Promise<IpcResult<{ windowId: number }>>;
    openBoardPopout(payload?: {
      bookId?: string;
      bookRoot?: string;
      tab?: string;
      title?: string;
    }): Promise<IpcResult<{ windowId: number }>>;
    focusMainAndOpenFile(relPath: string, workspaceRoot?: string): Promise<IpcResult<{ ok: boolean }>>;
    ackCloseCheck(payload: { requestId: string }): Promise<IpcResult<{ ok: boolean }>>;
    confirmClose(payload: { requestId: string; allow: boolean }): Promise<IpcResult<{ ok: boolean }>>;
    reportDirtyState(payload: { relPath?: string; dirty: boolean }): Promise<IpcResult<{ ok: boolean }>>;
    getDirtyPopoutPaths(): Promise<IpcResult<string[]>>;
    minimize(): Promise<IpcResult<{ ok: boolean }>>;
    toggleMaximize(): Promise<IpcResult<{ maximized: boolean }>>;
    close(): Promise<IpcResult<{ ok: boolean }>>;
    isMaximized(): Promise<IpcResult<{ maximized: boolean }>>;
  };
  clipboard: {
    readText(): Promise<IpcResult<string>>;
  };
  updater: {
    getState(): Promise<IpcResult<UpdateStateSnapshot>>;
    check(options?: { silent?: boolean }): Promise<IpcResult<UpdateStateSnapshot>>;
    download(): Promise<IpcResult<UpdateStateSnapshot>>;
    install(): Promise<IpcResult<{ started: boolean }>>;
    openReleasePage(): Promise<IpcResult<{ url: string }>>;
    openDownloadUrl(): Promise<IpcResult<{ url: string }>>;
  };
  onWindowCloseCheck(listener: (payload: WindowCloseCheckPayload) => void): () => void;
  onWindowMaximizedChanged(listener: (maximized: boolean) => void): () => void;
  onQuitCancelled(listener: () => void): () => void;
  onWorkspaceChanged(listener: (events: WorkspaceChangeEvent[]) => void): () => void;
  onEntriesRenamed(listener: (event: WorkspaceEntriesRenamedEvent) => void): () => void;
  onThemeChanged(listener: (theme: ThemeMode) => void): () => void;
  onAssistantEvent(listener: (event: AssistantStreamEvent) => void): () => void;
  onExpansionChunk(listener: (event: ExpansionStreamEvent) => void): () => void;
  onBoardChanged(listener: (event: BoardChangedEvent) => void): () => void;
  onCardsChanged(listener: (event: BookCardChangedEvent) => void): () => void;
  onForeshadowChanged(listener: (event: ForeshadowChangedEvent) => void): () => void;
  onOpenFileInMain(listener: (relPath: string) => void): () => void;
  onUpdateStateChanged(listener: (state: UpdateStateSnapshot) => void): () => void;
  onKbSyncProgress(listener: (progress: KbSyncProgressEvent) => void): () => void;
}

const novelApi: NovelBridgeApi = {
  platform: process.platform,
  getPathForFile: (file: File): string => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return "";
    }
  },
  getAppInfo: (): Promise<IpcResult<AppInfo>> => ipcRenderer.invoke("app:getInfo"),
  workspace: {
    getSettings: () => ipcRenderer.invoke("workspace:getSettings"),
    setTheme: (theme) => ipcRenderer.invoke("workspace:setTheme", theme),
    pickFolder: () => ipcRenderer.invoke("workspace:pickFolder"),
    open: (workspaceRoot) => ipcRenderer.invoke("workspace:open", workspaceRoot),
    createDemoVault: (parentDir) => ipcRenderer.invoke("workspace:createDemoVault", parentDir),
    refresh: () => ipcRenderer.invoke("workspace:refresh"),
    close: () => ipcRenderer.invoke("workspace:close"),
    removeRecent: (path) => ipcRenderer.invoke("workspace:removeRecent", path),
    createBook: (title) => ipcRenderer.invoke("workspace:createBook", title),
    search: (payload) => ipcRenderer.invoke("workspace:search", payload),
    reorderDirectory: (payload) => ipcRenderer.invoke("workspace:reorderDirectory", payload),
    normalizeChapters: (payload) => ipcRenderer.invoke("workspace:normalizeChapters", payload),
    listTemplates: (payload) => ipcRenderer.invoke("workspace:listTemplates", payload)
  },
  bookshelf: {
    list: () => ipcRenderer.invoke("bookshelf:list"),
    setPrimaryVault: (folderPath) => ipcRenderer.invoke("bookshelf:setPrimaryVault", folderPath),
    importLocalBook: (folderPath) => ipcRenderer.invoke("bookshelf:importLocalBook", folderPath),
    createBook: (payload) => ipcRenderer.invoke("bookshelf:createBook", payload),
    pickCoverImage: () => ipcRenderer.invoke("bookshelf:pickCoverImage"),
    setCover: (payload) => ipcRenderer.invoke("bookshelf:setCover", payload),
    setCoverPreset: (payload) => ipcRenderer.invoke("bookshelf:setCoverPreset", payload),
    clearCover: (payload) => ipcRenderer.invoke("bookshelf:clearCover", payload),
    removeFromShelf: (payload) => ipcRenderer.invoke("bookshelf:removeFromShelf", payload),
    deleteBook: (payload) => ipcRenderer.invoke("bookshelf:deleteBook", payload),
    revealFolder: (payload) => ipcRenderer.invoke("bookshelf:revealFolder", payload)
  },
  drafts: {
    save: (payload) => ipcRenderer.invoke("drafts:save", payload),
    clear: (payload) => ipcRenderer.invoke("drafts:clear", payload),
    listForWorkspace: (workspaceRoot) => ipcRenderer.invoke("drafts:listForWorkspace", workspaceRoot)
  },
  session: {
    load: (workspaceRoot) => ipcRenderer.invoke("session:load", workspaceRoot),
    save: (payload) => ipcRenderer.invoke("session:save", payload)
  },
  file: {
    read: (relPath, workspaceRoot) =>
      ipcRenderer.invoke("file:read", workspaceRoot ? { relPath, workspaceRoot } : relPath),
    write: (payload) => ipcRenderer.invoke("file:write", payload),
    create: (payload) => ipcRenderer.invoke("file:create", payload),
    createFolder: (relPath, workspaceRoot) =>
      ipcRenderer.invoke("file:createFolder", workspaceRoot ? { relPath, workspaceRoot } : relPath),
    rename: (payload) => ipcRenderer.invoke("file:rename", payload),
    delete: (relPath, workspaceRoot) =>
      ipcRenderer.invoke("file:delete", workspaceRoot ? { relPath, workspaceRoot } : relPath),
    readImageDataUrl: (payload) => ipcRenderer.invoke("file:readImageDataUrl", payload)
  },
  board: {
    read: (payload) => ipcRenderer.invoke("board:read", payload),
    write: (payload) => ipcRenderer.invoke("board:write", payload),
    patch: (payload) => ipcRenderer.invoke("board:patch", payload),
    getAutoOutline: (payload) => ipcRenderer.invoke("board:getAutoOutline", payload),
    getOutlinePresetData: (payload) => ipcRenderer.invoke("board:getOutlinePresetData", payload)
  },
  foreshadow: {
    list: (payload) => ipcRenderer.invoke("foreshadow:list", payload),
    upsert: (payload) => ipcRenderer.invoke("foreshadow:upsert", payload),
    toggleStatus: (payload) => ipcRenderer.invoke("foreshadow:toggleStatus", payload),
    delete: (payload) => ipcRenderer.invoke("foreshadow:delete", payload)
  },
  cards: {
    list: (payload) => ipcRenderer.invoke("cards:list", payload),
    upsert: (payload) => ipcRenderer.invoke("cards:upsert", payload),
    delete: (payload) => ipcRenderer.invoke("cards:delete", payload),
    exportToMd: (payload) => ipcRenderer.invoke("cards:exportToMd", payload)
  },
  graph: {
    getEntityGraph: (payload) => ipcRenderer.invoke("graph:getEntityGraph", payload)
  },
  book: {
    getIndex: (payload) => ipcRenderer.invoke("book:getIndex", payload),
    getWritingStats: (payload) => ipcRenderer.invoke("book:getWritingStats", payload),
    getPrefs: (payload) => ipcRenderer.invoke("book:getPrefs", payload),
    savePrefs: (payload) => ipcRenderer.invoke("book:savePrefs", payload),
    resolveExpansionMaterials: (payload) =>
      ipcRenderer.invoke("book:resolveExpansionMaterials", payload),
    listAllMaterials: (payload) => ipcRenderer.invoke("book:listAllMaterials", payload)
  },
  expansion: {
    generate: (payload) => ipcRenderer.invoke("expansion:generate", payload),
    cancel: (requestId) => ipcRenderer.invoke("expansion:cancel", requestId)
  },
  settings: {
    getApp: () => ipcRenderer.invoke("settings:getApp"),
    updateApp: (patch) => ipcRenderer.invoke("settings:updateApp", patch),
    getProviders: () => ipcRenderer.invoke("settings:getProviders"),
    saveProvider: (payload) => ipcRenderer.invoke("settings:saveProvider", payload),
    testProvider: (payload) => ipcRenderer.invoke("settings:testProvider", payload),
    listApiConnections: () => ipcRenderer.invoke("settings:listApiConnections"),
    saveApiConnection: (payload) => ipcRenderer.invoke("settings:saveApiConnection", payload),
    deleteApiConnection: (id) => ipcRenderer.invoke("settings:deleteApiConnection", id),
    fetchApiModels: (payload) => ipcRenderer.invoke("settings:fetchApiModels", payload),
    testApiConnection: (payload) => ipcRenderer.invoke("settings:testApiConnection", payload),
    getHarnesses: () => ipcRenderer.invoke("settings:getHarnesses"),
    refreshHarnesses: () => ipcRenderer.invoke("settings:refreshHarnesses"),
    setActiveHarness: (harnessId) => ipcRenderer.invoke("settings:setActiveHarness", harnessId),
    setChannelTarget: (payload) => ipcRenderer.invoke("settings:setChannelTarget", payload),
    listClis: (forceRefresh) => ipcRenderer.invoke("settings:listClis", forceRefresh),
    probeCli: (cliId) => ipcRenderer.invoke("settings:probeCli", cliId),
    saveCustomCli: (config) => ipcRenderer.invoke("settings:saveCustomCli", config),
    deleteCustomCli: (cliId) => ipcRenderer.invoke("settings:deleteCustomCli", cliId)
  },
  skills: {
    list: (bookKey) => ipcRenderer.invoke("skills:list", bookKey),
    importFolder: (bookKey) => ipcRenderer.invoke("skills:importFolder", bookKey),
    importZip: (bookKey) => ipcRenderer.invoke("skills:importZip", bookKey),
    importPath: (path, bookKey) => ipcRenderer.invoke("skills:importPath", { path, bookKey }),
    delete: (payload) => ipcRenderer.invoke("skills:delete", payload),
    setGlobalEnabled: (payload) => ipcRenderer.invoke("skills:setGlobalEnabled", payload),
    setBookEnabled: (payload) => ipcRenderer.invoke("skills:setBookEnabled", payload),
    openFolder: () => ipcRenderer.invoke("skills:openFolder")
  },
  assistant: {
    getState: (scope) => ipcRenderer.invoke("assistant:getState", scope),
    setBookScope: (scope) => ipcRenderer.invoke("assistant:setBookScope", scope),
    send: (payload) => ipcRenderer.invoke("assistant:send", payload),
    stop: (scope) => ipcRenderer.invoke("assistant:stop", scope),
    newThread: (payload) => ipcRenderer.invoke("assistant:newThread", payload),
    selectThread: (payload) => ipcRenderer.invoke("assistant:selectThread", payload),
    renameThread: (payload) => ipcRenderer.invoke("assistant:renameThread", payload),
    deleteThread: (payload) => ipcRenderer.invoke("assistant:deleteThread", payload),
    countLaterChanges: (payload) => ipcRenderer.invoke("assistant:countLaterChanges", payload),
    undoCheckpoint: (payload) => ipcRenderer.invoke("assistant:undoCheckpoint", payload),
    respondPermission: (payload) => ipcRenderer.invoke("assistant:respondPermission", payload)
  },
  reference: {
    listOverview: () => ipcRenderer.invoke("reference:listOverview"),
    importDialog: () => ipcRenderer.invoke("reference:importDialog"),
    importFile: (filePath) => ipcRenderer.invoke("reference:importFile", filePath),
    deleteWork: (workId) => ipcRenderer.invoke("reference:deleteWork", workId),
    search: (payload) => ipcRenderer.invoke("reference:search", payload),
    readRange: (payload) => ipcRenderer.invoke("reference:readRange", payload),
    setExternalDb: (dbPath) => ipcRenderer.invoke("reference:setExternalDb", dbPath),
    pickExternalDb: () => ipcRenderer.invoke("reference:pickExternalDb")
  },
  kb: {
    getOverview: (bookKey) => ipcRenderer.invoke("kb:getOverview", bookKey),
    pickAndAddMount: (payload) => ipcRenderer.invoke("kb:pickAndAddMount", payload),
    removeMount: (payload) => ipcRenderer.invoke("kb:removeMount", payload),
    updateMountScope: (payload) => ipcRenderer.invoke("kb:updateMountScope", payload),
    syncMount: (payload) => ipcRenderer.invoke("kb:syncMount", payload),
    syncAll: (bookKey) => ipcRenderer.invoke("kb:syncAll", bookKey),
    listTree: (payload) => ipcRenderer.invoke("kb:listTree", payload),
    search: (payload) => ipcRenderer.invoke("kb:search", payload),
    readDoc: (docId, bookKey) => ipcRenderer.invoke("kb:readDoc", { docId, bookKey }),
    readRange: (payload) => ipcRenderer.invoke("kb:readRange", payload)
  },
  kbConnector: {
    getOverview: (bookKey) => ipcRenderer.invoke("kbConnector:getOverview", bookKey),
    pickLocalPath: (payload) => ipcRenderer.invoke("kbConnector:pickLocalPath", payload),
    add: (payload) => ipcRenderer.invoke("kbConnector:add", payload),
    update: (payload) => ipcRenderer.invoke("kbConnector:update", payload),
    remove: (payload) => ipcRenderer.invoke("kbConnector:remove", payload),
    updateScope: (payload) => ipcRenderer.invoke("kbConnector:updateScope", payload),
    onboard: (payload) => ipcRenderer.invoke("kbConnector:onboard", payload),
    readProfile: (payload) => ipcRenderer.invoke("kbConnector:readProfile", payload),
    saveProfile: (payload) => ipcRenderer.invoke("kbConnector:saveProfile", payload)
  },
  timeMachine: {
    record: (payload) => ipcRenderer.invoke("timeMachine:record", payload),
    list: (payload) => ipcRenderer.invoke("timeMachine:list", payload),
    get: (payload) => ipcRenderer.invoke("timeMachine:get", payload),
    restore: (payload) => ipcRenderer.invoke("timeMachine:restore", payload)
  },
  export: {
    listVolumes: (payload) => ipcRenderer.invoke("export:listVolumes", payload),
    preview: (payload) => ipcRenderer.invoke("export:preview", payload),
    run: (payload) => ipcRenderer.invoke("export:run", payload)
  },
  window: {
    openPopout: (payload) => ipcRenderer.invoke("window:openPopout", payload),
    openBoardPopout: (payload) => ipcRenderer.invoke("window:openBoardPopout", payload),
    focusMainAndOpenFile: (relPath, workspaceRoot) =>
      ipcRenderer.invoke(
        "window:focusMainAndOpenFile",
        workspaceRoot ? { relPath, workspaceRoot } : relPath
      ),
    ackCloseCheck: (payload) => ipcRenderer.invoke("window:ackCloseCheck", payload),
    confirmClose: (payload) => ipcRenderer.invoke("window:confirmClose", payload),
    reportDirtyState: (payload) => ipcRenderer.invoke("window:reportDirtyState", payload),
    getDirtyPopoutPaths: () => ipcRenderer.invoke("window:getDirtyPopoutPaths"),
    minimize: () => ipcRenderer.invoke("window:minimize"),
    toggleMaximize: () => ipcRenderer.invoke("window:toggleMaximize"),
    close: () => ipcRenderer.invoke("window:close"),
    isMaximized: () => ipcRenderer.invoke("window:isMaximized")
  },
  clipboard: {
    readText: () => ipcRenderer.invoke("clipboard:readText")
  },
  updater: {
    getState: () => ipcRenderer.invoke("updater:getState"),
    check: (options) => ipcRenderer.invoke("updater:check", options),
    download: () => ipcRenderer.invoke("updater:download"),
    install: () => ipcRenderer.invoke("updater:install"),
    openReleasePage: () => ipcRenderer.invoke("updater:openReleasePage"),
    openDownloadUrl: () => ipcRenderer.invoke("updater:openDownloadUrl")
  },
  onWindowCloseCheck: (listener) => {
    const handler = (_event: IpcRendererEvent, payload: WindowCloseCheckPayload) => {
      listener(payload);
    };
    ipcRenderer.on("window:requestCloseCheck", handler);
    return () => {
      ipcRenderer.removeListener("window:requestCloseCheck", handler);
    };
  },
  onWindowMaximizedChanged: (listener) => {
    const handler = (_event: IpcRendererEvent, maximized: boolean) => {
      listener(maximized);
    };
    ipcRenderer.on("window:maximizedChanged", handler);
    return () => {
      ipcRenderer.removeListener("window:maximizedChanged", handler);
    };
  },
  onQuitCancelled: (listener) => {
    const handler = () => {
      listener();
    };
    ipcRenderer.on("window:quitCancelled", handler);
    return () => {
      ipcRenderer.removeListener("window:quitCancelled", handler);
    };
  },
  onWorkspaceChanged: (listener) => {
    const handler = (_event: IpcRendererEvent, events: WorkspaceChangeEvent[]) => {
      listener(events);
    };
    ipcRenderer.on("workspace:changed", handler);
    return () => {
      ipcRenderer.removeListener("workspace:changed", handler);
    };
  },
  onEntriesRenamed: (listener) => {
    const handler = (_event: IpcRendererEvent, event: WorkspaceEntriesRenamedEvent) => {
      listener(event);
    };
    ipcRenderer.on("workspace:entriesRenamed", handler);
    return () => {
      ipcRenderer.removeListener("workspace:entriesRenamed", handler);
    };
  },
  onThemeChanged: (listener) => {
    const handler = (_event: IpcRendererEvent, theme: ThemeMode) => {
      listener(theme);
    };
    ipcRenderer.on("workspace:themeChanged", handler);
    return () => {
      ipcRenderer.removeListener("workspace:themeChanged", handler);
    };
  },
  onAssistantEvent: (listener) => {
    const handler = (_event: IpcRendererEvent, event: AssistantStreamEvent) => {
      listener(event);
    };
    ipcRenderer.on("assistant:event", handler);
    return () => {
      ipcRenderer.removeListener("assistant:event", handler);
    };
  },
  onExpansionChunk: (listener) => {
    const handler = (_event: IpcRendererEvent, event: ExpansionStreamEvent) => {
      listener(event);
    };
    ipcRenderer.on("expansion:chunk", handler);
    return () => {
      ipcRenderer.removeListener("expansion:chunk", handler);
    };
  },
  onBoardChanged: (listener) => {
    const handler = (_event: IpcRendererEvent, event: BoardChangedEvent) => {
      listener(event);
    };
    ipcRenderer.on("board:changed", handler);
    return () => {
      ipcRenderer.removeListener("board:changed", handler);
    };
  },
  onCardsChanged: (listener) => {
    const handler = (_event: IpcRendererEvent, event: BookCardChangedEvent) => {
      listener(event);
    };
    ipcRenderer.on("cards:changed", handler);
    return () => {
      ipcRenderer.removeListener("cards:changed", handler);
    };
  },
  onForeshadowChanged: (listener) => {
    const handler = (_event: IpcRendererEvent, event: ForeshadowChangedEvent) => {
      listener(event);
    };
    ipcRenderer.on("foreshadow:changed", handler);
    return () => {
      ipcRenderer.removeListener("foreshadow:changed", handler);
    };
  },
  onOpenFileInMain: (listener) => {
    const handler = (_event: IpcRendererEvent, relPath: string) => {
      listener(relPath);
    };
    ipcRenderer.on("workspace:openFileInMain", handler);
    return () => {
      ipcRenderer.removeListener("workspace:openFileInMain", handler);
    };
  },
  onUpdateStateChanged: (listener) => {
    const handler = (_event: IpcRendererEvent, state: UpdateStateSnapshot) => {
      listener(state);
    };
    ipcRenderer.on("updater:stateChanged", handler);
    return () => {
      ipcRenderer.removeListener("updater:stateChanged", handler);
    };
  },
  onKbSyncProgress: (listener) => {
    const handler = (_event: IpcRendererEvent, progress: KbSyncProgressEvent) => {
      listener(progress);
    };
    ipcRenderer.on("kb:syncProgress", handler);
    return () => {
      ipcRenderer.removeListener("kb:syncProgress", handler);
    };
  }
};

contextBridge.exposeInMainWorld("novelApi", novelApi);

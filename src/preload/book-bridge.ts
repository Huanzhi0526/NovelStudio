import { ipcRenderer } from "electron";
import type {
  AutoOutlineItem,
  BoardPatchOp,
  BookCard,
  BookCardCollection,
  BookCardUpsertInput,
  BookExportPreviewResult,
  BookExportRequest,
  BookExportResult,
  BookExportTitleMode,
  BookForeshadowStore,
  BookIndexData,
  BookPreferences,
  BookVisualBoard,
  BookVolumeChoice,
  BookWritingStats,
  EntityGraphData,
  ExpansionGenerateRequest,
  ExpansionGenerateResponse,
  ExportCardToMdResult,
  ForeshadowItem,
  ForeshadowStatus,
  ForeshadowUpsertInput,
  IpcResult,
  OutlinePresetData,
  ResolvedMaterial,
  TimeMachineRestoreResult,
  TimeMachineSnapshotDetail,
  TimeMachineSnapshotMeta,
  TimeMachineTrigger
} from "../shared/types";

export interface BookBridgeSlice {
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
}

export function createBookBridge(): BookBridgeSlice {
  return {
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
    }
  };
}

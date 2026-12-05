import { ipcRenderer, type IpcRendererEvent } from "electron";
import type {
  AssistantStreamEvent,
  BoardChangedEvent,
  BookCardChangedEvent,
  ExpansionStreamEvent,
  ForeshadowChangedEvent,
  KbSyncProgressEvent,
  ThemeMode,
  UpdateStateSnapshot,
  WindowCloseCheckPayload,
  WorkspaceChangeEvent,
  WorkspaceEntriesRenamedEvent
} from "../shared/types";

export interface EventsBridgeSlice {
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

function subscribeChannel<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, payload: T) => {
    listener(payload);
  };
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

function subscribeVoidChannel(channel: string, listener: () => void): () => void {
  const handler = () => {
    listener();
  };
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

export function createEventsBridge(): EventsBridgeSlice {
  return {
    onWindowCloseCheck: (listener) => subscribeChannel("window:requestCloseCheck", listener),
    onWindowMaximizedChanged: (listener) => subscribeChannel("window:maximizedChanged", listener),
    onQuitCancelled: (listener) => subscribeVoidChannel("window:quitCancelled", listener),
    onWorkspaceChanged: (listener) => subscribeChannel("workspace:changed", listener),
    onEntriesRenamed: (listener) => subscribeChannel("workspace:entriesRenamed", listener),
    onThemeChanged: (listener) => subscribeChannel("workspace:themeChanged", listener),
    onAssistantEvent: (listener) => subscribeChannel("assistant:event", listener),
    onExpansionChunk: (listener) => subscribeChannel("expansion:chunk", listener),
    onBoardChanged: (listener) => subscribeChannel("board:changed", listener),
    onCardsChanged: (listener) => subscribeChannel("cards:changed", listener),
    onForeshadowChanged: (listener) => subscribeChannel("foreshadow:changed", listener),
    onOpenFileInMain: (listener) => subscribeChannel("workspace:openFileInMain", listener),
    onUpdateStateChanged: (listener) => subscribeChannel("updater:stateChanged", listener),
    onKbSyncProgress: (listener) => subscribeChannel("kb:syncProgress", listener)
  };
}

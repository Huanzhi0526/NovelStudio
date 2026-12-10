import { create } from "zustand";
import type { NovelBridgeApi } from "../../preload/index";
import type {
  AssistantBookScopePayload,
  AssistantManuscriptPermissionScope,
  AssistantRuntimeState,
  AssistantSendPayload,
  AssistantStreamEvent
} from "../../shared/types";
import { sameWorkspacePath } from "./workspace-state-types";

let scopeRequestSeq = 0;

function getApi(): NovelBridgeApi | undefined {
  if (typeof window !== "undefined") {
    return (window as unknown as { novelApi?: NovelBridgeApi }).novelApi;
  }
  return (globalThis as unknown as { novelApi?: NovelBridgeApi }).novelApi;
}

function sameBookKey(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return a === b;
  return sameWorkspacePath(a, b, getApi()?.platform);
}

export interface AssistantStoreState {
  runtime: AssistantRuntimeState | null;
  loading: boolean;
  errorMessage: string | null;
  pendingScope: AssistantBookScopePayload | null;

  initSubscription(): () => void;
  loadScope(scope: AssistantBookScopePayload): Promise<void>;
  syncBookScope(scope: AssistantBookScopePayload): Promise<void>;
  send(payload: AssistantSendPayload): Promise<boolean>;
  stop(): Promise<void>;
  newThread(title?: string): Promise<void>;
  selectThread(threadId: string): Promise<void>;
  renameThread(threadId: string, title: string): Promise<void>;
  deleteThread(threadId: string): Promise<void>;
  countLaterChanges(changeId: string): Promise<number>;
  undoCheckpoint(changeId: string, includeLater: boolean): Promise<boolean>;
  respondPermission(id: string, optionId: string, rememberForSession?: boolean): Promise<void>;
  setMode(modeId: string): Promise<boolean>;
  setManuscriptPermission(
    enabled: boolean,
    permissionScope?: AssistantManuscriptPermissionScope
  ): Promise<boolean>;
  clearError(): void;
}

function scopeFromRuntime(runtime: AssistantRuntimeState | null): AssistantBookScopePayload | undefined {
  if (!runtime) return undefined;
  return {
    bookId: runtime.bookId,
    bookRoot: runtime.bookRoot,
    bookTitle: runtime.bookTitle
  };
}

export const useAssistantStore = create<AssistantStoreState>((set, get) => ({
  runtime: null,
  loading: false,
  errorMessage: null,
  pendingScope: null,

  initSubscription: () => {
    const api = getApi();
    if (!api) return () => {};
    return api.onAssistantEvent((event: AssistantStreamEvent) => {
      const current = get().runtime;
      if (current && !sameBookKey(current.bookKey, event.bookKey)) {
        return;
      }
      if (event.type === "snapshot" || event.type === "done") {
        set({ runtime: event.state });
        if (event.type === "done") {
          const pending = get().pendingScope;
          if (pending) {
            set({ pendingScope: null });
            void get().loadScope(pending);
          }
        }
        return;
      }
      if (event.type === "error") {
        set((s) => ({
          ...(event.state ? { runtime: event.state } : {}),
          errorMessage: event.error,
          ...(s.runtime && !event.state ? { runtime: { ...s.runtime, busy: false } } : {})
        }));
        return;
      }
      if (!current) return;
      if (event.type === "delta") {
        set({
          runtime: {
            ...current,
            partial: event.partial
          }
        });
      } else if (event.type === "thought") {
        set({
          runtime: {
            ...current,
            partialThought: event.partialThought
          }
        });
      } else if (event.type === "tool_step") {
        set({
          runtime: {
            ...current,
            activity: event.activity,
            liveToolSteps: event.steps
          }
        });
      } else if (event.type === "file_change") {
        set({
          runtime: {
            ...current,
            liveFileChanges: event.fileChanges
          }
        });
      } else if (event.type === "permission") {
        set({
          runtime: {
            ...current,
            permissions: event.permissions
          }
        });
      }
    });
  },

  loadScope: async (scope) => {
    const api = getApi();
    if (!api) return;
    const seq = ++scopeRequestSeq;
    set({ loading: true, errorMessage: null });
    try {
      const res = await api.assistant.getState(scope);
      if (seq !== scopeRequestSeq) return;
      if (res.ok) {
        set({ runtime: res.data, loading: false, pendingScope: null });
      } else {
        set({ loading: false, errorMessage: res.error });
      }
    } catch (err) {
      if (seq !== scopeRequestSeq) return;
      set({
        loading: false,
        errorMessage: err instanceof Error ? err.message : String(err)
      });
    }
  },

  syncBookScope: async (scope) => {
    const api = getApi();
    if (!api) return;
    const current = get().runtime;
    if (current?.busy && !sameBookKey(current.bookRoot, scope.bookRoot ?? null)) {
      set({ pendingScope: scope });
    }
    const seq = ++scopeRequestSeq;
    try {
      const res = await api.assistant.setBookScope(scope);
      if (seq !== scopeRequestSeq) return;
      if (res.ok) {
        const latest = get().runtime;
        if (latest?.busy && !sameBookKey(latest.bookKey, res.data.bookKey)) {
          set({ loading: false });
          return;
        }
        set({ runtime: res.data, loading: false, pendingScope: null });
      } else {
        set({ loading: false });
      }
    } catch {
      if (seq === scopeRequestSeq) {
        set({ loading: false });
      }
    }
  },

  send: async (payload) => {
    const api = getApi();
    if (!api) return false;
    set({ errorMessage: null });
    const baseScope = scopeFromRuntime(get().runtime);
    const res = await api.assistant.send({
      ...baseScope,
      ...payload
    });
    if (!res.ok) {
      set({ errorMessage: res.error });
      return false;
    }
    set({ runtime: res.data });
    return true;
  },

  stop: async () => {
    const api = getApi();
    if (!api) return;
    await api.assistant.stop(scopeFromRuntime(get().runtime));
  },

  newThread: async (title) => {
    const api = getApi();
    if (!api) return;
    const res = await api.assistant.newThread({
      ...scopeFromRuntime(get().runtime),
      ...(title ? { title } : {})
    });
    if (res.ok) set({ runtime: res.data, errorMessage: null });
    else set({ errorMessage: res.error });
  },

  selectThread: async (threadId) => {
    const api = getApi();
    if (!api) return;
    const res = await api.assistant.selectThread({
      ...scopeFromRuntime(get().runtime),
      threadId
    });
    if (res.ok) set({ runtime: res.data, errorMessage: null });
    else set({ errorMessage: res.error });
  },

  renameThread: async (threadId, title) => {
    const api = getApi();
    if (!api) return;
    const res = await api.assistant.renameThread({
      ...scopeFromRuntime(get().runtime),
      threadId,
      title
    });
    if (res.ok) set({ runtime: res.data, errorMessage: null });
    else set({ errorMessage: res.error });
  },

  deleteThread: async (threadId) => {
    const api = getApi();
    if (!api) return;
    const res = await api.assistant.deleteThread({
      ...scopeFromRuntime(get().runtime),
      threadId
    });
    if (res.ok) set({ runtime: res.data, errorMessage: null });
    else set({ errorMessage: res.error });
  },

  countLaterChanges: async (changeId) => {
    const api = getApi();
    if (!api) return 0;
    const res = await api.assistant.countLaterChanges({
      ...scopeFromRuntime(get().runtime),
      changeId
    });
    return res.ok ? res.data.count : 0;
  },

  undoCheckpoint: async (changeId, includeLater) => {
    const api = getApi();
    if (!api) return false;
    const res = await api.assistant.undoCheckpoint({
      ...scopeFromRuntime(get().runtime),
      changeId,
      includeLater
    });
    if (!res.ok) {
      set({ errorMessage: res.error });
      return false;
    }
    set({ runtime: res.data, errorMessage: null });
    return true;
  },

  respondPermission: async (id, optionId, rememberForSession) => {
    const api = getApi();
    if (!api) return;
    await api.assistant.respondPermission({
      ...scopeFromRuntime(get().runtime),
      id,
      optionId,
      ...(rememberForSession !== undefined ? { rememberForSession } : {})
    });
  },

  setMode: async (modeId) => {
    const api = getApi();
    if (!api) return false;
    const res = await api.assistant.setMode({
      ...scopeFromRuntime(get().runtime),
      modeId
    });
    if (!res.ok) {
      set({ errorMessage: res.error });
      return false;
    }
    set({ runtime: res.data, errorMessage: null });
    return true;
  },

  setManuscriptPermission: async (enabled, permissionScope) => {
    const api = getApi();
    if (!api) return false;
    const res = await api.assistant.setManuscriptPermission({
      ...scopeFromRuntime(get().runtime),
      enabled,
      ...(permissionScope ? { permissionScope } : {})
    });
    if (!res.ok) {
      set({ errorMessage: res.error });
      return false;
    }
    set({ runtime: res.data, errorMessage: null });
    return true;
  },

  clearError: () => set({ errorMessage: null })
}));

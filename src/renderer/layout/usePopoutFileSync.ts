import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { APP_NAME } from "../../shared/brand";
import { stripDocExtension } from "../../shared/doc-templates";
import type { ThemeMode } from "../../shared/types";
import { useCardStore } from "../stores/card-store";
import { sameWorkspacePath } from "../stores/workspace-state-types";

export type PopoutCloseModalState = {
  requestId: string;
  reason: "close" | "quit";
  error?: string | null;
} | null;

export interface UsePopoutFileSyncOptions {
  relPath: string;
  currentRelPath: string;
  content: string;
  dirty: boolean;
  loading: boolean;
  error: string | null;
  dirtyRef: MutableRefObject<boolean>;
  closeModalOpenRef: MutableRefObject<boolean>;
  draftMaxWaitStartRef: MutableRefObject<number | null>;
  contentHashRef: MutableRefObject<string | undefined>;
  boundWorkspaceRootRef: MutableRefObject<string | undefined>;
  currentRelPathRef: MutableRefObject<string>;
  initWorkspace: (options?: {
    restoreSession?: boolean;
    attachCurrentWorkspace?: boolean;
  }) => Promise<void>;
  initCardsSubscription: () => () => void;
  loadFile: (targetRelPath: string, silent?: boolean) => Promise<void>;
  showFlash: (msg: string, ms?: number) => void;
  setTheme: Dispatch<SetStateAction<ThemeMode>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setCurrentRelPath: Dispatch<SetStateAction<string>>;
  setQuittingLocked: Dispatch<SetStateAction<boolean>>;
  setCloseModal: Dispatch<SetStateAction<PopoutCloseModalState>>;
}

export function usePopoutFileSync(opts: UsePopoutFileSyncOptions): void {
  const {
    relPath,
    currentRelPath,
    content,
    dirty,
    loading,
    error,
    dirtyRef,
    closeModalOpenRef,
    draftMaxWaitStartRef,
    contentHashRef,
    boundWorkspaceRootRef,
    currentRelPathRef,
    initWorkspace,
    initCardsSubscription,
    loadFile,
    showFlash,
    setTheme,
    setError,
    setCurrentRelPath,
    setQuittingLocked,
    setCloseModal
  } = opts;

  useEffect(() => {
    const api = window.novelApi;
    if (!api) return;

    void initWorkspace({ restoreSession: false, attachCurrentWorkspace: true });
    const unsubCards = initCardsSubscription();
    void api.workspace.getSettings().then((res) => {
      if (res.ok) setTheme(res.data.theme);
    });
    void loadFile(relPath);

    const unsubTheme = api.onThemeChanged((nextTheme) => setTheme(nextTheme));
    const unsubWs = api.onWorkspaceChanged((events) => {
      for (const ev of events) {
        if (
          ev.workspaceRoot &&
          boundWorkspaceRootRef.current &&
          !sameWorkspacePath(ev.workspaceRoot, boundWorkspaceRootRef.current, api.platform)
        ) {
          continue;
        }
        if (ev.relPath === currentRelPathRef.current && ev.type === "unlink") {
          showFlash("该文件已在外部被移动或删除，当前内容仍保留在窗口中", 4500);
          if (!dirtyRef.current) {
            setError("该文件已在外部被移动或删除。");
          }
          break;
        }
        if (ev.relPath === currentRelPathRef.current && ev.type === "change" && !dirtyRef.current) {
          void loadFile(currentRelPathRef.current, true);
          break;
        }
        if (ev.relPath.replace(/\\/g, "/").endsWith(".novel-studio/cards.json")) {
          const curBookRoot = useCardStore.getState().bookRoot;
          const curBookId = useCardStore.getState().bookId;
          if (curBookId && curBookRoot) {
            void useCardStore.getState().loadCards(curBookId, curBookRoot);
          }
        }
      }
    });

    const unsubRenamed = api.onEntriesRenamed((ev) => {
      if (
        boundWorkspaceRootRef.current &&
        !sameWorkspacePath(ev.workspaceRoot, boundWorkspaceRootRef.current, api.platform)
      ) {
        return;
      }
      const cur = currentRelPathRef.current;
      for (const pair of ev.pairs) {
        let nextRel: string | null = null;
        if (cur === pair.from) nextRel = pair.to;
        else if (cur.startsWith(`${pair.from}/`)) nextRel = `${pair.to}${cur.slice(pair.from.length)}`;
        if (nextRel && nextRel !== cur) {
          currentRelPathRef.current = nextRel;
          setCurrentRelPath(nextRel);
          const nextName = stripDocExtension(nextRel.split("/").pop() ?? nextRel);
          document.title = `${nextName} - ${APP_NAME}`;
          break;
        }
      }
    });

    const unsubClose = api.onWindowCloseCheck((payload) => {
      void api.window.ackCloseCheck({ requestId: payload.requestId });
      if (closeModalOpenRef.current) {
        void api.window.confirmClose({ requestId: payload.requestId, allow: false });
        return;
      }
      if (!dirtyRef.current) {
        if (payload.reason === "quit") setQuittingLocked(true);
        void api.window.confirmClose({ requestId: payload.requestId, allow: true });
        return;
      }
      setCloseModal({ requestId: payload.requestId, reason: payload.reason, error: null });
    });

    const unsubQuitCancelled = api.onQuitCancelled(() => {
      setQuittingLocked(false);
    });

    return () => {
      unsubCards();
      unsubTheme();
      unsubWs();
      unsubRenamed();
      unsubClose();
      unsubQuitCancelled();
    };
  }, [
    boundWorkspaceRootRef,
    closeModalOpenRef,
    currentRelPathRef,
    dirtyRef,
    initCardsSubscription,
    initWorkspace,
    loadFile,
    relPath,
    setCloseModal,
    setCurrentRelPath,
    setError,
    setQuittingLocked,
    setTheme,
    showFlash
  ]);

  useEffect(() => {
    const api = window.novelApi;
    if (!api?.window?.reportDirtyState) return;
    void api.window.reportDirtyState({ dirty, relPath: currentRelPath });
  }, [dirty, currentRelPath]);

  useEffect(() => {
    const api = window.novelApi;
    const wsRoot = boundWorkspaceRootRef.current;
    if (!api?.drafts || !wsRoot || loading || error || !dirty) {
      draftMaxWaitStartRef.current = null;
      return;
    }

    const now = Date.now();
    if (draftMaxWaitStartRef.current === null) {
      draftMaxWaitStartRef.current = now;
    }
    const elapsed = now - draftMaxWaitStartRef.current;
    const delay = elapsed >= 5000 ? 0 : Math.min(1200, 5000 - elapsed);

    const timer = setTimeout(() => {
      draftMaxWaitStartRef.current = null;
      void api.drafts.save({
        workspaceRoot: wsRoot,
        relPath: currentRelPathRef.current,
        baseContentHash: contentHashRef.current,
        content
      });
    }, delay);
    return () => clearTimeout(timer);
  }, [
    boundWorkspaceRootRef,
    content,
    contentHashRef,
    currentRelPathRef,
    dirty,
    draftMaxWaitStartRef,
    error,
    loading
  ]);
}

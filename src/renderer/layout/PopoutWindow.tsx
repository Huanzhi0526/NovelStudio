import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BookOpenText, ClockCounterClockwise } from "@phosphor-icons/react";
import { APP_NAME } from "../../shared/brand";
import { stripDocExtension } from "../../shared/doc-templates";
import type { DraftRecoveryEntry, ThemeMode } from "../../shared/types";
import { NovelEditorPane, type StandaloneEditorBuffer } from "../editor/NovelEditorPane";
import { useCardStore } from "../stores/card-store";
import { useEditorPrefsStore } from "../stores/editor-prefs-store";
import { resolveBookIdForRelPath } from "../stores/workspace-state-types";
import { useWorkspaceStore } from "../stores/workspace-store";
import { UnsavedChangesDialog } from "./UnsavedChangesModal";
import { usePopoutFileSync, type PopoutCloseModalState } from "./usePopoutFileSync";

export interface PopoutWindowProps {
  relPath: string;
}

export function PopoutWindow({ relPath }: PopoutWindowProps) {
  const [currentRelPath, setCurrentRelPath] = useState(relPath);
  const [theme, setTheme] = useState<ThemeMode>("cornflower");
  const [content, setContent] = useState("");
  const [savedContent, setSavedContent] = useState("");
  const [lastSavedAt, setLastSavedAt] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [recoverableDraft, setRecoverableDraft] = useState<DraftRecoveryEntry | null>(null);
  const [recoveredFromDraft, setRecoveredFromDraft] = useState(false);
  const [quittingLocked, setQuittingLocked] = useState(false);
  const [closeModal, setCloseModal] = useState<PopoutCloseModalState>(null);

  const initWorkspace = useWorkspaceStore((s) => s.init);
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const loadCards = useCardStore((s) => s.loadCards);
  const initCardsSubscription = useCardStore((s) => s.initCardsSubscription);
  const isCanvas = currentRelPath.toLowerCase().endsWith(".canvas");
  const dirty = content !== savedContent;
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  const loadingRef = useRef(loading);
  loadingRef.current = loading;
  const savingRef = useRef(saving);
  savingRef.current = saving;
  const latestContentRef = useRef(content);
  latestContentRef.current = content;
  const closeModalOpenRef = useRef(false);
  closeModalOpenRef.current = closeModal !== null;
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftMaxWaitStartRef = useRef<number | null>(null);
  const contentHashRef = useRef<string | undefined>(undefined);
  const boundWorkspaceRootRef = useRef<string | undefined>(undefined);
  const currentRelPathRef = useRef(currentRelPath);
  currentRelPathRef.current = currentRelPath;

  const showFlash = useCallback((msg: string, ms = 2400) => {
    setFlash(msg);
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    flashTimerRef.current = setTimeout(() => {
      flashTimerRef.current = null;
      setFlash(null);
    }, ms);
  }, []);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current) {
        clearTimeout(flashTimerRef.current);
        flashTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    setCurrentRelPath(relPath);
  }, [relPath]);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  const loadFile = useCallback(async (targetRelPath: string, silent = false) => {
    const api = window.novelApi;
    if (!api) return;
    if (!silent) setLoading(true);
    const res = await api.file.read(targetRelPath, boundWorkspaceRootRef.current);
    if (currentRelPathRef.current !== targetRelPath) return;
    if (!res.ok) {
      if (!silent) {
        setError(res.error);
        setLoading(false);
      }
      return;
    }
    if (res.data.workspaceRoot && !boundWorkspaceRootRef.current) {
      boundWorkspaceRootRef.current = res.data.workspaceRoot;
    }
    if (silent && dirtyRef.current) return;
    contentHashRef.current = res.data.contentHash;
    setContent(res.data.content);
    setSavedContent(res.data.content);
    setError(null);
    if (!silent) {
      setLoading(false);
      const wsRoot = res.data.workspaceRoot ?? boundWorkspaceRootRef.current;
      if (wsRoot && api.drafts) {
        void api.drafts.listForWorkspace(wsRoot).then((draftRes) => {
          if (!draftRes.ok || currentRelPathRef.current !== targetRelPath) return;
          const match = draftRes.data.find(
            (d) => d.relPath === targetRelPath && d.content !== res.data.content
          );
          setRecoverableDraft(match ?? null);
        });
      }
    }
  }, []);

  usePopoutFileSync({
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
  });

  useEffect(() => {
    if (!snapshot) return;
    const bookId = resolveBookIdForRelPath(snapshot, currentRelPath) ?? snapshot.books[0]?.id;
    const book = snapshot.books.find((b) => b.id === bookId) ?? snapshot.books[0] ?? null;
    if (book) {
      useWorkspaceStore.getState().setActiveBook(book.id);
      void loadCards(book.id, book.bookRoot);
      void useEditorPrefsStore.getState().loadBookContextData(book.id, book.bookRoot);
    }
  }, [snapshot, currentRelPath, loadCards]);

  const handleSave = useCallback(async (): Promise<boolean> => {
    const api = window.novelApi;
    if (!api || loadingRef.current || savingRef.current) return false;
    setSaving(true);
    const reqRelPath = currentRelPathRef.current;
    const targetContent = latestContentRef.current;
    const res = await api.file.write({
      relPath: reqRelPath,
      content: targetContent,
      expectedHash: contentHashRef.current,
      workspaceRoot: boundWorkspaceRootRef.current
    });
    setSaving(false);
    if (!res.ok) {
      showFlash(res.error, 4000);
      setCloseModal((prev) => (prev ? { ...prev, error: res.error } : prev));
      return false;
    }
    if (currentRelPathRef.current !== reqRelPath) return false;
    contentHashRef.current = res.data.contentHash;
    setSavedContent(targetContent);
    setLastSavedAt(new Date().toISOString());
    setError(null);
    setRecoverableDraft(null);
    setRecoveredFromDraft(false);
    const stillDirty = latestContentRef.current !== targetContent;
    if (boundWorkspaceRootRef.current && api.drafts && !stillDirty) {
      void api.drafts.clear({ workspaceRoot: boundWorkspaceRootRef.current, relPath: reqRelPath });
    }
    showFlash("已保存", 2000);
    return true;
  }, [showFlash]);

  const standaloneBuffer = useMemo<StandaloneEditorBuffer>(
    () => ({
      relPath: currentRelPath,
      name: currentRelPath.split("/").pop() ?? currentRelPath,
      content,
      savedContent,
      lastSavedAt,
      dirty,
      recoveredFromDraft,
      loading,
      saving,
      error: error ?? undefined,
      onChange: setContent,
      onSave: handleSave,
      onRestored: (restoredContent, contentHash) => {
        if (contentHash) contentHashRef.current = contentHash;
        setContent(restoredContent);
        setSavedContent(restoredContent);
        setRecoveredFromDraft(false);
        setError(null);
      },
      onNotify: (msg) => showFlash(msg, 2400)
    }),
    [
      content,
      currentRelPath,
      dirty,
      error,
      handleSave,
      lastSavedAt,
      loading,
      recoveredFromDraft,
      savedContent,
      saving,
      showFlash
    ]
  );

  const fileName = stripDocExtension(currentRelPath.split("/").pop() ?? currentRelPath);
  const displayRelPath = stripDocExtension(currentRelPath);

  useEffect(() => {
    document.title = `${fileName} - ${APP_NAME}`;
  }, [fileName]);

  return (
    <div className="ns-popout-shell">
      <header className="ns-popout-header">
        <div className="ns-popout-title-group">
          <BookOpenText size={14} weight="duotone" style={{ color: "var(--accent-primary)" }} />
          <span className="ns-popout-path" title={displayRelPath}>
            {displayRelPath}
          </span>
        </div>
        {flash && <span className="ns-status-flash">{flash}</span>}
      </header>

      {recoverableDraft && (
        <div className="ns-first-edit-hint" role="status">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <ClockCounterClockwise size={13} style={{ color: "var(--color-warning)" }} />
            检测到上次未保存草稿（{recoverableDraft.content.length.toLocaleString("zh-CN")} 字符），是否恢复？
          </span>
          <div style={{ display: "inline-flex", gap: 6 }}>
            <button
              type="button"
              className="ns-btn ns-btn-compact ns-btn-primary"
              onClick={() => {
                if (recoverableDraft.baseContentHash) {
                  contentHashRef.current = recoverableDraft.baseContentHash;
                }
                setContent(recoverableDraft.content);
                setRecoveredFromDraft(true);
                setRecoverableDraft(null);
              }}
            >
              恢复草稿
            </button>
            <button
              type="button"
              className="ns-btn ns-btn-compact"
              onClick={() => {
                const api = window.novelApi;
                if (api?.drafts && boundWorkspaceRootRef.current) {
                  void api.drafts.clear({
                    workspaceRoot: boundWorkspaceRootRef.current,
                    relPath: currentRelPathRef.current
                  });
                }
                setRecoverableDraft(null);
              }}
            >
              丢弃
            </button>
          </div>
        </div>
      )}

      <main className="ns-popout-main">
        {isCanvas ? (
          <div className="ns-watermark">
            <h3>白板已统一整合至主窗口底部「白板」</h3>
            <p>请在主窗口底部打开「白板」查看或弹出独立白板窗口。</p>
          </div>
        ) : (
          <NovelEditorPane relPath={currentRelPath} standaloneBuffer={standaloneBuffer} />
        )}
      </main>

      {closeModal && (
        <UnsavedChangesDialog
          open={true}
          title={closeModal.reason === "quit" ? "退出前保存未保存修改" : "关闭副窗口前保存未保存修改"}
          message={`「${fileName}」尚有未保存的修改。`}
          saveLabel={closeModal.reason === "quit" ? "保存并退出" : "保存并关闭"}
          discardLabel={closeModal.reason === "quit" ? "放弃修改并退出" : "放弃修改并关闭"}
          files={[{ relPath: currentRelPath, name: fileName }]}
          error={closeModal.error}
          onSaveAll={async () => {
            const ok = await handleSave();
            if (!ok) return;
            const { requestId, reason } = closeModal;
            setCloseModal(null);
            if (reason === "quit") setQuittingLocked(true);
            await window.novelApi?.window.confirmClose({ requestId, allow: true });
          }}
          onDiscardAll={async () => {
            const api = window.novelApi;
            if (api?.drafts && boundWorkspaceRootRef.current) {
              await api.drafts.clear({
                workspaceRoot: boundWorkspaceRootRef.current,
                relPath: currentRelPathRef.current
              });
            }
            const { requestId, reason } = closeModal;
            setCloseModal(null);
            if (reason === "quit") setQuittingLocked(true);
            await api?.window.confirmClose({ requestId, allow: true });
          }}
          onCancel={async () => {
            const { requestId } = closeModal;
            setCloseModal(null);
            await window.novelApi?.window.confirmClose({ requestId, allow: false });
          }}
        />
      )}

      {quittingLocked && (
        <div className="ns-quit-lock-overlay" role="status" aria-live="polite">
          <span>正在等待其他窗口确认退出…</span>
        </div>
      )}
    </div>
  );
}

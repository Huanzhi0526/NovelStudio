import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DownloadSimple } from "@phosphor-icons/react";
import type {
  BookExportFormat,
  BookExportPreviewResult,
  BookExportResult,
  BookExportTitleMode,
  BookVolumeChoice
} from "../../shared/types";
import { ModalShell } from "../layout/ModalShell";
import { toWorkspaceRelPath } from "../stores/board-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import { ExportChapterSelector, type UnsavedExportChapterItem } from "./ExportChapterSelector";
import { ExportFormatOptions } from "./ExportFormatOptions";

export function ExportBookModal() {
  const open = useWorkspaceStore((s) => s.exportModalOpen);
  const setExportModalOpen = useWorkspaceStore((s) => s.setExportModalOpen);
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const settings = useWorkspaceStore((s) => s.settings);
  const dirtyPathsKey = useWorkspaceStore((s) =>
    Object.keys(s.openFiles)
      .filter((k) => s.openFiles[k]?.dirty)
      .sort()
      .join("\0")
  );
  const dirtyMainSet = useMemo(
    () => new Set(dirtyPathsKey ? dirtyPathsKey.split("\0") : []),
    [dirtyPathsKey]
  );
  const saveFile = useWorkspaceStore((s) => s.saveFile);
  const setSidebarTab = useWorkspaceStore((s) => s.setSidebarTab);
  const flashStatus = useWorkspaceStore((s) => s.flashStatus);

  const activeBook =
    snapshot?.books.find((b) => b.id === activeBookId) ?? snapshot?.books[0] ?? null;

  const [format, setFormat] = useState<BookExportFormat>("epub");
  const [titleMode, setTitleMode] = useState<BookExportTitleMode>(
    settings?.exportTitleMode ?? "smart_dedupe"
  );
  const [bookTitle, setBookTitle] = useState("");
  const [author, setAuthor] = useState("");
  const [volumes, setVolumes] = useState<BookVolumeChoice[]>([]);
  const [exportWholeBook, setExportWholeBook] = useState(true);
  const [selectedVols, setSelectedVols] = useState<Set<string>>(new Set());
  const [loadingVols, setLoadingVols] = useState(false);
  const [preview, setPreview] = useState<BookExportPreviewResult | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [dirtyPopoutPaths, setDirtyPopoutPaths] = useState<string[]>([]);
  const [unsavedConfirmChapters, setUnsavedConfirmChapters] = useState<
    UnsavedExportChapterItem[] | null
  >(null);
  const [exporting, setExporting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<BookExportResult | null>(null);
  const previewReqIdRef = useRef(0);

  useEffect(() => {
    if (!open || !activeBook) return;
    setBookTitle(activeBook.title);
    setTitleMode(settings?.exportTitleMode ?? "smart_dedupe");
    setResult(null);
    setErrorMsg(null);
    setPreview(null);
    setPreviewError(null);
    setUnsavedConfirmChapters(null);
    setExportWholeBook(true);
    const api = window.novelApi;
    if (!api) return;
    setLoadingVols(true);
    void api.export
      .listVolumes({ bookRoot: activeBook.bookRoot, bookId: activeBook.id })
      .then((res) => {
        setLoadingVols(false);
        if (res.ok) {
          setVolumes(res.data);
          setSelectedVols(new Set(res.data.map((v) => v.name)));
        } else {
          setErrorMsg(res.error);
        }
      });
    if (api.window?.getDirtyPopoutPaths) {
      void api.window.getDirtyPopoutPaths().then((res) => {
        if (res.ok) setDirtyPopoutPaths(res.data);
      });
    }
  }, [open, activeBook, settings?.exportTitleMode]);

  const selectedVolNames = useMemo(
    () => (exportWholeBook ? undefined : Array.from(selectedVols)),
    [exportWholeBook, selectedVols]
  );

  const loadPreview = useCallback(async () => {
    const api = window.novelApi;
    if (!open || !api || !activeBook) return;
    const reqId = ++previewReqIdRef.current;
    if (!exportWholeBook && selectedVols.size === 0) {
      setPreview({ volumeCount: 0, chapterCount: 0, wordCount: 0, chapters: [] });
      setPreviewError(null);
      setLoadingPreview(false);
      return;
    }
    setLoadingPreview(true);
    setPreviewError(null);
    const res = await api.export.preview({
      bookRoot: activeBook.bookRoot,
      bookId: activeBook.id,
      volumeNames: selectedVolNames,
      titleMode
    });
    if (reqId !== previewReqIdRef.current) return;
    setLoadingPreview(false);
    if (res.ok) {
      setPreview(res.data);
      setPreviewError(null);
    } else {
      setPreview(null);
      setPreviewError(res.error);
    }
  }, [open, activeBook, exportWholeBook, selectedVols.size, selectedVolNames, titleMode]);

  useEffect(() => {
    void loadPreview();
  }, [loadPreview]);

  const handleTitleModeChange = (nextMode: BookExportTitleMode) => {
    setTitleMode(nextMode);
    const api = window.novelApi;
    if (api?.settings) {
      void api.settings.updateApp({ exportTitleMode: nextMode }).then((res) => {
        if (res.ok) useWorkspaceStore.setState({ settings: res.data });
      });
    }
  };

  const toggleVolume = (name: string) => {
    setSelectedVols((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const collectDirtyChaptersInScope = useCallback(
    (popoutPaths: readonly string[]) => {
      if (!preview || !activeBook || !snapshot) return [];
      const popoutSet = new Set(popoutPaths);
      const latestOpenFiles = useWorkspaceStore.getState().openFiles;
      const list: UnsavedExportChapterItem[] = [];
      for (const chap of preview.chapters) {
        const wsRelPath = toWorkspaceRelPath(activeBook, snapshot.mode, chap.bookRelPath);
        const dirtyMain = Boolean(latestOpenFiles[wsRelPath]?.dirty);
        const dirtyPopout = popoutSet.has(wsRelPath);
        if (dirtyMain || dirtyPopout) {
          list.push({ wsRelPath, title: chap.title, inPopoutOnly: !dirtyMain && dirtyPopout });
        }
      }
      return list;
    },
    [preview, activeBook, snapshot]
  );

  const dirtyPopoutSet = useMemo(() => new Set(dirtyPopoutPaths), [dirtyPopoutPaths]);

  const executeExport = async () => {
    const api = window.novelApi;
    if (!api || !activeBook) return;
    const volumeNames = exportWholeBook ? undefined : Array.from(selectedVols);
    if (!exportWholeBook && (!volumeNames || volumeNames.length === 0)) {
      setErrorMsg("请至少勾选一个分卷，或选择「整书导出」。");
      return;
    }

    setExporting(true);
    setErrorMsg(null);
    setResult(null);
    const res = await api.export.run({
      bookId: activeBook.id,
      bookRoot: activeBook.bookRoot,
      bookTitle: bookTitle.trim() || activeBook.title,
      author: author.trim() || undefined,
      format,
      volumeNames,
      titleMode
    });
    setExporting(false);

    if (!res.ok) {
      setErrorMsg(res.error);
      return;
    }
    if (res.data.canceled) return;
    setResult(res.data);
    setUnsavedConfirmChapters(null);
    flashStatus(
      `导出成功：共 ${res.data.chapterCount} 章（${res.data.wordCount.toLocaleString("zh-CN")} 字）`
    );
  };

  const handleExportClick = async () => {
    if (!activeBook || loadingPreview) return;
    if (previewError) {
      setErrorMsg(previewError);
      return;
    }
    if (!exportWholeBook && selectedVols.size === 0) {
      setErrorMsg("请至少勾选一个分卷，或选择「整书导出」。");
      return;
    }
    let latestPopouts = dirtyPopoutPaths;
    const api = window.novelApi;
    if (api?.window?.getDirtyPopoutPaths) {
      const pRes = await api.window.getDirtyPopoutPaths();
      if (pRes.ok) {
        latestPopouts = pRes.data;
        setDirtyPopoutPaths(pRes.data);
      }
    }
    const dirtyList = collectDirtyChaptersInScope(latestPopouts);
    if (dirtyList.length > 0) {
      setErrorMsg(null);
      setUnsavedConfirmChapters(dirtyList);
      return;
    }
    await executeExport();
  };

  const handleSaveAllAndExport = async () => {
    if (!unsavedConfirmChapters) return;
    const mainDirty = unsavedConfirmChapters.filter((item) => !item.inPopoutOnly);
    const popoutOnly = unsavedConfirmChapters.filter((item) => item.inPopoutOnly);
    if (popoutOnly.length > 0) {
      setErrorMsg("以下章节在独立副窗口中有未保存改动，请先切回副窗口按 Ctrl+S 保存，或点击「仅导出已保存版本」。");
      return;
    }
    setExporting(true);
    setErrorMsg(null);
    for (const item of mainDirty) {
      const ok = await saveFile(item.wsRelPath);
      if (!ok || useWorkspaceStore.getState().openFiles[item.wsRelPath]?.dirty) {
        setExporting(false);
        setErrorMsg(
          useWorkspaceStore.getState().errorMessage ??
            `保存章节「${item.title}」失败，已中止导出。`
        );
        return;
      }
    }
    await loadPreview();
    const stillDirty = collectDirtyChaptersInScope(dirtyPopoutPaths);
    if (stillDirty.length > 0) {
      setExporting(false);
      setUnsavedConfirmChapters(stillDirty);
      setErrorMsg("部分章节仍在编辑中尚未保存，请再次确认后再导出。");
      return;
    }
    await executeExport();
  };

  const handleJumpToReorder = () => {
    setExportModalOpen(false);
    setSidebarTab("files");
    flashStatus("请在左侧目录树中拖拽章节调整顺序");
  };

  return (
    <ModalShell
      open={open}
      onClose={() => setExportModalOpen(false)}
      title="导出作品"
      subtitle="按目录树顺序导出纯净书稿，自动清理颜色标记、扩写提示与双链"
      icon={<DownloadSimple size={16} style={{ color: "var(--accent-primary)" }} />}
      size="lg"
      bodyClassName="ns-export-body"
      footer={
        <div className="ns-evidence-footer">
          <span className="ns-muted-text">支持整书或按分卷导出纯正书稿</span>
          <div style={{ display: "inline-flex", gap: 8 }}>
            <button
              type="button"
              className="ns-btn ns-btn-compact"
              onClick={() => setExportModalOpen(false)}
            >
              <span>关闭</span>
            </button>
            <button
              type="button"
              data-autofocus="true"
              className="ns-btn ns-btn-compact ns-btn-primary"
              disabled={!activeBook || exporting || loadingPreview || Boolean(previewError)}
              onClick={() => void handleExportClick()}
            >
              <DownloadSimple size={12} />
              <span>{exporting ? "处理中…" : loadingPreview ? "正在扫描…" : "选择保存位置并导出"}</span>
            </button>
          </div>
        </div>
      }
    >
      {!activeBook ? (
        <div className="ns-ref-banner is-error">请先打开一部小说作品再执行导出。</div>
      ) : (
        <>
          <ExportFormatOptions
            bookTitle={bookTitle}
            author={author}
            format={format}
            titleMode={titleMode}
            exportWholeBook={exportWholeBook}
            loadingVols={loadingVols}
            volumes={volumes}
            selectedVols={selectedVols}
            onChangeBookTitle={setBookTitle}
            onChangeAuthor={setAuthor}
            onChangeFormat={setFormat}
            onChangeTitleMode={handleTitleModeChange}
            onChangeExportWholeBook={setExportWholeBook}
            onToggleVolume={toggleVolume}
          />
          <ExportChapterSelector
            activeBook={activeBook}
            snapshot={snapshot}
            preview={preview}
            loadingPreview={loadingPreview}
            previewError={previewError}
            dirtyMainSet={dirtyMainSet}
            dirtyPopoutSet={dirtyPopoutSet}
            unsavedConfirmChapters={unsavedConfirmChapters}
            exporting={exporting}
            errorMsg={errorMsg}
            result={result}
            onJumpToReorder={handleJumpToReorder}
            onSaveAllAndExport={() => void handleSaveAllAndExport()}
            onExecuteExport={() => void executeExport()}
            onDismissUnsavedConfirm={() => setUnsavedConfirmChapters(null)}
          />
        </>
      )}
    </ModalShell>
  );
}

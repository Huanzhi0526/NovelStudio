import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowUpDown, CheckCircle2, Download, Save } from "lucide-react";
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

const FORMAT_OPTIONS: ReadonlyArray<{ id: BookExportFormat; label: string; desc: string }> = [
  { id: "txt", label: "TXT 纯文本", desc: "UTF-8 通用纯文本，自动清洗 Markdown 与未采纳提示" },
  { id: "epub", label: "EPUB 3 电子书", desc: "合规 EPUB 3.0 容器，含目录导航与中文首行缩进排版" },
  { id: "docx", label: "DOCX Word 文档", desc: "规范 Word 标题层级与首行缩进段落，方便投稿与审校" }
];

const TITLE_MODE_OPTIONS: ReadonlyArray<{ id: BookExportTitleMode; label: string }> = [
  { id: "smart_dedupe", label: "智能合并去重（推荐 · 优先正文首行 # 标题并去重）" },
  { id: "filename_strip_h1", label: "使用文件名作章名（剥离正文首行 # 标题）" },
  { id: "body_only", label: "仅保留正文原有标题（不额外插外层章名）" }
];

export function ExportBookModal() {
  const open = useWorkspaceStore((s) => s.exportModalOpen);
  const setExportModalOpen = useWorkspaceStore((s) => s.setExportModalOpen);
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const settings = useWorkspaceStore((s) => s.settings);
  const openFiles = useWorkspaceStore((s) => s.openFiles);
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
    Array<{ wsRelPath: string; title: string; inPopoutOnly?: boolean }> | null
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
      const list: Array<{ wsRelPath: string; title: string; inPopoutOnly?: boolean }> = [];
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
    if (!activeBook) return;
    if (loadingPreview) return;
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
    flashStatus("请在左侧目录树中拖拽章节调整顺序（自动写入 .novel-studio/order.json）");
  };

  return (
    <ModalShell
      open={open}
      onClose={() => setExportModalOpen(false)}
      title="导出作品"
      subtitle="遵循 .novel-studio/order.json 排章顺序，自动清洗扩写提示与双链"
      icon={<Download size={16} style={{ color: "var(--accent-primary)" }} />}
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
              <Download size={12} />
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
          <div className="ns-export-row">
            <label className="ns-export-field">
              <span>书名</span>
              <input
                type="text"
                className="ns-input"
                value={bookTitle}
                onChange={(e) => setBookTitle(e.target.value)}
                placeholder="作品名称"
              />
            </label>
            <label className="ns-export-field">
              <span>作者名（可选）</span>
              <input
                type="text"
                className="ns-input"
                value={author}
                onChange={(e) => setAuthor(e.target.value)}
                placeholder="笔名 / 作者名"
              />
            </label>
          </div>

          <div className="ns-export-block">
            <div className="ns-export-label">导出格式</div>
            <div className="ns-export-formats">
              {FORMAT_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`ns-export-format-card ${format === opt.id ? "is-active" : ""}`}
                  onClick={() => setFormat(opt.id)}
                >
                  <div className="ns-export-format-title">{opt.label}</div>
                  <div className="ns-export-format-desc">{opt.desc}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="ns-export-block">
            <label className="ns-export-field">
              <span>章节标题处理</span>
              <select
                className="ns-input"
                value={titleMode}
                onChange={(e) => handleTitleModeChange(e.target.value as BookExportTitleMode)}
              >
                {TITLE_MODE_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="ns-export-block">
            <div className="ns-export-label-row">
              <span>导出范围</span>
              <label className="ns-export-checkbox">
                <input
                  type="checkbox"
                  checked={exportWholeBook}
                  onChange={(e) => setExportWholeBook(e.target.checked)}
                />
                <span>整书导出（全部正文章节）</span>
              </label>
            </div>

            {!exportWholeBook && (
              <div className="ns-export-volumes">
                {loadingVols ? (
                  <span className="ns-muted-text">读取分卷列表中…</span>
                ) : volumes.length === 0 ? (
                  <span className="ns-muted-text">正文/ 目录下暂未发现可勾选分卷</span>
                ) : (
                  volumes.map((v) => (
                    <label key={v.relPath} className="ns-export-vol-item">
                      <input
                        type="checkbox"
                        checked={selectedVols.has(v.name)}
                        onChange={() => toggleVolume(v.name)}
                      />
                      <span>{v.name}</span>
                      <span className="ns-badge">{v.chapterCount} 章</span>
                    </label>
                  ))
                )}
              </div>
            )}
          </div>

          <div className="ns-export-block">
            <div className="ns-export-label-row">
              <span>
                即将导出的章节顺序预览（共 {preview?.chapterCount ?? 0} 章 /{" "}
                {(preview?.wordCount ?? 0).toLocaleString("zh-CN")} 字）
              </span>
              <button
                type="button"
                className="ns-btn ns-btn-compact"
                onClick={handleJumpToReorder}
                title="关闭弹窗并前往左侧目录树拖拽排序"
              >
                <ArrowUpDown size={12} />
                <span>调整章节排序</span>
              </button>
            </div>

            <div className="ns-export-preview-list">
              {loadingPreview ? (
                <div className="ns-muted-text" style={{ padding: "8px 4px" }}>
                  正在扫描导出章序…
                </div>
              ) : previewError ? (
                <div className="ns-ref-banner is-error" style={{ margin: "4px 0" }}>
                  章节预览加载失败：{previewError}
                </div>
              ) : !preview || preview.chapters.length === 0 ? (
                <div className="ns-muted-text" style={{ padding: "8px 4px" }}>
                  当前范围暂无可导出的正文章节。
                </div>
              ) : (
                preview.chapters.map((chap, idx) => {
                  const wsRelPath =
                    activeBook && snapshot
                      ? toWorkspaceRelPath(activeBook, snapshot.mode, chap.bookRelPath)
                      : chap.relPath;
                  const isDirty = Boolean(openFiles[wsRelPath]?.dirty) || dirtyPopoutSet.has(wsRelPath);
                  return (
                    <div key={chap.relPath} className="ns-export-preview-row">
                      <span className="ns-export-preview-idx">{idx + 1}.</span>
                      <span className="ns-export-preview-title" title={chap.bookRelPath}>
                        {chap.title}
                      </span>
                      {preview.volumeCount > 1 && (
                        <span className="ns-badge is-muted">{chap.volumeTitle}</span>
                      )}
                      {isDirty && (
                        <span className="ns-badge is-warning" title="编辑器有未保存修改">
                          未保存
                        </span>
                      )}
                      <span className="ns-export-preview-words">
                        {chap.wordCount.toLocaleString("zh-CN")} 字
                      </span>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {unsavedConfirmChapters && unsavedConfirmChapters.length > 0 && (
            <div className="ns-export-unsaved-box" role="alertdialog" aria-label="导出前未保存章节确认">
              <div className="ns-export-unsaved-head">
                <AlertTriangle size={14} style={{ color: "var(--color-warning)", flexShrink: 0 }} />
                <span>
                  本次导出范围中有 {unsavedConfirmChapters.length} 个章节尚有未保存改动：
                </span>
              </div>
              <ul className="ns-export-unsaved-list">
                {unsavedConfirmChapters.map((item) => (
                  <li key={item.wsRelPath}>
                    <strong>{item.title}</strong>
                    <span className="ns-muted-text">
                      （{item.wsRelPath}
                      {item.inPopoutOnly ? " · 独立副窗口" : ""}）
                    </span>
                  </li>
                ))}
              </ul>
              <div className="ns-export-unsaved-actions">
                <button
                  type="button"
                  className="ns-btn ns-btn-compact ns-btn-primary"
                  disabled={exporting}
                  onClick={() => void handleSaveAllAndExport()}
                >
                  <Save size={12} />
                  <span>保存全部并导出</span>
                </button>
                <button
                  type="button"
                  className="ns-btn ns-btn-compact"
                  disabled={exporting}
                  onClick={() => void executeExport()}
                >
                  <span>仅导出已保存版本</span>
                </button>
                <button
                  type="button"
                  className="ns-btn ns-btn-compact"
                  disabled={exporting}
                  onClick={() => setUnsavedConfirmChapters(null)}
                >
                  <span>取消</span>
                </button>
              </div>
            </div>
          )}

          {errorMsg && <div className="ns-ref-banner is-error">{errorMsg}</div>}

          {result && (
            <div className="ns-ref-banner is-success">
              <CheckCircle2 size={14} />
              <div>
                <div>
                  导出完成：{result.volumeCount} 卷 / {result.chapterCount} 章 /{" "}
                  {result.wordCount.toLocaleString("zh-CN")} 字
                </div>
                <code className="ns-ref-path">{result.outputPath}</code>
              </div>
            </div>
          )}
        </>
      )}
    </ModalShell>
  );
}

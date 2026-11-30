import { useEffect, useState } from "react";
import { CheckCircle2, Download } from "lucide-react";
import type { BookExportFormat, BookExportResult, BookVolumeChoice } from "../../shared/types";
import { ModalShell } from "../layout/ModalShell";
import { useWorkspaceStore } from "../stores/workspace-store";

const FORMAT_OPTIONS: ReadonlyArray<{ id: BookExportFormat; label: string; desc: string }> = [
  { id: "txt", label: "TXT 纯文本", desc: "UTF-8 通用纯文本，自动清洗 Markdown 与未采纳提示" },
  { id: "epub", label: "EPUB 3 电子书", desc: "合规 EPUB 3.0 容器，含目录导航与中文首行缩进排版" },
  { id: "docx", label: "DOCX Word 文档", desc: "规范 Word 标题层级与首行缩进段落，方便投稿与审校" }
];

export function ExportBookModal() {
  const open = useWorkspaceStore((s) => s.exportModalOpen);
  const setExportModalOpen = useWorkspaceStore((s) => s.setExportModalOpen);
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const flashStatus = useWorkspaceStore((s) => s.flashStatus);

  const activeBook =
    snapshot?.books.find((b) => b.id === activeBookId) ?? snapshot?.books[0] ?? null;

  const [format, setFormat] = useState<BookExportFormat>("epub");
  const [bookTitle, setBookTitle] = useState("");
  const [author, setAuthor] = useState("");
  const [volumes, setVolumes] = useState<BookVolumeChoice[]>([]);
  const [exportWholeBook, setExportWholeBook] = useState(true);
  const [selectedVols, setSelectedVols] = useState<Set<string>>(new Set());
  const [loadingVols, setLoadingVols] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<BookExportResult | null>(null);

  useEffect(() => {
    if (!open || !activeBook) return;
    setBookTitle(activeBook.title);
    setResult(null);
    setErrorMsg(null);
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
  }, [open, activeBook]);

  const toggleVolume = (name: string) => {
    setSelectedVols((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const handleExport = async () => {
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
      volumeNames
    });
    setExporting(false);

    if (!res.ok) {
      setErrorMsg(res.error);
      return;
    }
    if (res.data.canceled) return;
    setResult(res.data);
    flashStatus(
      `导出成功：共 ${res.data.chapterCount} 章（${res.data.wordCount.toLocaleString("zh-CN")} 字）`
    );
  };

  return (
    <ModalShell
      open={open}
      onClose={() => setExportModalOpen(false)}
      title="导出作品"
      subtitle="遵循 .novel-studio/order.json 排章顺序，自动清洗扩写提示与双链"
      icon={<Download size={16} style={{ color: "var(--accent-primary)" }} />}
      size="md"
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
              disabled={!activeBook || exporting}
              onClick={() => void handleExport()}
            >
              <Download size={12} />
              <span>{exporting ? "导出中…" : "选择保存位置并导出"}</span>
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

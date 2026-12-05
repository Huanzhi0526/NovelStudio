import type {
  BookExportFormat,
  BookExportTitleMode,
  BookVolumeChoice
} from "../../shared/types";
import { FlatSelect, MinimalCheck } from "../components/ui";

const FORMAT_OPTIONS: ReadonlyArray<{ id: BookExportFormat; label: string; desc: string }> = [
  { id: "txt", label: "TXT 纯文本", desc: "通用纯文本，自动清理排版标记与未采纳提示" },
  { id: "epub", label: "EPUB 电子书", desc: "标准电子书格式，含目录导航与中文首行缩进" },
  { id: "docx", label: "DOCX Word 文档", desc: "规范 Word 标题层级与首行缩进，方便投稿与审校" }
];

const TITLE_MODE_OPTIONS: ReadonlyArray<{ id: BookExportTitleMode; label: string }> = [
  { id: "smart_dedupe", label: "智能合并去重（推荐 · 自动识别章节标题）" },
  { id: "filename_strip_h1", label: "使用章节名作为标题" },
  { id: "body_only", label: "仅保留正文原有标题" }
];

export interface ExportFormatOptionsProps {
  bookTitle: string;
  author: string;
  format: BookExportFormat;
  titleMode: BookExportTitleMode;
  exportWholeBook: boolean;
  loadingVols: boolean;
  volumes: readonly BookVolumeChoice[];
  selectedVols: ReadonlySet<string>;
  onChangeBookTitle: (value: string) => void;
  onChangeAuthor: (value: string) => void;
  onChangeFormat: (format: BookExportFormat) => void;
  onChangeTitleMode: (mode: BookExportTitleMode) => void;
  onChangeExportWholeBook: (whole: boolean) => void;
  onToggleVolume: (name: string) => void;
}

export function ExportFormatOptions({
  bookTitle,
  author,
  format,
  titleMode,
  exportWholeBook,
  loadingVols,
  volumes,
  selectedVols,
  onChangeBookTitle,
  onChangeAuthor,
  onChangeFormat,
  onChangeTitleMode,
  onChangeExportWholeBook,
  onToggleVolume
}: ExportFormatOptionsProps) {
  return (
    <>
      <div className="ns-export-row">
        <label className="ns-export-field">
          <span>书名</span>
          <input
            type="text"
            className="ns-input"
            value={bookTitle}
            onChange={(e) => onChangeBookTitle(e.target.value)}
            placeholder="作品名称"
          />
        </label>
        <label className="ns-export-field">
          <span>作者名（可选）</span>
          <input
            type="text"
            className="ns-input"
            value={author}
            onChange={(e) => onChangeAuthor(e.target.value)}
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
              onClick={() => onChangeFormat(opt.id)}
            >
              <div className="ns-export-format-title">{opt.label}</div>
              <div className="ns-export-format-desc">{opt.desc}</div>
            </button>
          ))}
        </div>
      </div>

      <div className="ns-export-block">
        <div className="ns-export-field">
          <span>章节标题处理</span>
          <FlatSelect
            ariaLabel="章节标题处理"
            value={titleMode}
            options={TITLE_MODE_OPTIONS.map((opt) => ({ value: opt.id, label: opt.label }))}
            onChange={(val) => onChangeTitleMode(val as BookExportTitleMode)}
          />
        </div>
      </div>

      <div className="ns-export-block">
        <div className="ns-export-label-row">
          <span>导出范围</span>
          <MinimalCheck
            checked={exportWholeBook}
            onChange={onChangeExportWholeBook}
            label="整书导出（全部正文章节）"
          />
        </div>

        {!exportWholeBook && (
          <div className="ns-export-volumes">
            {loadingVols ? (
              <span className="ns-muted-text">读取分卷列表中…</span>
            ) : volumes.length === 0 ? (
              <span className="ns-muted-text">暂未发现可勾选分卷</span>
            ) : (
              volumes.map((v) => (
                <div key={v.relPath} className="ns-export-vol-item">
                  <MinimalCheck
                    checked={selectedVols.has(v.name)}
                    onChange={() => onToggleVolume(v.name)}
                    label={v.name}
                  />
                  <span className="ns-badge">{v.chapterCount} 章</span>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </>
  );
}

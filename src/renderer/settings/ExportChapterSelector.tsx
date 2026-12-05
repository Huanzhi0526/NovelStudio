import { ArrowsDownUp, CheckCircle, FloppyDisk, Warning } from "@phosphor-icons/react";
import type {
  BookContextInfo,
  BookExportPreviewResult,
  BookExportResult,
  WorkspaceSnapshot
} from "../../shared/types";
import { toWorkspaceRelPath } from "../stores/board-store";

export interface UnsavedExportChapterItem {
  wsRelPath: string;
  title: string;
  inPopoutOnly?: boolean;
}

export interface ExportChapterSelectorProps {
  activeBook: BookContextInfo;
  snapshot: WorkspaceSnapshot | null;
  preview: BookExportPreviewResult | null;
  loadingPreview: boolean;
  previewError: string | null;
  dirtyMainSet: ReadonlySet<string>;
  dirtyPopoutSet: ReadonlySet<string>;
  unsavedConfirmChapters: readonly UnsavedExportChapterItem[] | null;
  exporting: boolean;
  errorMsg: string | null;
  result: BookExportResult | null;
  onJumpToReorder: () => void;
  onSaveAllAndExport: () => void;
  onExecuteExport: () => void;
  onDismissUnsavedConfirm: () => void;
}

export function ExportChapterSelector({
  activeBook,
  snapshot,
  preview,
  loadingPreview,
  previewError,
  dirtyMainSet,
  dirtyPopoutSet,
  unsavedConfirmChapters,
  exporting,
  errorMsg,
  result,
  onJumpToReorder,
  onSaveAllAndExport,
  onExecuteExport,
  onDismissUnsavedConfirm
}: ExportChapterSelectorProps) {
  return (
    <>
      <div className="ns-export-block">
        <div className="ns-export-label-row">
          <span>
            即将导出的章节顺序预览（共 {preview?.chapterCount ?? 0} 章 /{" "}
            {(preview?.wordCount ?? 0).toLocaleString("zh-CN")} 字）
          </span>
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            onClick={onJumpToReorder}
            title="关闭弹窗并前往左侧目录树拖拽排序"
          >
            <ArrowsDownUp size={12} />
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
              const wsRelPath = snapshot
                ? toWorkspaceRelPath(activeBook, snapshot.mode, chap.bookRelPath)
                : chap.relPath;
              const isDirty = dirtyMainSet.has(wsRelPath) || dirtyPopoutSet.has(wsRelPath);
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
            <Warning size={14} style={{ color: "var(--color-warning)", flexShrink: 0 }} />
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
              onClick={onSaveAllAndExport}
            >
              <FloppyDisk size={12} />
              <span>保存全部并导出</span>
            </button>
            <button
              type="button"
              className="ns-btn ns-btn-compact"
              disabled={exporting}
              onClick={onExecuteExport}
            >
              <span>仅导出已保存版本</span>
            </button>
            <button
              type="button"
              className="ns-btn ns-btn-compact"
              disabled={exporting}
              onClick={onDismissUnsavedConfirm}
            >
              <span>取消</span>
            </button>
          </div>
        </div>
      )}

      {errorMsg && <div className="ns-ref-banner is-error">{errorMsg}</div>}

      {result && (
        <div className="ns-ref-banner is-success">
          <CheckCircle size={14} />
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
  );
}

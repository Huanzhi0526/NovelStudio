import { useEffect, useState, type FormEvent } from "react";
import { ArrowCounterClockwise, Trash } from "@phosphor-icons/react";
import type { BookshelfBookEntry, DeleteBookshelfBookResult } from "../../shared/types";
import { PathToken } from "../components/ui";
import { ModalShell } from "../layout/ModalShell";
import { useWorkspaceStore } from "../stores/workspace-store";
import "../styles/bookshelf-kb-v07.css";

export interface DeleteBookConfirmModalProps {
  open: boolean;
  entry: BookshelfBookEntry | null;
  onClose: () => void;
  onDeleted: (result: DeleteBookshelfBookResult) => void;
}

export function DeleteBookConfirmModal({
  open,
  entry,
  onClose,
  onDeleted
}: DeleteBookConfirmModalProps) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setSubmitting(false);
    setError(null);
  }, [open, entry?.bookRoot]);

  if (!entry) return null;

  const canConfirm = !submitting;

  const handleConfirmDelete = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!canConfirm) return;
    const api = window.novelApi;
    if (!api?.bookshelf) return;

    setSubmitting(true);
    setError(null);
    const res = await api.bookshelf.deleteBook({
      bookRoot: entry.bookRoot
    });
    setSubmitting(false);

    if (!res.ok) {
      setError(res.error);
      return;
    }

    await useWorkspaceStore.getState().closeBookTab(entry.bookRoot, { confirmUnsaved: false });
    onDeleted(res.data);
    onClose();
  };

  return (
    <ModalShell
      open={open}
      onClose={() => {
        if (!submitting) onClose();
      }}
      title="确认删除作品"
      subtitle={`将《${entry.title}》整书文件夹移入操作系统回收站 / 废纸篓`}
      icon={<Trash size={17} weight="duotone" style={{ color: "var(--color-danger)" }} />}
      size="sm"
      footer={
        <div className="ns-home-modal-footer">
          <button
            type="button"
            data-autofocus="true"
            autoFocus
            className="ns-btn ns-btn-compact"
            onClick={onClose}
            disabled={submitting}
          >
            取消
          </button>
          <button
            type="submit"
            form="ns-delete-book-form"
            className="ns-btn ns-btn-compact ns-btn-danger"
            disabled={!canConfirm}
          >
            <Trash size={13} />
            <span>{submitting ? "正在移入回收站…" : "移入回收站"}</span>
          </button>
        </div>
      }
    >
      <form
        id="ns-delete-book-form"
        className="ns-delete-book-body"
        onSubmit={(e) => void handleConfirmDelete(e)}
      >
        <div className="ns-delete-book-summary">
          <div className="ns-delete-book-title-row">
            <span className="ns-delete-book-name" title={entry.title}>
              《{entry.title}》
            </span>
            <span className="ns-delete-book-stats">
              <span className="ns-badge">{entry.wordCount.toLocaleString("zh-CN")} 字</span>
              <span className="ns-badge">{entry.chapterCount} 章</span>
            </span>
          </div>
          <PathToken mono title={entry.bookRoot}>
            {entry.bookRoot}
          </PathToken>
        </div>

        <div className="ns-delete-book-trash-note">
          <ArrowCounterClockwise size={15} />
          <span>
            文件将移入操作系统回收站 / 废纸篓，不会直接永久抹除，误删可从系统回收站找回。
          </span>
        </div>

        {entry.source === "standalone" && (
          <p className="ns-delete-book-hint">
            提示：若仅想从书架列表隐藏而保留磁盘文件夹，请使用菜单中的「从书架移除（不删文件）」。
          </p>
        )}

        {error && (
          <div className="ns-home-form-error" role="alert">
            {error}
          </div>
        )}
      </form>
    </ModalShell>
  );
}

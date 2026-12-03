import { useEffect, useState, type FormEvent } from "react";
import { ArrowCounterClockwise, Trash, Warning } from "@phosphor-icons/react";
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
  const [confirmTitle, setConfirmTitle] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setConfirmTitle("");
    setSubmitting(false);
    setError(null);
  }, [open, entry?.bookRoot]);

  if (!entry) return null;

  const requiresTitleMatch = entry.wordCount > 0;
  const titleMatched = confirmTitle.trim() === entry.title;
  const canConfirm = !submitting && (!requiresTitleMatch || titleMatched);

  const handleConfirmDelete = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!canConfirm) return;
    const api = window.novelApi;
    if (!api?.bookshelf) return;

    setSubmitting(true);
    setError(null);
    const res = await api.bookshelf.deleteBook({
      bookRoot: entry.bookRoot,
      expectedTitle: requiresTitleMatch ? confirmTitle.trim() : entry.title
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
      title={requiresTitleMatch ? "确认删除作品" : "移入系统回收站"}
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

        {requiresTitleMatch ? (
          <div className="ns-delete-book-guard-box">
            <div className="ns-delete-book-guard-warn">
              <Warning size={16} weight="fill" />
              <span>
                该作品已包含 {entry.wordCount.toLocaleString("zh-CN")} 字正文（共{" "}
                {entry.chapterCount} 章）。为防止误删原稿，请输入完整书名以确认移入回收站。
              </span>
            </div>
            <label className="ns-home-form-field">
              <span className="ns-field-label">请输入书名「{entry.title}」确认</span>
              <input
                type="text"
                className="ns-input"
                placeholder={entry.title}
                value={confirmTitle}
                onChange={(e) => {
                  setConfirmTitle(e.target.value);
                  if (error) setError(null);
                }}
                disabled={submitting}
              />
            </label>
          </div>
        ) : (
          <p className="ns-delete-book-hint">
            当前作品正文净字数为 0（空稿或新建测试作品），确认后将整书目录安全移入系统回收站。
          </p>
        )}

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

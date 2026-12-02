import { useEffect, useState, type FormEvent } from "react";
import { BookBookmark, FolderOpen, Image, X } from "@phosphor-icons/react";
import type { BookshelfCatalogState } from "../../shared/types";
import { PathToken } from "../components/ui";
import { ModalShell } from "../layout/ModalShell";

export interface CreateBookModalProps {
  open: boolean;
  primaryVaultPath: string | null;
  primaryVaultName: string | null;
  onClose: () => void;
  onCreated: (result: {
    bookRoot: string;
    workspaceRoot: string;
    bookId: string;
    catalog: BookshelfCatalogState;
  }) => void;
}

function getPathBaseName(targetPath: string): string {
  const clean = targetPath.replace(/\\/g, "/").replace(/\/+$/, "");
  const parts = clean.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? targetPath;
}

export function CreateBookModal({
  open,
  primaryVaultPath,
  primaryVaultName,
  onClose,
  onCreated
}: CreateBookModalProps) {
  const [title, setTitle] = useState("");
  const [customParentDir, setCustomParentDir] = useState<string | null>(null);
  const [coverImagePath, setCoverImagePath] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setTitle("");
    setCustomParentDir(null);
    setCoverImagePath(null);
    setSubmitting(false);
    setError(null);
  }, [open]);

  const effectiveParentDir = customParentDir ?? primaryVaultPath;
  const effectiveParentLabel = customParentDir
    ? getPathBaseName(customParentDir)
    : primaryVaultName ?? (primaryVaultPath ? getPathBaseName(primaryVaultPath) : null);

  const handlePickParent = async () => {
    const api = window.novelApi;
    if (!api) return;
    const res = await api.workspace.pickFolder();
    if (!res.ok) {
      setError(res.error);
      return;
    }
    if (!res.data.canceled && res.data.path) {
      setCustomParentDir(res.data.path);
      setError(null);
    }
  };

  const handlePickCover = async () => {
    const api = window.novelApi;
    if (!api?.bookshelf) return;
    const res = await api.bookshelf.pickCoverImage();
    if (!res.ok) {
      setError(res.error);
      return;
    }
    if (!res.data.canceled && res.data.path) {
      setCoverImagePath(res.data.path);
      setError(null);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) {
      setError("请输入作品名称");
      return;
    }
    if (!effectiveParentDir) {
      setError("尚未设置主书库目录，请先选择作品存放目录");
      return;
    }
    const api = window.novelApi;
    if (!api?.bookshelf) return;

    setSubmitting(true);
    setError(null);
    const res = await api.bookshelf.createBook({
      title: trimmed,
      parentDir: customParentDir ?? undefined,
      coverImagePath: coverImagePath ?? undefined
    });
    setSubmitting(false);

    if (!res.ok) {
      setError(res.error);
      return;
    }

    onCreated(res.data);
    onClose();
  };

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      title="新建作品"
      subtitle="创建标准小说目录与第一章文档，创建后立即进入写作台"
      icon={<BookBookmark size={17} weight="duotone" style={{ color: "var(--accent-primary)" }} />}
      size="sm"
      footer={
        <div className="ns-home-modal-footer">
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            onClick={onClose}
            disabled={submitting}
          >
            取消
          </button>
          <button
            type="submit"
            form="ns-create-book-form"
            className="ns-btn ns-btn-compact ns-btn-primary"
            disabled={submitting || !title.trim() || !effectiveParentDir}
          >
            {submitting ? "正在创建…" : "创建并开始写作"}
          </button>
        </div>
      }
    >
      <form id="ns-create-book-form" className="ns-home-create-form" onSubmit={(e) => void handleSubmit(e)}>
        <label className="ns-home-form-field">
          <span className="ns-field-label">作品名称</span>
          <input
            type="text"
            data-autofocus="true"
            className="ns-input"
            placeholder="例如：星海微尘"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              if (error) setError(null);
            }}
            disabled={submitting}
          />
        </label>

        <div className="ns-home-form-field">
          <span className="ns-field-label">存放位置</span>
          <div className="ns-home-picker-row">
            <div className="ns-home-picker-value">
              {effectiveParentLabel ? (
                <>
                  <span className="ns-home-picker-tag">
                    {customParentDir ? "指定目录" : "主书库"}
                  </span>
                  <PathToken title={effectiveParentDir ?? undefined}>
                    {effectiveParentLabel}
                  </PathToken>
                </>
              ) : (
                <span className="ns-home-picker-empty">尚未绑定主书库，请选择目录</span>
              )}
            </div>
            <div className="ns-home-picker-actions">
              {customParentDir && primaryVaultPath && (
                <button
                  type="button"
                  className="ns-btn ns-btn-compact ns-btn-ghost"
                  onClick={() => setCustomParentDir(null)}
                  disabled={submitting}
                >
                  用主书库
                </button>
              )}
              <button
                type="button"
                className="ns-btn ns-btn-compact"
                onClick={() => void handlePickParent()}
                disabled={submitting}
              >
                <FolderOpen size={13} />
                <span>选择目录…</span>
              </button>
            </div>
          </div>
        </div>

        <div className="ns-home-form-field">
          <span className="ns-field-label">作品封面（可选）</span>
          <div className="ns-home-picker-row">
            <div className="ns-home-picker-value">
              {coverImagePath ? (
                <PathToken title={coverImagePath}>{getPathBaseName(coverImagePath)}</PathToken>
              ) : (
                <span className="ns-home-picker-empty">未选择时将生成素雅默认封面</span>
              )}
            </div>
            <div className="ns-home-picker-actions">
              {coverImagePath && (
                <button
                  type="button"
                  className="ns-icon-btn"
                  aria-label="清除所选封面"
                  title="清除所选封面"
                  onClick={() => setCoverImagePath(null)}
                  disabled={submitting}
                >
                  <X size={13} />
                </button>
              )}
              <button
                type="button"
                className="ns-btn ns-btn-compact"
                onClick={() => void handlePickCover()}
                disabled={submitting}
              >
                <Image size={13} />
                <span>选择图片…</span>
              </button>
            </div>
          </div>
        </div>

        {error && (
          <div className="ns-home-form-error" role="alert">
            {error}
          </div>
        )}
      </form>
    </ModalShell>
  );
}

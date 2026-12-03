import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { FilePlus, FolderOpen, WarningCircle } from "@phosphor-icons/react";
import {
  DOC_CREATE_CATEGORIES,
  getDefaultDocContent,
  getDocCategorySpec,
  suggestNextDocStem,
  validateDocFilename,
  type DocCreateCategory
} from "../../shared/doc-templates";
import type { FileTreeNode } from "../../shared/types";
import { useWorkspaceStore } from "../stores/workspace-store";
import { openWorkspaceTab } from "./dockview-bridge";
import { ModalShell } from "./ModalShell";

function findExistingNamesInDir(
  tree: readonly FileTreeNode[],
  dirRelPath: string
): string[] {
  if (!dirRelPath) {
    return tree.map((n) => n.name);
  }
  const walk = (nodes: readonly FileTreeNode[]): FileTreeNode[] | null => {
    for (const node of nodes) {
      if (node.kind === "folder") {
        if (node.relPath === dirRelPath) {
          return node.children ?? [];
        }
        if (node.children) {
          const found = walk(node.children);
          if (found) return found;
        }
      }
    }
    return null;
  };
  const children = walk(tree);
  return children ? children.map((c) => c.name) : [];
}

export function CreateDocumentModal() {
  const createDocModal = useWorkspaceStore((s) => s.createDocModal);
  const closeCreateDocModal = useWorkspaceStore((s) => s.closeCreateDocModal);
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const createFile = useWorkspaceStore((s) => s.createFile);

  const activeBook = useMemo(() => {
    if (!snapshot || snapshot.books.length === 0) return null;
    if (createDocModal?.targetBookId) {
      const explicit = snapshot.books.find((b) => b.id === createDocModal.targetBookId);
      if (explicit) return explicit;
    }
    return snapshot.books.find((b) => b.id === activeBookId) ?? snapshot.books[0];
  }, [snapshot, activeBookId, createDocModal?.targetBookId]);

  const [category, setCategory] = useState<DocCreateCategory>("chapter");
  const [filename, setFilename] = useState("");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const initialCategoryRef = useRef<DocCreateCategory>("chapter");

  const open = Boolean(createDocModal?.open);

  useEffect(() => {
    if (!open || !createDocModal) return;
    const normalizedCat: DocCreateCategory =
      createDocModal.category === "canvas" ? "chapter" : createDocModal.category;
    initialCategoryRef.current = normalizedCat;
    setCategory(normalizedCat);
    setSubmitError(null);
    setSubmitting(false);
  }, [open, createDocModal]);

  const spec = getDocCategorySpec(category);

  const targetDirRelPath = useMemo(() => {
    if (
      createDocModal?.targetDirRelPath &&
      category === initialCategoryRef.current
    ) {
      return createDocModal.targetDirRelPath;
    }
    if (!snapshot) return spec.folderName;
    if (snapshot.mode === "single-book" || !activeBook || activeBook.id === ".") {
      return spec.folderName;
    }
    return `${activeBook.id}/${spec.folderName}`;
  }, [createDocModal?.targetDirRelPath, category, snapshot, activeBook, spec.folderName]);

  const existingNames = useMemo(
    () => (snapshot ? findExistingNamesInDir(snapshot.tree, targetDirRelPath) : []),
    [snapshot, targetDirRelPath]
  );

  useEffect(() => {
    if (!open) return;
    const suggested = suggestNextDocStem(category, existingNames);
    setFilename(suggested);
    setSubmitError(null);

    const rafId = requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      el.select();
    });
    return () => cancelAnimationFrame(rafId);
    // Intentionally re-run when opening or switching category
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, category]);

  if (!open) return null;

  const validation = validateDocFilename(filename, spec.extension, existingNames);
  const inlineError = submitError || (!validation.valid && filename.trim() ? validation.error : null);
  const suggestedPlaceholder = suggestNextDocStem(category, existingNames);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (snapshot?.mode === "vault" && !activeBook) {
      setSubmitError("当前书库尚未创建作品，请先点击「新建作品」");
      return;
    }
    if (!validation.valid) {
      setSubmitError(validation.error ?? "请输入有效名称");
      inputRef.current?.focus();
      return;
    }

    const relPath = targetDirRelPath
      ? `${targetDirRelPath}/${validation.finalName}`
      : validation.finalName;

    setSubmitting(true);
    setSubmitError(null);
    const ok = await createFile(relPath, getDefaultDocContent(category));
    setSubmitting(false);

    if (!ok) {
      const storeErr = useWorkspaceStore.getState().errorMessage;
      setSubmitError(storeErr || "创建文件失败，请检查名称或目录权限");
      useWorkspaceStore.getState().clearError();
      inputRef.current?.focus();
      return;
    }

    closeCreateDocModal();
    await openWorkspaceTab(relPath);
  };

  const displayFolder =
    snapshot?.mode === "vault" && activeBook
      ? `《${activeBook.title}》 / ${targetDirRelPath.replace(`${activeBook.id}/`, "")}/`
      : `${targetDirRelPath}/`;

  return (
    <ModalShell
      open={open}
      onClose={closeCreateDocModal}
      title="新建文档"
      icon={<FilePlus size={16} style={{ color: "var(--accent-primary)" }} />}
      size="md"
      footer={
        <>
          <button type="button" className="ns-btn" onClick={closeCreateDocModal}>
            取消
          </button>
          <button
            type="submit"
            form="ns-create-doc-form"
            className="ns-btn ns-btn-primary"
            disabled={submitting || !validation.valid}
          >
            {submitting ? "创建中…" : `创建${spec.label}`}
          </button>
        </>
      }
    >
      <form id="ns-create-doc-form" className="ns-create-doc-form" onSubmit={(e) => void handleSubmit(e)}>
        <div className="ns-create-cat-grid" role="tablist" aria-label="文档分类">
          {DOC_CREATE_CATEGORIES.filter((cat) => cat.id !== "canvas").map((cat) => (
            <button
              key={cat.id}
              type="button"
              role="tab"
              aria-selected={category === cat.id}
              className={`ns-chip-btn ${category === cat.id ? "is-active" : ""}`}
              onClick={() => setCategory(cat.id)}
            >
              {cat.label}
            </button>
          ))}
        </div>

        <div className="ns-create-dest-bar">
          <FolderOpen size={13} style={{ color: "var(--accent-primary)", flexShrink: 0 }} />
          <span className="ns-create-dest-path">归属目录：{displayFolder}</span>
          <span className="ns-muted-text" style={{ fontSize: 11 }}>{spec.description}</span>
        </div>

        <label className="ns-field">
          <span className="ns-field-label">名称</span>
          <input
            ref={inputRef}
            data-autofocus="true"
            type="text"
            className={`ns-input ${inlineError ? "is-invalid" : ""}`}
            value={filename}
            placeholder={`例如：${suggestedPlaceholder}`}
            onChange={(e) => {
              setFilename(e.target.value);
              setSubmitError(null);
            }}
          />
          {inlineError && (
            <div className="ns-inline-field-error" role="alert">
              <WarningCircle size={12} style={{ flexShrink: 0 }} />
              <span>{inlineError}</span>
            </div>
          )}
        </label>
      </form>
    </ModalShell>
  );
}

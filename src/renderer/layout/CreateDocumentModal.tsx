import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { AlertCircle, FilePlus2, FolderOpen } from "lucide-react";
import {
  DOC_CREATE_CATEGORIES,
  getDocCategorySpec,
  getTemplatesForCategory,
  suggestNextDocName,
  validateDocFilename,
  type DocCreateCategory
} from "../../shared/doc-templates";
import type { FileTreeNode, WorkspaceTemplateItem } from "../../shared/types";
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
  const [templateId, setTemplateId] = useState("");
  const [customTemplates, setCustomTemplates] = useState<WorkspaceTemplateItem[]>([]);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const initialCategoryRef = useRef<DocCreateCategory>("chapter");
  const tplReqIdRef = useRef(0);

  const open = Boolean(createDocModal?.open);

  useEffect(() => {
    if (!open || !createDocModal) return;
    initialCategoryRef.current = createDocModal.category;
    setCategory(createDocModal.category);
    setSubmitError(null);
    setSubmitting(false);
    setCustomTemplates([]);

    const api = window.novelApi;
    if (api?.workspace?.listTemplates) {
      const reqId = ++tplReqIdRef.current;
      void api.workspace
        .listTemplates({
          bookRoot: createDocModal.targetBookRoot ?? activeBook?.bookRoot,
          bookId: createDocModal.targetBookId ?? activeBook?.id
        })
        .then((res) => {
          if (reqId !== tplReqIdRef.current) return;
          if (res.ok) setCustomTemplates(res.data);
        });
    }
  }, [open, createDocModal, activeBook?.bookRoot, activeBook?.id]);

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

  const templates = useMemo(
    () => getTemplatesForCategory(category, customTemplates),
    [category, customTemplates]
  );

  useEffect(() => {
    if (!open) return;
    const suggested = suggestNextDocName(category, existingNames);
    setFilename(suggested);
    setSubmitError(null);
    const available = getTemplatesForCategory(category, customTemplates);
    setTemplateId(available[0]?.id ?? "");

    const rafId = requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      const dotIdx = suggested.lastIndexOf(".");
      if (dotIdx > 0) {
        el.setSelectionRange(0, dotIdx);
      } else {
        el.select();
      }
    });
    return () => cancelAnimationFrame(rafId);
    // Intentionally re-run when opening or switching category
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, category]);

  useEffect(() => {
    if (!templates.some((t) => t.id === templateId)) {
      setTemplateId(templates[0]?.id ?? "");
    }
  }, [templates, templateId]);

  if (!open) return null;

  const validation = validateDocFilename(filename, spec.extension, existingNames);
  const inlineError = submitError || (!validation.valid && filename.trim() ? validation.error : null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (snapshot?.mode === "vault" && !activeBook) {
      setSubmitError("当前书库尚未创建作品，请先点击「新建作品」");
      return;
    }
    if (!validation.valid) {
      setSubmitError(validation.error ?? "请输入有效文件名");
      inputRef.current?.focus();
      return;
    }

    const relPath = targetDirRelPath
      ? `${targetDirRelPath}/${validation.finalName}`
      : validation.finalName;
    const chosenTpl = templates.find((t) => t.id === templateId);
    const tplContent = chosenTpl?.content ?? "";

    setSubmitting(true);
    setSubmitError(null);
    const ok = await createFile(relPath, tplContent);
    setSubmitting(false);

    if (!ok) {
      const storeErr = useWorkspaceStore.getState().errorMessage;
      setSubmitError(storeErr || "创建文件失败，请检查文件名或目录权限");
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
      title="分类新建文档"
      subtitle="按作品结构归档并可选内置或自定义骨架模板"
      icon={<FilePlus2 size={16} style={{ color: "var(--accent-primary)" }} />}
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
          {DOC_CREATE_CATEGORIES.map((cat) => (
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
          <span className="ns-field-label">文件名称（自动补全 {spec.extension}）</span>
          <input
            ref={inputRef}
            data-autofocus="true"
            type="text"
            className={`ns-input ${inlineError ? "is-invalid" : ""}`}
            value={filename}
            placeholder={`例如：${suggestNextDocName(category, existingNames)}`}
            onChange={(e) => {
              setFilename(e.target.value);
              setSubmitError(null);
            }}
          />
          {inlineError && (
            <div className="ns-inline-field-error" role="alert">
              <AlertCircle size={12} style={{ flexShrink: 0 }} />
              <span>{inlineError}</span>
            </div>
          )}
        </label>

        <label className="ns-field">
          <span className="ns-field-label">初始模板（支持读取 模板/ 目录自定义 .md）</span>
          <select
            className="ns-input"
            value={templateId}
            onChange={(e) => setTemplateId(e.target.value)}
          >
            {templates.map((tpl) => (
              <option key={tpl.id} value={tpl.id}>
                {tpl.name}
              </option>
            ))}
          </select>
        </label>
      </form>
    </ModalShell>
  );
}

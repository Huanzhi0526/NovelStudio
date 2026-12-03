import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { FileText, FolderOpen, LinkSimple, WarningCircle } from "@phosphor-icons/react";
import type {
  BookContextInfo,
  ExportCardToMdResult,
  WorkspaceSnapshot
} from "../../shared/types";
import { openBoardLinkedFile } from "../board/board-utils";
import {
  collectExportableBookDirectories,
  pickDefaultExportDirectory
} from "../board/storyline-card-exporter";
import { FlatSelect, MinimalCheck, PathToken, type FlatSelectOption } from "../components/ui";
import { ModalShell } from "../layout/ModalShell";
import { useCardStore } from "../stores/card-store";
import { useWorkspaceStore } from "../stores/workspace-store";

export interface ExportCardToDocTarget {
  cardId?: string;
  title: string;
  content: string;
}

export interface ExportCardToDocModalProps {
  open: boolean;
  target: ExportCardToDocTarget | null;
  activeBook: BookContextInfo | null;
  snapshot: WorkspaceSnapshot | null;
  isPopout?: boolean;
  onClose: () => void;
  onExported?: (result: ExportCardToMdResult) => void;
}

const INVALID_FILENAME_CHARS_RE = /[<>:"/\\|?*\x00-\x1f]/g;

function sanitizePreviewFilename(rawTitle: string): string {
  const cleaned = rawTitle
    .replace(INVALID_FILENAME_CHARS_RE, "-")
    .replace(/\s+/g, " ")
    .replace(/^\.+/, "")
    .replace(/[. ]+$/, "")
    .trim()
    .slice(0, 80);
  return cleaned || "未命名卡片";
}

export function ExportCardToDocModal({
  open,
  target,
  activeBook,
  snapshot,
  isPopout = false,
  onClose,
  onExported
}: ExportCardToDocModalProps) {
  const [title, setTitle] = useState("");
  const [targetDir, setTargetDir] = useState("大纲");
  const [openAfterExport, setOpenAfterExport] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);

  const exportableDirs = useMemo(
    () => collectExportableBookDirectories(snapshot, activeBook),
    [snapshot, activeBook]
  );

  const dirOptions: FlatSelectOption[] = useMemo(
    () =>
      exportableDirs.map((dir) => ({
        value: dir,
        label: `${dir}/`,
        description: dir.startsWith("大纲")
          ? "卷纲与剧情大纲目录"
          : dir.startsWith("人物") || dir.startsWith("角色")
            ? "人物档案目录"
            : "世界观与设定资料目录"
      })),
    [exportableDirs]
  );

  useEffect(() => {
    if (!open || !target) return;
    setTitle(target.title || "未命名卡片");
    setTargetDir(pickDefaultExportDirectory(exportableDirs));
    setOpenAfterExport(true);
    setSubmitting(false);
    setErrorMsg(null);
    const rafId = requestAnimationFrame(() => {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    });
    return () => cancelAnimationFrame(rafId);
  }, [open, target, exportableDirs]);

  if (!open || !target) return null;

  const trimmedTitle = title.trim();
  const previewRelPath = `${targetDir}/${sanitizePreviewFilename(trimmedTitle || target.title)}.md`;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (!trimmedTitle) {
      setErrorMsg("请输入导出文档标题");
      titleInputRef.current?.focus();
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    const res = await useCardStore.getState().exportCardToMd({
      ...(target.cardId ? { cardId: target.cardId } : {}),
      title: trimmedTitle,
      content: target.content,
      targetDir,
      bindOrigin: true
    });
    setSubmitting(false);

    if (!res) {
      setErrorMsg(useCardStore.getState().error || "导出为独立文档失败");
      return;
    }

    await useWorkspaceStore.getState().refreshWorkspace();
    useWorkspaceStore.getState().flashStatus(`已导出为独立文档：${res.relPath}`);
    onExported?.(res);
    onClose();

    if (openAfterExport && activeBook && snapshot) {
      await openBoardLinkedFile(activeBook, snapshot.mode, res.relPath, isPopout);
    }
  };

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      title="导出为独立文档 (.md)"
      subtitle={
        target.cardId
          ? "将当前卡片导出为作品资料文档，并自动关联该文档路径"
          : "将所选卡片段落按序导出为独立 Markdown 文档"
      }
      icon={<FileText size={16} style={{ color: "var(--accent-primary)" }} />}
      size="md"
      footer={
        <>
          <button type="button" className="ns-btn" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button
            type="submit"
            form="ns-export-card-doc-form"
            className="ns-btn ns-btn-primary"
            disabled={submitting || !trimmedTitle}
          >
            {submitting ? "导出中…" : "确认导出"}
          </button>
        </>
      }
    >
      <form
        id="ns-export-card-doc-form"
        className="ns-card-export-form"
        onSubmit={(e) => void handleSubmit(e)}
      >
        <label className="ns-field">
          <span className="ns-field-label">文档标题</span>
          <input
            ref={titleInputRef}
            data-autofocus="true"
            type="text"
            className={`ns-input ${errorMsg && !trimmedTitle ? "is-invalid" : ""}`}
            value={title}
            placeholder="输入导出后的文档标题…"
            onChange={(e) => {
              setTitle(e.target.value);
              setErrorMsg(null);
            }}
            disabled={submitting}
          />
        </label>

        <div className="ns-field">
          <span className="ns-field-label">目标目录（自动排除正文目录）</span>
          <FlatSelect
            value={targetDir}
            options={dirOptions}
            onChange={setTargetDir}
            ariaLabel="选择导出目标目录"
            disabled={submitting}
          />
        </div>

        <div className="ns-create-dest-bar">
          <FolderOpen size={13} style={{ color: "var(--accent-primary)", flexShrink: 0 }} />
          <span className="ns-create-dest-path">生成路径：</span>
          <PathToken>{previewRelPath}</PathToken>
        </div>

        {target.cardId && (
          <div className="ns-card-export-bind-hint">
            <LinkSimple size={13} />
            <span>导出完成后，原卡片将自动关联到此文档，支持一键双击或点击跳转编辑。</span>
          </div>
        )}

        <MinimalCheck
          checked={openAfterExport}
          onChange={setOpenAfterExport}
          label="导出后立即在编辑器打开"
          disabled={submitting}
        />

        {errorMsg && (
          <div className="ns-inline-field-error" role="alert">
            <WarningCircle size={13} style={{ flexShrink: 0 }} />
            <span>{errorMsg}</span>
          </div>
        )}
      </form>
    </ModalShell>
  );
}

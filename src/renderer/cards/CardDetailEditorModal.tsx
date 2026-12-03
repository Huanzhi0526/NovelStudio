import { useEffect, useRef, useState } from "react";
import {
  ArrowSquareOut,
  FileText,
  GitBranch,
  NotePencil,
  PushPin,
  Warning
} from "@phosphor-icons/react";
import type {
  BookCard,
  BookCardColor,
  BookCardUpsertInput,
  BookContextInfo,
  WorkspaceSnapshot
} from "../../shared/types";
import { CARD_PALETTE_OPTIONS } from "../board/board-utils";
import { PathToken } from "../components/ui";
import { ModalShell } from "../layout/ModalShell";

export interface CardDetailEditorModalProps {
  open: boolean;
  card: BookCard | null;
  initialDraft?: { title: string; content: string } | null;
  activeBook: BookContextInfo | null;
  snapshot: WorkspaceSnapshot | null;
  isPopout?: boolean;
  isFloatingPinned?: boolean;
  isBrokenLink?: boolean;
  onClose: () => void;
  onSave: (input: BookCardUpsertInput) => Promise<unknown> | void;
  onTogglePin?: (cardId: string) => void;
  onOpenLinkedFile?: (bookRelPath: string) => void;
  onFocusBoardTarget?: (pageId: string, nodeIds: string[]) => void;
  onRequestExportToMd?: (draft: { cardId: string; title: string; content: string }) => void;
}

function parseTagsInput(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[,，\s]+/)
        .map((t) => t.trim())
        .filter(Boolean)
    )
  ).slice(0, 12);
}

export function CardDetailEditorModal({
  open,
  card,
  initialDraft,
  activeBook,
  isPopout = false,
  isFloatingPinned = false,
  isBrokenLink = false,
  onClose,
  onSave,
  onTogglePin,
  onOpenLinkedFile,
  onFocusBoardTarget,
  onRequestExportToMd
}: CardDetailEditorModalProps) {
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [color, setColor] = useState<BookCardColor>("yellow");
  const [tagsText, setTagsText] = useState("");
  const [saving, setSaving] = useState(false);

  const composingRef = useRef(false);
  const titleInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open || !card) return;
    setTitle(initialDraft?.title ?? card.title);
    setContent(initialDraft?.content ?? card.content);
    setColor(card.color);
    setTagsText(card.tags.join(" "));
    setSaving(false);
  }, [open, card?.id, initialDraft]);

  if (!open || !card) return null;

  const origin = card.origin;
  const docRelPath =
    origin.kind === "doc-excerpt" || origin.kind === "doc-whole" ? origin.relPath : undefined;

  const buildSaveInput = (): BookCardUpsertInput => ({
    id: card.id,
    title: title.trim() || card.title || "未命名卡片",
    content,
    color,
    tags: parseTagsInput(tagsText)
  });

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await onSave(buildSaveInput());
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleExportClick = async () => {
    if (saving) return;
    const input = buildSaveInput();
    const hasEdits =
      input.title !== card.title ||
      (input.content ?? "") !== card.content ||
      input.color !== card.color ||
      JSON.stringify(input.tags ?? []) !== JSON.stringify(card.tags);
    if (hasEdits) {
      setSaving(true);
      try {
        await onSave(input);
      } finally {
        setSaving(false);
      }
    }
    onRequestExportToMd?.({
      cardId: card.id,
      title: input.title,
      content: input.content ?? ""
    });
  };

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      title="卡片详情精修"
      subtitle={activeBook ? `《${activeBook.title}》 · 卡片盒与故事线同步` : undefined}
      icon={<NotePencil size={16} style={{ color: "var(--accent-primary)" }} />}
      size="md"
      bodyClassName="ns-card-modal-body"
      footer={
        <div className="ns-card-modal-footer">
          <div className="ns-card-modal-footer-left">
            {onRequestExportToMd && (
              <button
                type="button"
                className="ns-btn ns-btn-compact"
                onClick={() => void handleExportClick()}
                disabled={saving}
              >
                <FileText size={13} />
                <span>导出为文档 (.md)</span>
              </button>
            )}
            {!isPopout && onTogglePin && (
              <button
                type="button"
                className={`ns-btn ns-btn-compact ${isFloatingPinned ? "is-active" : ""}`}
                onClick={() => onTogglePin(card.id)}
                disabled={saving}
              >
                <PushPin size={13} weight={isFloatingPinned ? "fill" : "regular"} />
                <span>{isFloatingPinned ? "已钉到编辑区" : "钉到编辑区"}</span>
              </button>
            )}
            {docRelPath && !isBrokenLink && onOpenLinkedFile && (
              <button
                type="button"
                className="ns-btn ns-btn-compact"
                onClick={() => {
                  onOpenLinkedFile(docRelPath);
                  onClose();
                }}
                disabled={saving}
              >
                <ArrowSquareOut size={13} />
                <span>打开关联文档</span>
              </button>
            )}
          </div>

          <div className="ns-card-modal-footer-right">
            <button type="button" className="ns-btn" onClick={onClose} disabled={saving}>
              取消
            </button>
            <button
              type="button"
              className="ns-btn ns-btn-primary"
              onClick={() => void handleSave()}
              disabled={saving}
            >
              {saving ? "保存中…" : "保存"}
            </button>
          </div>
        </div>
      }
    >
      <div className={`ns-card-modal-editor is-color-${color}`}>
        <div className="ns-card-modal-head-row">
          <input
            ref={titleInputRef}
            data-autofocus="true"
            type="text"
            className="ns-input ns-card-modal-title-input"
            value={title}
            placeholder="输入卡片标题…"
            aria-label="卡片标题"
            disabled={saving}
            onChange={(e) => setTitle(e.target.value)}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
            onKeyDown={(e) => {
              if (composingRef.current || e.nativeEvent.isComposing) return;
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault();
                void handleSave();
              }
            }}
          />

          <div className="ns-card-color-row" role="radiogroup" aria-label="切换卡片颜色">
            {CARD_PALETTE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={color === opt.id}
                aria-label={opt.name}
                title={opt.name}
                className={`ns-color-dot ${color === opt.id ? "is-selected" : ""}`}
                style={{
                  backgroundColor: opt.bgVar,
                  borderColor: opt.borderVar
                }}
                onClick={() => setColor(opt.id)}
              />
            ))}
          </div>
        </div>

        <textarea
          className="ns-card-modal-textarea"
          value={content}
          placeholder="记录剧情梗概、分场细纲、人物动机或设定摘录…（Ctrl/Cmd + Enter 保存）"
          aria-label="卡片正文"
          disabled={saving}
          onChange={(e) => setContent(e.target.value)}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={() => {
            composingRef.current = false;
          }}
          onKeyDown={(e) => {
            if (composingRef.current || e.nativeEvent.isComposing) return;
            if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
              e.preventDefault();
              void handleSave();
            }
          }}
        />

        <div className="ns-card-modal-meta-row">
          <input
            type="text"
            className="ns-input ns-card-tags-input ns-card-modal-tags"
            value={tagsText}
            onChange={(e) => setTagsText(e.target.value)}
            placeholder="标签（空格或逗号分隔，可选）"
            aria-label="卡片标签"
            disabled={saving}
          />
        </div>

        <div className="ns-card-modal-origin-bar">
          {origin.kind === "storyline-export" && (
            <button
              type="button"
              className="ns-sticky-export-badge"
              title={`跳转到画布「${origin.pageName}」并定位源节点`}
              onClick={() => {
                onFocusBoardTarget?.(origin.pageId, origin.nodeIds);
                onClose();
              }}
            >
              <GitBranch size={12} />
              <span>
                源自 {origin.nodeIds.length} 个节点 · {origin.pageName} ↗
              </span>
            </button>
          )}

          {docRelPath && (
            <div className="ns-card-modal-origin-doc">
              {isBrokenLink ? (
                <Warning size={13} style={{ color: "var(--color-danger)", flexShrink: 0 }} />
              ) : (
                <FileText size={13} style={{ color: "var(--accent-primary)", flexShrink: 0 }} />
              )}
              <span className="ns-card-modal-origin-label">
                {origin.kind === "doc-excerpt" ? "摘录来源：" : "关联文档："}
              </span>
              <PathToken>{docRelPath}</PathToken>
              {isBrokenLink && <span className="ns-badge is-danger">文档已移动或缺失</span>}
              {origin.kind === "doc-excerpt" && origin.createdAtLine && (
                <span className="ns-badge">第 {origin.createdAtLine} 行</span>
              )}
            </div>
          )}

          {origin.kind === "manual" && (
            <span className="ns-card-modal-origin-hint">
              自由便签卡 · 可随时「导出为文档 (.md)」并自动关联到目录树
            </span>
          )}
        </div>
      </div>
    </ModalShell>
  );
}

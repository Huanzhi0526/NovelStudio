import { useState } from "react";
import { WarningCircle, Warning, FileText, FloppyDisk } from "@phosphor-icons/react";
import type { UnsavedChangesFileItem } from "../stores/workspace-state-types";
import { useWorkspaceStore } from "../stores/workspace-store";
import { ModalShell } from "./ModalShell";

export interface UnsavedChangesDialogProps {
  open: boolean;
  title: string;
  message: string;
  saveLabel: string;
  discardLabel: string;
  files: ReadonlyArray<UnsavedChangesFileItem>;
  error?: string | null;
  onSaveAll: () => Promise<void> | void;
  onDiscardAll: () => Promise<void> | void;
  onCancel: () => Promise<void> | void;
}

export function UnsavedChangesDialog({
  open,
  title,
  message,
  saveLabel,
  discardLabel,
  files,
  error,
  onSaveAll,
  onDiscardAll,
  onCancel
}: UnsavedChangesDialogProps) {
  const [busy, setBusy] = useState<"save" | "discard" | null>(null);

  if (!open) return null;

  const handleSave = async () => {
    if (busy) return;
    setBusy("save");
    try {
      await onSaveAll();
    } finally {
      setBusy(null);
    }
  };

  const handleDiscard = async () => {
    if (busy) return;
    setBusy("discard");
    try {
      await onDiscardAll();
    } finally {
      setBusy(null);
    }
  };

  return (
    <ModalShell
      open={open}
      onClose={() => {
        if (!busy) void onCancel();
      }}
      title={title}
      size="sm"
      icon={<Warning size={16} style={{ color: "var(--color-warning)" }} />}
      footer={
        <div className="ns-unsaved-footer">
          <button
            type="button"
            className="ns-btn ns-btn-danger"
            disabled={busy !== null}
            onClick={() => void handleDiscard()}
          >
            <span>{busy === "discard" ? "处理中…" : discardLabel}</span>
          </button>
          <div className="ns-unsaved-footer-right">
            <button
              type="button"
              className="ns-btn"
              disabled={busy !== null}
              onClick={() => void onCancel()}
            >
              <span>取消</span>
            </button>
            <button
              type="button"
              data-autofocus="true"
              className="ns-btn ns-btn-primary"
              disabled={busy !== null}
              onClick={() => void handleSave()}
            >
              <FloppyDisk size={13} />
              <span>{busy === "save" ? "正在保存…" : saveLabel}</span>
            </button>
          </div>
        </div>
      }
    >
      <div className="ns-unsaved-body">
        <p className="ns-modal-message">{message}</p>

        {files.length > 0 && (
          <ul className="ns-unsaved-file-list" aria-label="未保存文档列表">
            {files.map((item) => (
              <li key={item.relPath} className="ns-unsaved-file-item">
                <FileText size={13} style={{ color: "var(--color-warning)", flexShrink: 0 }} />
                <div className="ns-unsaved-file-meta">
                  <span className="ns-unsaved-file-name">{item.name}</span>
                  <span className="ns-unsaved-file-path">{item.relPath}</span>
                </div>
              </li>
            ))}
          </ul>
        )}

        {error && (
          <div className="ns-ref-banner is-error" role="alert">
            <WarningCircle size={14} style={{ flexShrink: 0 }} />
            <span>{error}</span>
          </div>
        )}
      </div>
    </ModalShell>
  );
}

export function UnsavedChangesModal() {
  const unsavedModal = useWorkspaceStore((s) => s.unsavedModal);
  const resolveUnsavedModal = useWorkspaceStore((s) => s.resolveUnsavedModal);

  if (!unsavedModal) return null;

  return (
    <UnsavedChangesDialog
      open={true}
      title={unsavedModal.title}
      message={unsavedModal.message}
      saveLabel={unsavedModal.saveLabel}
      discardLabel={unsavedModal.discardLabel}
      files={unsavedModal.files}
      error={unsavedModal.error}
      onSaveAll={() => resolveUnsavedModal("save")}
      onDiscardAll={() => resolveUnsavedModal("discard")}
      onCancel={() => resolveUnsavedModal("cancel")}
    />
  );
}

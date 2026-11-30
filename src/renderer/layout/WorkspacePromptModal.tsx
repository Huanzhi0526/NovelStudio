import { useEffect, useRef, useState, type FormEvent } from "react";
import { AlertTriangle } from "lucide-react";
import { useWorkspaceStore } from "../stores/workspace-store";
import { ModalShell } from "./ModalShell";

const PROMPT_FORM_ID = "ns-workspace-prompt-form";

export function WorkspacePromptModal() {
  const promptDialog = useWorkspaceStore((s) => s.promptDialog);
  const setPromptDialog = useWorkspaceStore((s) => s.setPromptDialog);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!promptDialog) return;
    setBusy(false);
    if (promptDialog.kind === "input") {
      setValue(promptDialog.defaultValue);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
  }, [promptDialog]);

  if (!promptDialog) return null;

  const handleClose = () => setPromptDialog(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      if (promptDialog.kind === "input") {
        const trimmed = value.trim();
        if (!trimmed) {
          setBusy(false);
          return;
        }
        await promptDialog.onSubmit(trimmed);
      } else {
        await promptDialog.onConfirm();
      }
      setPromptDialog(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell
      open={Boolean(promptDialog)}
      onClose={handleClose}
      title={promptDialog.title}
      size="sm"
      icon={
        promptDialog.kind === "confirm" && promptDialog.danger ? (
          <AlertTriangle size={16} style={{ color: "var(--color-danger)" }} />
        ) : undefined
      }
      footer={
        <>
          <button type="button" className="ns-btn" onClick={handleClose}>
            取消
          </button>
          <button
            type="submit"
            form={PROMPT_FORM_ID}
            data-autofocus={promptDialog.kind === "confirm" ? "true" : undefined}
            className={`ns-btn ${
              promptDialog.kind === "confirm" && promptDialog.danger
                ? "ns-btn-danger"
                : "ns-btn-primary"
            }`}
            disabled={busy || (promptDialog.kind === "input" && !value.trim())}
          >
            {promptDialog.confirmLabel}
          </button>
        </>
      }
    >
      <form id={PROMPT_FORM_ID} onSubmit={(e) => void handleSubmit(e)}>
        {promptDialog.kind === "input" ? (
          <input
            ref={inputRef}
            data-autofocus="true"
            type="text"
            className="ns-input"
            value={value}
            placeholder={promptDialog.placeholder}
            onChange={(e) => setValue(e.target.value)}
          />
        ) : (
          <p className="ns-modal-message">{promptDialog.message}</p>
        )}
      </form>
    </ModalShell>
  );
}

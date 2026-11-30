import { useEffect, useRef, useState, type FormEvent } from "react";
import { AlertTriangle, X } from "lucide-react";
import { useWorkspaceStore } from "../stores/workspace-store";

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
      const timer = setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 20);
      return () => clearTimeout(timer);
    }
  }, [promptDialog]);

  useEffect(() => {
    if (!promptDialog) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setPromptDialog(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [promptDialog, setPromptDialog]);

  if (!promptDialog) return null;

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
    <div
      className="ns-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={promptDialog.title}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setPromptDialog(null);
      }}
    >
      <form className="ns-modal-card" onSubmit={(e) => void handleSubmit(e)}>
        <div className="ns-modal-header">
          <div className="ns-modal-title-row">
            {promptDialog.kind === "confirm" && promptDialog.danger && (
              <AlertTriangle size={16} style={{ color: "var(--color-danger)" }} />
            )}
            <span>{promptDialog.title}</span>
          </div>
          <button
            type="button"
            className="ns-icon-btn"
            aria-label="关闭弹窗"
            onClick={() => setPromptDialog(null)}
          >
            <X size={15} />
          </button>
        </div>

        <div className="ns-modal-body">
          {promptDialog.kind === "input" ? (
            <input
              ref={inputRef}
              type="text"
              className="ns-input"
              value={value}
              placeholder={promptDialog.placeholder}
              onChange={(e) => setValue(e.target.value)}
            />
          ) : (
            <p className="ns-modal-message">{promptDialog.message}</p>
          )}
        </div>

        <div className="ns-modal-footer">
          <button type="button" className="ns-btn" onClick={() => setPromptDialog(null)}>
            取消
          </button>
          <button
            type="submit"
            className={`ns-btn ${
              promptDialog.kind === "confirm" && promptDialog.danger
                ? "ns-btn-danger"
                : "ns-btn-primary"
            }`}
            disabled={busy || (promptDialog.kind === "input" && !value.trim())}
          >
            {promptDialog.confirmLabel}
          </button>
        </div>
      </form>
    </div>
  );
}

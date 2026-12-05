import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "@phosphor-icons/react";

export interface ModalShellProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  headerExtra?: ReactNode;
  footer?: ReactNode;
  size?: "sm" | "md" | "lg";
  className?: string;
  bodyClassName?: string;
  children: ReactNode;
}

export function ModalShell({
  open,
  onClose,
  title,
  subtitle,
  icon,
  headerExtra,
  footer,
  size = "md",
  className = "",
  bodyClassName = "",
  children
}: ModalShellProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const closingProgrammaticallyRef = useRef(false);
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (!dialog) return;

    closingProgrammaticallyRef.current = false;
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    previousFocusRef.current = previouslyFocused;

    if (!dialog.open) {
      dialog.showModal();
    }
    const rafId = requestAnimationFrame(() => {
      const autoTarget =
        dialog.querySelector<HTMLElement>("[data-autofocus]") ??
        dialog.querySelector<HTMLElement>(
          "input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])"
        );
      autoTarget?.focus();
    });

    return () => {
      cancelAnimationFrame(rafId);
      if (dialog.open) {
        closingProgrammaticallyRef.current = true;
        dialog.close();
      }
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected) {
        requestAnimationFrame(() => prev.focus());
      }
    };
  }, [open]);

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      className={`ns-dialog ns-dialog-${size} ${className}`.trim()}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClose={() => {
        if (!closingProgrammaticallyRef.current) {
          onClose();
        }
      }}
      onMouseDown={(e) => {
        if (e.target === dialogRef.current) {
          onClose();
        }
      }}
    >
      <div className="ns-dialog-surface">
        <header className="ns-modal-header">
          <div className="ns-modal-title-block">
            <div className="ns-modal-title-row" id={titleId}>
              {icon}
              <span>{title}</span>
            </div>
            {subtitle && <p className="ns-modal-subtitle">{subtitle}</p>}
          </div>
          <div className="ns-modal-header-right">
            {headerExtra}
            <button
              type="button"
              className="ns-icon-btn"
              onClick={onClose}
              aria-label={`关闭${title}`}
            >
              <X size={15} />
            </button>
          </div>
        </header>

        <div className={`ns-dialog-body ${bodyClassName}`.trim()}>{children}</div>

        {footer && <footer className="ns-dialog-footer">{footer}</footer>}
      </div>
    </dialog>
  );
}

import { useEffect, useRef, useState } from "react";

export interface CommitInputProps {
  value: string;
  onCommit: (nextValue: string) => void;
  required?: boolean;
  placeholder?: string;
  className?: string;
  ariaLabel?: string;
}

/**
 * Inspector text input that keeps local draft state while typing (including
 * Chinese IME composition) and commits cleanly on Enter or blur. Prevents
 * blocking deletion of the last character and avoids per-keystroke disk writes.
 */
export function CommitInput({
  value,
  onCommit,
  required = false,
  placeholder,
  className = "ns-input-compact",
  ariaLabel
}: CommitInputProps) {
  const [draft, setDraft] = useState(value);
  const composingRef = useRef(false);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  const commit = () => {
    const trimmed = draft.trim();
    if (required && !trimmed) {
      setDraft(value);
      return;
    }
    const next = required ? trimmed : draft;
    if (next !== value) {
      onCommit(next);
    }
  };

  return (
    <input
      type="text"
      className={className}
      placeholder={placeholder}
      aria-label={ariaLabel}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onCompositionStart={() => {
        composingRef.current = true;
      }}
      onCompositionEnd={() => {
        composingRef.current = false;
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (composingRef.current) return;
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
          e.currentTarget.blur();
        } else if (e.key === "Escape") {
          e.preventDefault();
          setDraft(value);
          e.currentTarget.blur();
        }
      }}
    />
  );
}

export interface CommitTextareaProps {
  value: string;
  onCommit: (nextValue: string) => void;
  placeholder?: string;
  className?: string;
  ariaLabel?: string;
  rows?: number;
}

/**
 * Multi-line inspector textarea preserving IME composition and committing on blur or Ctrl/Cmd+Enter.
 */
export function CommitTextarea({
  value,
  onCommit,
  placeholder,
  className = "ns-inspector-textarea",
  ariaLabel,
  rows = 2
}: CommitTextareaProps) {
  const [draft, setDraft] = useState(value);
  const composingRef = useRef(false);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  const commit = () => {
    if (draft !== value) {
      onCommit(draft);
    }
  };

  return (
    <textarea
      rows={rows}
      className={className}
      placeholder={placeholder}
      aria-label={ariaLabel}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onCompositionStart={() => {
        composingRef.current = true;
      }}
      onCompositionEnd={() => {
        composingRef.current = false;
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (composingRef.current) return;
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault();
          commit();
          e.currentTarget.blur();
        } else if (e.key === "Escape") {
          e.preventDefault();
          setDraft(value);
          e.currentTarget.blur();
        }
      }}
    />
  );
}

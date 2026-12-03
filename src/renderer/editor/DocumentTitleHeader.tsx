import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { AGENTS_FILENAME, CREATION_LOG_FILENAME } from "../../shared/brand";
import { stripDocExtension, validateDocFilename } from "../../shared/doc-templates";

export interface DocumentTitleHeaderProps {
  relPath: string;
  fileName: string;
  isSecondary?: boolean;
  readOnly?: boolean;
  onRename: (nextFileName: string) => Promise<boolean>;
  onFocusEditorBody: () => void;
  onNotify?: (msg: string) => void;
}

export function DocumentTitleHeader({
  relPath,
  fileName,
  isSecondary = false,
  readOnly = false,
  onRename,
  onFocusEditorBody,
  onNotify
}: DocumentTitleHeaderProps) {
  const isAgents = fileName === AGENTS_FILENAME;
  const isCreationLog = fileName === CREATION_LOG_FILENAME;
  const isSystemDoc = isAgents || isCreationLog;
  const isLocked = readOnly || isSystemDoc;

  const displayTitle = isAgents ? AGENTS_FILENAME : stripDocExtension(fileName);
  const [draft, setDraft] = useState(displayTitle);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const isComposingRef = useRef(false);
  const committingRef = useRef(false);

  useEffect(() => {
    setDraft(displayTitle);
    setInlineError(null);
  }, [relPath, displayTitle]);

  const commitIfChanged = useCallback(async (): Promise<boolean> => {
    if (isLocked || committingRef.current) return true;
    const trimmed = draft.trim();
    if (!trimmed || trimmed === displayTitle) {
      setDraft(displayTitle);
      setInlineError(null);
      return true;
    }

    const expectedExt = fileName.toLowerCase().endsWith(".canvas") ? ".canvas" : ".md";
    const check = validateDocFilename(trimmed, expectedExt, []);
    if (!check.valid) {
      const msg = check.error ?? "标题包含非法字符";
      setInlineError(msg);
      onNotify?.(msg);
      setDraft(displayTitle);
      return false;
    }

    if (check.finalName === fileName) {
      setInlineError(null);
      return true;
    }

    committingRef.current = true;
    try {
      const ok = await onRename(check.finalName);
      if (ok) {
        setInlineError(null);
        return true;
      }
      setDraft(displayTitle);
      return false;
    } finally {
      committingRef.current = false;
    }
  }, [displayTitle, draft, fileName, isLocked, onNotify, onRename]);

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (isComposingRef.current || e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      void commitIfChanged().then(() => {
        onFocusEditorBody();
      });
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      void commitIfChanged().then(() => {
        onFocusEditorBody();
      });
    } else if (e.key === "Escape") {
      e.preventDefault();
      setDraft(displayTitle);
      setInlineError(null);
      e.currentTarget.blur();
    }
  };

  return (
    <header className={`ns-doc-title-header ${isSecondary ? "is-secondary" : ""}`}>
      <div className="ns-doc-title-inner">
        {isLocked ? (
          <div className="ns-doc-title-readonly-row">
            <h1 className="ns-doc-title-readonly">{displayTitle}</h1>
            {isAgents && <span className="ns-doc-title-badge">本书记忆</span>}
            {isCreationLog && <span className="ns-doc-title-badge">创作日志</span>}
          </div>
        ) : (
          <input
            type="text"
            className="ns-doc-title-input"
            value={draft}
            placeholder="输入文档标题…"
            aria-label="文档标题（同步文件名）"
            spellCheck={false}
            onCompositionStart={() => {
              isComposingRef.current = true;
            }}
            onCompositionEnd={() => {
              isComposingRef.current = false;
            }}
            onChange={(e) => {
              setDraft(e.target.value);
              if (inlineError) setInlineError(null);
            }}
            onBlur={() => {
              void commitIfChanged();
            }}
            onKeyDown={handleKeyDown}
          />
        )}
        {inlineError && (
          <div className="ns-doc-title-error" role="alert">
            {inlineError}
          </div>
        )}
      </div>
    </header>
  );
}

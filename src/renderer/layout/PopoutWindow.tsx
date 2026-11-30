import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { AlertCircle, BookOpen, Save, ShieldCheck } from "lucide-react";
import { MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import type { ThemeMode } from "../../shared/types";
import { NovelEditorPane, type StandaloneEditorBuffer } from "../editor/NovelEditorPane";

export interface PopoutWindowProps {
  relPath: string;
}

export function PopoutWindow({ relPath }: PopoutWindowProps) {
  const [theme, setTheme] = useState<ThemeMode>("light");
  const [content, setContent] = useState("");
  const [savedContent, setSavedContent] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);

  const isCanvas = relPath.toLowerCase().endsWith(".canvas");
  const isManuscript = relPath.split("/").slice(0, 2).includes(MANUSCRIPT_DIR_NAME);
  const dirty = content !== savedContent;
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  const loadFile = useCallback(async () => {
    const api = window.novelApi;
    if (!api) return;
    setLoading(true);
    const res = await api.file.read(relPath);
    if (!res.ok) {
      setError(res.error);
      setLoading(false);
      return;
    }
    setContent(res.data.content);
    setSavedContent(res.data.content);
    setError(null);
    setLoading(false);
  }, [relPath]);

  useEffect(() => {
    const api = window.novelApi;
    if (!api) return;

    void api.workspace.getSettings().then((res) => {
      if (res.ok) setTheme(res.data.theme);
    });
    void loadFile();

    const unsubTheme = api.onThemeChanged((nextTheme) => setTheme(nextTheme));
    const unsubWs = api.onWorkspaceChanged((events) => {
      for (const ev of events) {
        if (ev.relPath === relPath && ev.type === "change" && !dirtyRef.current) {
          void loadFile();
          break;
        }
      }
    });

    return () => {
      unsubTheme();
      unsubWs();
    };
  }, [relPath, loadFile]);

  const handleSave = useCallback(async () => {
    const api = window.novelApi;
    if (!api || loading || saving) return;
    setSaving(true);
    const targetContent = content;
    const res = await api.file.write({ relPath, content: targetContent });
    setSaving(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setSavedContent(targetContent);
    setError(null);
    setFlash("已保存");
    setTimeout(() => setFlash(null), 2000);
  }, [relPath, content, loading, saving]);

  const standaloneBuffer = useMemo<StandaloneEditorBuffer>(
    () => ({
      relPath,
      name: relPath.split("/").pop() ?? relPath,
      content,
      savedContent,
      dirty,
      loading,
      saving,
      error: error ?? undefined,
      onChange: setContent,
      onSave: handleSave,
      onNotify: (msg) => {
        setFlash(msg);
        setTimeout(() => setFlash(null), 2400);
      }
    }),
    [content, dirty, error, handleSave, loading, relPath, savedContent, saving]
  );

  const handleCanvasKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void handleSave();
    }
  };

  if (!isCanvas) {
    return (
      <div className="ns-popout-shell">
        <header className="ns-popout-header">
          <div className="ns-popout-title-group">
            <BookOpen size={14} style={{ color: "var(--accent-primary)" }} />
            <span className="ns-popout-path" title={relPath}>
              {relPath}
            </span>
          </div>
          {flash && <span className="ns-status-flash">{flash}</span>}
        </header>
        <main className="ns-popout-main">
          <NovelEditorPane relPath={relPath} standaloneBuffer={standaloneBuffer} />
        </main>
      </div>
    );
  }

  return (
    <div className="ns-popout-shell">
      <header className="ns-popout-header">
        <div className="ns-popout-title-group">
          <BookOpen size={14} style={{ color: "var(--accent-primary)" }} />
          <span className="ns-popout-path" title={relPath}>
            {relPath}
          </span>
          {isManuscript && (
            <span className="ns-zone-badge is-safe">
              <ShieldCheck size={11} />
              <span>正文保护区</span>
            </span>
          )}
        </div>

        <div className="ns-popout-actions">
          {flash && <span className="ns-status-flash">{flash}</span>}
          <button
            type="button"
            className={`ns-btn ns-btn-compact ${dirty ? "ns-btn-primary" : ""}`}
            disabled={!dirty || saving || loading}
            onClick={() => void handleSave()}
          >
            <Save size={12} />
            <span>{saving ? "保存中…" : dirty ? "保存 (Ctrl+S)" : "已保存"}</span>
          </button>
        </div>
      </header>

      <main className="ns-popout-main">
        {loading ? (
          <div className="ns-editor-empty">正在读取 {relPath}…</div>
        ) : error ? (
          <div className="ns-editor-empty is-error">
            <AlertCircle size={18} />
            <span>{error}</span>
          </div>
        ) : (
          <div className="ns-editor-scroll">
            <textarea
              className="ns-basic-textarea is-mono"
              value={content}
              onChange={(e) => setContent(e.target.value)}
              onKeyDown={handleCanvasKeyDown}
              spellCheck={false}
            />
          </div>
        )}
      </main>
    </div>
  );
}

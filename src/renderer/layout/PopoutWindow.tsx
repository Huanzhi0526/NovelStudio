import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BookOpen } from "lucide-react";
import type { ThemeMode } from "../../shared/types";
import { CanvasBoardPane } from "../canvas-graph/CanvasBoardPane";
import { NovelEditorPane, type StandaloneEditorBuffer } from "../editor/NovelEditorPane";
import { useWorkspaceStore } from "../stores/workspace-store";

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

  const initWorkspace = useWorkspaceStore((s) => s.init);
  const isCanvas = relPath.toLowerCase().endsWith(".canvas");
  const dirty = content !== savedContent;
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  const contentHashRef = useRef<string | undefined>(undefined);
  const boundWorkspaceRootRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  const loadFile = useCallback(async () => {
    const api = window.novelApi;
    if (!api) return;
    setLoading(true);
    const res = await api.file.read(relPath, boundWorkspaceRootRef.current);
    if (!res.ok) {
      setError(res.error);
      setLoading(false);
      return;
    }
    if (res.data.workspaceRoot && !boundWorkspaceRootRef.current) {
      boundWorkspaceRootRef.current = res.data.workspaceRoot;
    }
    contentHashRef.current = res.data.contentHash;
    setContent(res.data.content);
    setSavedContent(res.data.content);
    setError(null);
    setLoading(false);
  }, [relPath]);

  useEffect(() => {
    const api = window.novelApi;
    if (!api) return;

    void initWorkspace();
    void api.workspace.getSettings().then((res) => {
      if (res.ok) setTheme(res.data.theme);
    });
    void loadFile();

    const unsubTheme = api.onThemeChanged((nextTheme) => setTheme(nextTheme));
    const unsubWs = api.onWorkspaceChanged((events) => {
      for (const ev of events) {
        if (
          ev.workspaceRoot &&
          boundWorkspaceRootRef.current &&
          ev.workspaceRoot !== boundWorkspaceRootRef.current
        ) {
          continue;
        }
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
  }, [relPath, loadFile, initWorkspace]);

  const handleSave = useCallback(async () => {
    const api = window.novelApi;
    if (!api || loading || saving) return;
    setSaving(true);
    const targetContent = content;
    const res = await api.file.write({
      relPath,
      content: targetContent,
      expectedHash: contentHashRef.current,
      workspaceRoot: boundWorkspaceRootRef.current
    });
    setSaving(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    contentHashRef.current = res.data.contentHash;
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
      onRestored: (restoredContent, contentHash) => {
        if (contentHash) contentHashRef.current = contentHash;
        setContent(restoredContent);
        setSavedContent(restoredContent);
        setError(null);
      },
      onNotify: (msg) => {
        setFlash(msg);
        setTimeout(() => setFlash(null), 2400);
      }
    }),
    [content, dirty, error, handleSave, loading, relPath, savedContent, saving]
  );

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
        {isCanvas ? (
          <CanvasBoardPane relPath={relPath} standaloneBuffer={standaloneBuffer} />
        ) : (
          <NovelEditorPane relPath={relPath} standaloneBuffer={standaloneBuffer} />
        )}
      </main>
    </div>
  );
}

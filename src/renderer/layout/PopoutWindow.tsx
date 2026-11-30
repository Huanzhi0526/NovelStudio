import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BookOpen } from "lucide-react";
import { APP_NAME } from "../../shared/brand";
import type { ThemeMode } from "../../shared/types";
import { CanvasBoardPane } from "../canvas-graph/CanvasBoardPane";
import { NovelEditorPane, type StandaloneEditorBuffer } from "../editor/NovelEditorPane";
import { useWorkspaceStore } from "../stores/workspace-store";

export interface PopoutWindowProps {
  relPath: string;
}

export function PopoutWindow({ relPath }: PopoutWindowProps) {
  const [currentRelPath, setCurrentRelPath] = useState(relPath);
  const [theme, setTheme] = useState<ThemeMode>("light");
  const [content, setContent] = useState("");
  const [savedContent, setSavedContent] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);

  const initWorkspace = useWorkspaceStore((s) => s.init);
  const isCanvas = currentRelPath.toLowerCase().endsWith(".canvas");
  const dirty = content !== savedContent;
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  const contentHashRef = useRef<string | undefined>(undefined);
  const boundWorkspaceRootRef = useRef<string | undefined>(undefined);
  const currentRelPathRef = useRef(currentRelPath);
  currentRelPathRef.current = currentRelPath;

  useEffect(() => {
    setCurrentRelPath(relPath);
  }, [relPath]);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  const loadFile = useCallback(async (targetRelPath: string, silent = false) => {
    const api = window.novelApi;
    if (!api) return;
    if (!silent) setLoading(true);
    const res = await api.file.read(targetRelPath, boundWorkspaceRootRef.current);
    if (currentRelPathRef.current !== targetRelPath) {
      return;
    }
    if (!res.ok) {
      if (!silent) {
        setError(res.error);
        setLoading(false);
      }
      return;
    }
    if (res.data.workspaceRoot && !boundWorkspaceRootRef.current) {
      boundWorkspaceRootRef.current = res.data.workspaceRoot;
    }
    if (silent && dirtyRef.current) {
      return;
    }
    contentHashRef.current = res.data.contentHash;
    setContent(res.data.content);
    setSavedContent(res.data.content);
    setError(null);
    if (!silent) setLoading(false);
  }, []);

  useEffect(() => {
    const api = window.novelApi;
    if (!api) return;

    void initWorkspace();
    void api.workspace.getSettings().then((res) => {
      if (res.ok) setTheme(res.data.theme);
    });
    void loadFile(relPath);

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
        if (ev.relPath === currentRelPathRef.current && ev.type === "change" && !dirtyRef.current) {
          void loadFile(currentRelPathRef.current, true);
          break;
        }
      }
    });
    const unsubRenamed = api.onEntriesRenamed((ev) => {
      if (
        boundWorkspaceRootRef.current &&
        ev.workspaceRoot !== boundWorkspaceRootRef.current
      ) {
        return;
      }
      const cur = currentRelPathRef.current;
      for (const pair of ev.pairs) {
        let nextRel: string | null = null;
        if (cur === pair.from) {
          nextRel = pair.to;
        } else if (cur.startsWith(`${pair.from}/`)) {
          nextRel = `${pair.to}${cur.slice(pair.from.length)}`;
        }
        if (nextRel && nextRel !== cur) {
          currentRelPathRef.current = nextRel;
          setCurrentRelPath(nextRel);
          const nextName = nextRel.split("/").pop() ?? nextRel;
          document.title = `${nextName} - ${APP_NAME}`;
          break;
        }
      }
    });

    return () => {
      unsubTheme();
      unsubWs();
      unsubRenamed();
    };
  }, [relPath, loadFile, initWorkspace]);

  const handleSave = useCallback(async () => {
    const api = window.novelApi;
    if (!api || loading || saving) return;
    setSaving(true);
    const reqRelPath = currentRelPathRef.current;
    const targetContent = content;
    const res = await api.file.write({
      relPath: reqRelPath,
      content: targetContent,
      expectedHash: contentHashRef.current,
      workspaceRoot: boundWorkspaceRootRef.current
    });
    setSaving(false);
    if (!res.ok) {
      setFlash(res.error);
      setTimeout(() => setFlash(null), 4000);
      return;
    }
    if (currentRelPathRef.current !== reqRelPath) {
      return;
    }
    contentHashRef.current = res.data.contentHash;
    setSavedContent(targetContent);
    setError(null);
    setFlash("已保存");
    setTimeout(() => setFlash(null), 2000);
  }, [content, loading, saving]);

  const standaloneBuffer = useMemo<StandaloneEditorBuffer>(
    () => ({
      relPath: currentRelPath,
      name: currentRelPath.split("/").pop() ?? currentRelPath,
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
    [content, currentRelPath, dirty, error, handleSave, loading, savedContent, saving]
  );

  return (
    <div className="ns-popout-shell">
      <header className="ns-popout-header">
        <div className="ns-popout-title-group">
          <BookOpen size={14} style={{ color: "var(--accent-primary)" }} />
          <span className="ns-popout-path" title={currentRelPath}>
            {currentRelPath}
          </span>
        </div>
        {flash && <span className="ns-status-flash">{flash}</span>}
      </header>

      <main className="ns-popout-main">
        {isCanvas ? (
          <CanvasBoardPane relPath={currentRelPath} standaloneBuffer={standaloneBuffer} />
        ) : (
          <NovelEditorPane relPath={currentRelPath} standaloneBuffer={standaloneBuffer} />
        )}
      </main>
    </div>
  );
}

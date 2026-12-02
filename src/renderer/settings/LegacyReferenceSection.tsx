import {
  BookOpenText,
  Books,
  Database,
  MagnifyingGlass,
  Plugs,
  Trash,
  UploadSimple
} from "@phosphor-icons/react";
import { useCallback, useEffect, useState } from "react";
import type { ReferenceSearchHit, ReferenceShelfOverview } from "../../shared/types";
import { DropZoneBox, PathToken } from "../components/ui";
import { useSettingsStore } from "../stores/settings-store";
import { useWorkspaceStore } from "../stores/workspace-store";

export function LegacyReferenceSection() {
  const openEvidenceReader = useWorkspaceStore((s) => s.openEvidenceReader);
  const closeSettingsModal = useSettingsStore((s) => s.closeModal);

  const [overview, setOverview] = useState<ReferenceShelfOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchHits, setSearchHits] = useState<ReferenceSearchHit[]>([]);
  const [searchNote, setSearchNote] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    const api = window.novelApi;
    if (!api) return;
    setLoading(true);
    const res = await api.reference.listOverview();
    setLoading(false);
    if (res.ok) setOverview(res.data);
    else setErrorMsg(res.error);
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const handleImportDialog = async () => {
    const api = window.novelApi;
    if (!api) return;
    setImporting(true);
    setErrorMsg(null);
    setStatusMsg(null);
    const res = await api.reference.importDialog();
    setImporting(false);
    if (!res.ok) {
      setErrorMsg(res.error);
      return;
    }
    setOverview(res.data.overview);
    if (!res.data.canceled && res.data.imported.length > 0) {
      setStatusMsg(`已导入 ${res.data.imported.length} 本参考书。`);
    }
  };

  const handleDropPaths = async (paths: string[]) => {
    const api = window.novelApi;
    if (!api || paths.length === 0) return;

    setImporting(true);
    setErrorMsg(null);
    setStatusMsg(null);
    let count = 0;
    for (const filePath of paths) {
      const res = await api.reference.importFile(filePath);
      if (!res.ok) setErrorMsg(res.error);
      else count += 1;
    }
    await loadOverview();
    setImporting(false);
    if (count > 0) setStatusMsg(`已拖拽导入 ${count} 本参考书。`);
  };

  const handleDeleteWork = async (workId: string) => {
    const api = window.novelApi;
    if (!api) return;
    setErrorMsg(null);
    const res = await api.reference.deleteWork(workId);
    if (res.ok) {
      setOverview(res.data);
      setSearchHits((prev) => prev.filter((h) => h.workId !== workId));
    } else {
      setErrorMsg(res.error);
    }
  };

  const handlePickExternalDb = async () => {
    const api = window.novelApi;
    if (!api) return;
    setErrorMsg(null);
    setStatusMsg(null);
    const res = await api.reference.pickExternalDb();
    if (!res.ok) {
      setErrorMsg(res.error);
      return;
    }
    setOverview(res.data.overview);
    if (!res.data.canceled) {
      setStatusMsg("已挂载外部参考数据库。");
    }
  };

  const handleUnmountExternalDb = async () => {
    const api = window.novelApi;
    if (!api) return;
    const res = await api.reference.setExternalDb(null);
    if (res.ok) {
      setOverview(res.data);
      setStatusMsg("已卸载外部参考库。");
    } else {
      setErrorMsg(res.error);
    }
  };

  const handleSearch = async () => {
    const api = window.novelApi;
    const trimmed = query.trim();
    if (!api || !trimmed) return;
    setSearching(true);
    setErrorMsg(null);
    setSearchNote(null);
    const res = await api.reference.search({ query: trimmed, limit: 15 });
    setSearching(false);
    if (!res.ok) {
      setErrorMsg(res.error);
      return;
    }
    setSearchHits(res.data.hits);
    setSearchNote(res.data.message ?? null);
  };

  const handleOpenHit = (hit: ReferenceSearchHit) => {
    if (!hit.volumeId) return;
    openEvidenceReader({
      workId: hit.workId,
      volumeId: hit.volumeId,
      source: hit.source,
      startOrdinal: hit.startOrdinal,
      endOrdinal: hit.endOrdinal,
      workTitle: hit.workTitle,
      chapterTitle: hit.chapterTitle
    });
    closeSettingsModal();
  };

  const works = overview?.works ?? [];

  return (
    <details className="ns-kb-legacy-details">
      <summary className="ns-kb-legacy-summary">
        <span>单本参考书与旧版参考库（{works.length} 部）</span>
      </summary>

      <div className="ns-kb-legacy-body">
        <div className="ns-ref-section-head">
          <span className="ns-muted-text">支持导入单本参考小说或挂载旧版参考库</span>
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            disabled={importing}
            onClick={() => void handleImportDialog()}
          >
            <UploadSimple size={13} />
            <span>{importing ? "正在索引…" : "导入单本参考书"}</span>
          </button>
        </div>

        <DropZoneBox
          className="ns-skill-dropzone-compact"
          disabled={importing}
          onDropPaths={(paths) => void handleDropPaths(paths)}
          onMissingPaths={() =>
            setErrorMsg("当前拖拽未提供本地文件路径，请点击「导入单本参考书」按钮选择文件。")
          }
          onClick={() => void handleImportDialog()}
          ariaLabel="拖放 .txt / .epub / .md 单本参考书导入"
        >
          <Books size={16} />
          <span>将 .txt / .epub / .md 单本参考书拖放到此处导入</span>
        </DropZoneBox>

        {statusMsg && <div className="ns-ref-banner is-success">{statusMsg}</div>}
        {errorMsg && <div className="ns-ref-banner is-error">{errorMsg}</div>}

        <div className="ns-kb-section-header">
          <span className="ns-kb-section-header-title">
            <Database size={14} />
            <span>外部参考数据库</span>
          </span>
          <div className="ns-kb-toolbar-btns">
            <button
              type="button"
              className="ns-btn ns-btn-compact"
              onClick={() => void handlePickExternalDb()}
            >
              <span>{overview?.externalDbPath ? "更换数据库" : "选择数据库文件"}</span>
            </button>
            {overview?.externalDbPath && (
              <button
                type="button"
                className="ns-btn ns-btn-compact"
                onClick={() => void handleUnmountExternalDb()}
              >
                <Plugs size={13} />
                <span>卸载</span>
              </button>
            )}
          </div>
        </div>

        <div className="ns-ref-ext-meta">
          {overview?.externalDbPath ? (
            <>
              <PathToken mono title={overview.externalDbPath}>
                {overview.externalDbPath}
              </PathToken>
              <span className="ns-badge">
                已读取 {overview.externalWorksCount} 部参考作品（只读）
              </span>
            </>
          ) : (
            <span className="ns-muted-text">未挂载外部参考数据库</span>
          )}
          {overview?.externalDbError && (
            <div className="ns-ref-banner is-error">{overview.externalDbError}</div>
          )}
        </div>

        <div className="ns-kb-section-header">
          <span className="ns-kb-section-header-title">
            <span>已收录参考书目（{works.length}）</span>
          </span>
          {loading && <span className="ns-muted-text">刷新中…</span>}
        </div>

        {works.length === 0 ? (
          <div className="ns-ui-empty-plain">
            <BookOpenText size={18} className="ns-kb-empty-icon" />
            <p className="ns-ui-empty-plain-desc">暂无单本导入参考书。</p>
          </div>
        ) : (
          <div className="ns-ref-works-list">
            {works.map((w) => (
              <div key={`${w.source}:${w.workId}`} className="ns-ref-work-row">
                <div className="ns-ref-work-main">
                  <div className="ns-ref-work-title">
                    <span>{w.title}</span>
                    <span className="ns-badge">{w.sourceFormat.toUpperCase()}</span>
                    <span className={`ns-badge ${w.source === "external" ? "is-muted" : "is-success"}`}>
                      {w.source === "external" ? "外部只读" : "本地索引"}
                    </span>
                  </div>
                  <div className="ns-ref-work-sub">
                    {w.author ? `${w.author} · ` : ""}
                    {w.chapterCount} 章节 · {w.paragraphCount.toLocaleString("zh-CN")} 段
                  </div>
                </div>
                {w.source === "local" && (
                  <button
                    type="button"
                    className="ns-icon-btn"
                    title="从参考书架删除"
                    onClick={() => void handleDeleteWork(w.workId)}
                  >
                    <Trash size={14} />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        <div className="ns-kb-section-header">
          <span className="ns-kb-section-header-title">
            <span>参考书架检索测试</span>
          </span>
        </div>

        <div className="ns-ref-search-bar">
          <input
            type="text"
            className="ns-input"
            placeholder="输入关键词检索已导入参考书…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleSearch();
            }}
          />
          <button
            type="button"
            className="ns-btn ns-btn-compact ns-btn-primary"
            disabled={searching || !query.trim()}
            onClick={() => void handleSearch()}
          >
            <MagnifyingGlass size={13} />
            <span>{searching ? "检索中…" : "检索"}</span>
          </button>
        </div>

        {searchNote && <div className="ns-ref-search-note">{searchNote}</div>}

        {searchHits.length > 0 && (
          <div className="ns-ref-hits-list">
            {searchHits.map((hit) => (
              <div key={hit.hitId} className="ns-ref-hit-card">
                <div className="ns-ref-hit-head">
                  <span className="ns-ref-hit-book">《{hit.workTitle}》</span>
                  <span className="ns-ref-hit-chap">{hit.chapterTitle}</span>
                  <span className="ns-badge">
                    {hit.source === "external" ? "外部" : "本地"} · #{hit.startOrdinal}-{hit.endOrdinal}
                  </span>
                </div>
                <div className="ns-ref-hit-snippet">{hit.snippet}</div>
                <div className="ns-ref-hit-actions">
                  <button
                    type="button"
                    className="ns-btn ns-btn-compact"
                    disabled={!hit.volumeId}
                    onClick={() => handleOpenHit(hit)}
                  >
                    <span>精读前后文</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </details>
  );
}

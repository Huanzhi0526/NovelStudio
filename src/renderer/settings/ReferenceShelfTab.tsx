import { useCallback, useEffect, useRef, useState } from "react";
import {
  FolderOpen,
  FolderPlus,
  Library,
  RefreshCw,
  ShieldCheck,
  Trash2
} from "lucide-react";
import type {
  KbMountStatus,
  KbOverview,
  KbSyncProgressEvent
} from "../../shared/types";
import { useWorkspaceStore } from "../stores/workspace-store";
import { LegacyReferenceSection } from "./LegacyReferenceSection";

export function ReferenceShelfTab() {
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const activeBook = snapshot?.books.find((b) => b.id === activeBookId) ?? snapshot?.books[0] ?? null;
  const bookKey = activeBook?.bookRoot ?? null;

  const [overview, setOverview] = useState<KbOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [syncingAll, setSyncingAll] = useState(false);
  const [progressByMount, setProgressByMount] = useState<Record<string, KbSyncProgressEvent>>({});
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const reqIdRef = useRef(0);

  const loadOverview = useCallback(async () => {
    const api = window.novelApi;
    if (!api) return;
    const reqId = ++reqIdRef.current;
    setLoading(true);
    const res = await api.kb.getOverview(bookKey);
    if (reqId !== reqIdRef.current) return;
    setLoading(false);
    if (res.ok) setOverview(res.data);
    else setErrorMsg(res.error);
  }, [bookKey]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    const api = window.novelApi;
    if (!api) return;
    return api.onKbSyncProgress((ev) => {
      setProgressByMount((prev) => ({ ...prev, [ev.mountId]: ev }));
      if (ev.phase === "done" || ev.phase === "error") {
        void loadOverview();
      }
    });
  }, [loadOverview]);

  const handleAddMount = async () => {
    const api = window.novelApi;
    if (!api) return;
    setErrorMsg(null);
    setStatusMsg(null);
    const res = await api.kb.pickAndAddMount({ bookKey });
    if (!res.ok) {
      setErrorMsg(res.error);
      return;
    }
    setOverview(res.data.overview);
    if (!res.data.canceled && res.data.mount) {
      setStatusMsg(
        `已挂载本地知识库「${res.data.mount.name}」（共索引 ${res.data.mount.docCount} 份文档）。`
      );
    }
  };

  const handleSyncAll = async () => {
    const api = window.novelApi;
    if (!api) return;
    setSyncingAll(true);
    setErrorMsg(null);
    setStatusMsg(null);
    const res = await api.kb.syncAll(bookKey);
    setSyncingAll(false);
    if (!res.ok) {
      setErrorMsg(res.error);
      return;
    }
    setOverview(res.data);
    setStatusMsg(`全部知识库增量同步完成（共 ${res.data.totalDocs} 份文档）。`);
  };

  const handleSyncMount = async (mountId: string) => {
    const api = window.novelApi;
    if (!api) return;
    setErrorMsg(null);
    const res = await api.kb.syncMount({ mountId, bookKey });
    if (!res.ok) {
      setErrorMsg(res.error);
      return;
    }
    await loadOverview();
    setStatusMsg(`「${res.data.name}」同步完成。`);
  };

  const handleRemoveMount = async (mount: KbMountStatus) => {
    const api = window.novelApi;
    if (!api) return;
    setErrorMsg(null);
    const res = await api.kb.removeMount({ mountId: mount.id, bookKey });
    if (!res.ok) {
      setErrorMsg(res.error);
      return;
    }
    setOverview(res.data);
    setStatusMsg(`已移除知识库挂载「${mount.name}」（原文件夹未做任何改动）。`);
  };

  const handleToggleDefault = async (mount: KbMountStatus, enabledByDefault: boolean) => {
    const api = window.novelApi;
    if (!api) return;
    const res = await api.kb.updateMountScope({
      mountId: mount.id,
      enabledByDefault,
      bookKey
    });
    if (res.ok) setOverview(res.data);
    else setErrorMsg(res.error);
  };

  const handleBookScopeChange = async (mount: KbMountStatus, mode: "inherit" | "enable" | "disable") => {
    const api = window.novelApi;
    if (!api || !bookKey) return;
    const bookEnabled = mode === "inherit" ? null : mode === "enable";
    const res = await api.kb.updateMountScope({
      mountId: mount.id,
      bookKey,
      bookEnabled
    });
    if (res.ok) setOverview(res.data);
    else setErrorMsg(res.error);
  };

  const resolveBookOverrideValue = (mount: KbMountStatus): "inherit" | "enable" | "disable" => {
    if (!bookKey) return "inherit";
    if (typeof mount.currentBookOverride === "boolean") {
      return mount.currentBookOverride ? "enable" : "disable";
    }
    if (mount.currentBookOverride === null) return "inherit";
    const match = Object.entries(mount.bookScopes).find(([k]) => k === bookKey);
    if (!match) return "inherit";
    return match[1] ? "enable" : "disable";
  };

  const mounts = overview?.mounts ?? [];

  return (
    <div className="ns-settings-pane">
      <div className="ns-settings-toolbar">
        <div>
          <h4>本地知识库挂载管理（零侵入只读 · FTS5 繁简索引）</h4>
          <p>
            挂载任意本地文件夹（兼容 Obsidian 笔记库 / 拆书目录，支持 <code>.md</code>、
            <code>.txt</code>[UTF-8/GB18030]、<code>.epub</code>、<code>.docx</code>、
            <code>.canvas</code>），索引独立缓存于应用数据目录，对原文件夹 100% 只读零写入。
          </p>
        </div>
        <div style={{ display: "inline-flex", gap: 6, flexShrink: 0 }}>
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            disabled={syncingAll || mounts.length === 0}
            onClick={() => void handleSyncAll()}
          >
            <RefreshCw size={12} className={syncingAll ? "ns-spin" : ""} />
            <span>{syncingAll ? "同步中…" : "立即同步"}</span>
          </button>
          <button
            type="button"
            className="ns-btn ns-btn-compact ns-btn-primary"
            onClick={() => void handleAddMount()}
          >
            <FolderPlus size={12} />
            <span>挂载本地文件夹</span>
          </button>
        </div>
      </div>

      <div className="ns-kb-safety-note">
        <ShieldCheck size={13} />
        <span>
          短篇方法论/卡片（≤24k字与 .canvas）自动全篇入库供 AI 完整读取；长篇原著（.epub 与长文）自动切块供分段精读。
          {overview && ` 当前总计 ${overview.totalDocs} 份（技巧/卡片 ${overview.totalNotes} · 长篇 ${overview.totalLongWorks}）。`}
        </span>
      </div>

      {statusMsg && <div className="ns-ref-banner is-success">{statusMsg}</div>}
      {errorMsg && <div className="ns-ref-banner is-error">{errorMsg}</div>}

      <div className="ns-ref-section">
        <div className="ns-ref-section-head">
          <span>
            <Library size={13} /> 已挂载外部知识库（{mounts.length}）
          </span>
          {loading && <span className="ns-muted-text">刷新中…</span>}
        </div>

        {mounts.length === 0 ? (
          <div className="ns-settings-empty-card">
            <FolderOpen size={20} style={{ color: "var(--text-muted)" }} />
            <div>尚未挂载任何本地知识库文件夹</div>
            <p>点击右上角「挂载本地文件夹」，即可将现有拆书技巧、设定卡片或参考原著接入创作助手与左侧「知识库」面板。</p>
          </div>
        ) : (
          <div className="ns-kb-mount-list">
            {mounts.map((mount) => {
              const prog = progressByMount[mount.id];
              const isSyncing =
                mount.syncing || (prog && prog.phase !== "done" && prog.phase !== "error");
              const pct =
                prog && prog.totalFiles > 0
                  ? Math.min(100, Math.round((prog.processedFiles / prog.totalFiles) * 100))
                  : 0;
              const bookMode = resolveBookOverrideValue(mount);

              return (
                <div key={mount.id} className="ns-kb-mount-card">
                  <div className="ns-kb-mount-top">
                    <div className="ns-kb-mount-info">
                      <div className="ns-ref-work-title">
                        <span>{mount.name}</span>
                        <span className={`ns-badge ${mount.effectiveEnabled ? "is-success" : "is-muted"}`}>
                          {mount.effectiveEnabled ? "当前作品生效" : "当前作品未启用"}
                        </span>
                        <span className="ns-badge">
                          {mount.noteCount} 技巧/卡片 · {mount.longWorkCount} 长篇
                        </span>
                      </div>
                      <code className="ns-ref-path">{mount.rootPath}</code>
                      <div className="ns-ref-work-sub">
                        {mount.lastSyncedAt
                          ? `上次同步：${new Date(mount.lastSyncedAt).toLocaleString("zh-CN")}`
                          : "尚未完成同步"}
                        {mount.lastError ? ` · 错误：${mount.lastError}` : ""}
                      </div>
                    </div>

                    <div className="ns-kb-mount-actions">
                      <button
                        type="button"
                        className="ns-btn ns-btn-compact"
                        disabled={Boolean(isSyncing)}
                        onClick={() => void handleSyncMount(mount.id)}
                        title="增量同步此文件夹"
                      >
                        <RefreshCw size={12} className={isSyncing ? "ns-spin" : ""} />
                        <span>{isSyncing ? "同步中" : "立即同步"}</span>
                      </button>
                      <button
                        type="button"
                        className="ns-icon-btn"
                        title="移除此知识库挂载"
                        onClick={() => void handleRemoveMount(mount)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>

                  {isSyncing && prog && (
                    <div className="ns-kb-progress-wrap">
                      <div className="ns-kb-progress-bar">
                        <div className="ns-kb-progress-fill" style={{ width: `${pct}%` }} />
                      </div>
                      <span className="ns-muted-text ns-ellipsis">
                        {prog.currentFile
                          ? `正在索引 (${prog.processedFiles}/${prog.totalFiles})：${prog.currentFile}`
                          : prog.message ?? "正在同步…"}
                      </span>
                    </div>
                  )}

                  <div className="ns-kb-mount-scopes">
                    <label className="ns-checkbox-label">
                      <input
                        type="checkbox"
                        checked={mount.enabledByDefault}
                        onChange={(e) => void handleToggleDefault(mount, e.target.checked)}
                      />
                      <span>全局默认启用</span>
                    </label>

                    {activeBook && (
                      <div className="ns-kb-book-scope">
                        <span className="ns-muted-text">《{activeBook.title}》独立开关：</span>
                        <select
                          aria-label={`${mount.name} 本书启用策略`}
                          className="ns-select-compact"
                          value={bookMode}
                          onChange={(e) =>
                            void handleBookScopeChange(
                              mount,
                              e.target.value as "inherit" | "enable" | "disable"
                            )
                          }
                        >
                          <option value="inherit">跟随全局（{mount.enabledByDefault ? "启用" : "停用"}）</option>
                          <option value="enable">仅本书强制启用</option>
                          <option value="disable">仅本书停用</option>
                        </select>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <LegacyReferenceSection />
    </div>
  );
}

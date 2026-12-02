import {
  ArrowsClockwise,
  Books,
  CaretDown,
  CaretRight,
  FolderOpen,
  FolderPlus,
  ShieldCheck,
  Trash
} from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  KbMountStatus,
  KbOverview,
  KbSyncProgressEvent
} from "../../shared/types";
import { FlatSelect, PathToken, SwitchToggle } from "../components/ui";
import { useWorkspaceStore } from "../stores/workspace-store";
import { KbConnectorSection } from "./KbConnectorSection";
import { LegacyReferenceSection } from "./LegacyReferenceSection";

export function ReferenceShelfTab() {
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const activeBook = snapshot?.books.find((b) => b.id === activeBookId) ?? snapshot?.books[0] ?? null;
  const bookKey = activeBook?.bookRoot ?? null;

  const [legacyExpanded, setLegacyExpanded] = useState(false);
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
    setStatusMsg(`已移除知识库「${mount.name}」，原文件夹未受影响。`);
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
      <KbConnectorSection bookKey={bookKey} activeBookTitle={activeBook?.title ?? null} />

      <div className="ns-kb-disclosure">
        <button
          type="button"
          className="ns-kb-disclosure-trigger"
          aria-expanded={legacyExpanded}
          onClick={() => setLegacyExpanded((prev) => !prev)}
        >
          <span className="ns-kb-disclosure-title">
            {legacyExpanded ? <CaretDown size={13} /> : <CaretRight size={13} />}
            <Books size={15} />
            <span>轻量内置参考书架</span>
          </span>
          <span className="ns-badge">
            {mounts.length} 个目录
            {overview && overview.totalDocs > 0 ? ` · ${overview.totalDocs} 份` : ""}
          </span>
        </button>

        {legacyExpanded && (
          <div className="ns-kb-disclosure-body">
            <div className="ns-settings-toolbar">
              <div>
                <h4>本地文档夹速查索引</h4>
                <p>仅建立只读本地词法速查索引，绝不改动原文件。</p>
              </div>
              <div className="ns-kb-toolbar-btns">
                <button
                  type="button"
                  className="ns-btn ns-btn-compact"
                  disabled={syncingAll || mounts.length === 0}
                  onClick={() => void handleSyncAll()}
                >
                  <ArrowsClockwise size={13} className={syncingAll ? "ns-spin" : ""} />
                  <span>{syncingAll ? "同步中…" : "立即同步"}</span>
                </button>
                <button
                  type="button"
                  className="ns-btn ns-btn-compact ns-btn-primary"
                  onClick={() => void handleAddMount()}
                >
                  <FolderPlus size={13} />
                  <span>挂载本地文件夹</span>
                </button>
              </div>
            </div>

            <div className="ns-kb-safety-note">
              <ShieldCheck size={14} />
              <span>
                短篇技巧与卡片自动整篇可读，长篇参考书自动分段检索。
                {overview && ` 当前共 ${overview.totalDocs} 份（技巧/卡片 ${overview.totalNotes} · 长篇 ${overview.totalLongWorks}）。`}
              </span>
            </div>

            {statusMsg && <div className="ns-ref-banner is-success">{statusMsg}</div>}
            {errorMsg && <div className="ns-ref-banner is-error">{errorMsg}</div>}

            <div className="ns-kb-section-header">
              <span className="ns-kb-section-header-title">
                <Books size={14} />
                <span>已挂载书架目录（{mounts.length}）</span>
              </span>
              {loading && <span className="ns-muted-text">刷新中…</span>}
            </div>

            {mounts.length === 0 ? (
              <div className="ns-ui-empty-plain">
                <FolderOpen size={20} className="ns-kb-empty-icon" />
                <div className="ns-ui-empty-plain-title">尚未挂载本地书架文件夹</div>
                <p className="ns-ui-empty-plain-desc">
                  点击右上角「挂载本地文件夹」，将拆书技巧、设定卡片或参考原著接入工作台。
                </p>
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
                  const scopeOptions = [
                    { value: "inherit", label: `跟随全局（${mount.enabledByDefault ? "启用" : "停用"}）` },
                    { value: "enable", label: "仅本书强制启用" },
                    { value: "disable", label: "仅本书停用" }
                  ];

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
                          <div>
                            <PathToken mono title={mount.rootPath}>
                              {mount.rootPath}
                            </PathToken>
                          </div>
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
                            <ArrowsClockwise size={13} className={isSyncing ? "ns-spin" : ""} />
                            <span>{isSyncing ? "同步中" : "立即同步"}</span>
                          </button>
                          <button
                            type="button"
                            className="ns-icon-btn"
                            title="移除此知识库挂载"
                            onClick={() => void handleRemoveMount(mount)}
                          >
                            <Trash size={14} />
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
                        <SwitchToggle
                          size="sm"
                          checked={mount.enabledByDefault}
                          onChange={(checked) => void handleToggleDefault(mount, checked)}
                          label="全局默认启用"
                        />

                        {activeBook && (
                          <div className="ns-kb-book-scope">
                            <span className="ns-muted-text">《{activeBook.title}》：</span>
                            <FlatSelect
                              compact
                              className="ns-kb-scope-select"
                              ariaLabel={`${mount.name} 本书启用策略`}
                              value={bookMode}
                              options={scopeOptions}
                              onChange={(val) =>
                                void handleBookScopeChange(
                                  mount,
                                  val as "inherit" | "enable" | "disable"
                                )
                              }
                            />
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <LegacyReferenceSection />
          </div>
        )}
      </div>
    </div>
  );
}

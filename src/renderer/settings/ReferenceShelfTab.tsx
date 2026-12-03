import {
  ArrowsClockwise,
  Books,
  FolderOpen,
  FolderPlus,
  ShieldCheck,
  Trash,
  UploadSimple
} from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  KbMountStatus,
  KbOverview,
  KbSyncProgressEvent
} from "../../shared/types";
import { DropZoneBox, FlatSelect, PathToken, SwitchToggle } from "../components/ui";
import { useWorkspaceStore } from "../stores/workspace-store";
import { KbConnectorSection } from "./KbConnectorSection";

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
        `已挂载参考书架目录「${res.data.mount.name}」（共索引 ${res.data.mount.docCount} 份文档）。`
      );
    }
  };

  const handleDropMountPaths = async (paths: string[]) => {
    const api = window.novelApi;
    if (!api || paths.length === 0) return;
    setErrorMsg(null);
    setStatusMsg(null);
    let mountedCount = 0;
    let lastMountName = "";
    for (const rootPath of paths) {
      const res = await api.kb.pickAndAddMount({ bookKey, rootPath });
      if (!res.ok) {
        setErrorMsg(res.error);
        continue;
      }
      setOverview(res.data.overview);
      if (!res.data.canceled && res.data.mount) {
        mountedCount += 1;
        lastMountName = res.data.mount.name;
      }
    }
    if (mountedCount === 1) {
      setStatusMsg(`已拖放挂载参考书架目录「${lastMountName}」。`);
    } else if (mountedCount > 1) {
      setStatusMsg(`已拖放挂载 ${mountedCount} 个参考书架目录。`);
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
    setStatusMsg(`参考书架全部目录增量同步完成（共 ${res.data.totalDocs} 份文档）。`);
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
    setStatusMsg(`已从参考书架移除「${mount.name}」，原文件夹未受影响。`);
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
    <div className="ns-settings-pane ns-kb-settings-pane">
      <KbConnectorSection bookKey={bookKey} activeBookTitle={activeBook?.title ?? null} />

      <hr className="ns-kb-peer-divider" />

      <section className="ns-kb-shelf-section" aria-label="参考书架">
        <div className="ns-settings-toolbar">
          <div>
            <h4>参考书架</h4>
            <p>
              挂载本地参考书、写作技巧或设定资料文件夹，仅建立只读本地速查索引，绝不改动原文件。在每本书的助手栏或参考书架中可随时单独勾选挂载。
            </p>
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
            <span>已挂载参考书架目录（{mounts.length}）</span>
          </span>
          {loading && <span className="ns-muted-text">刷新中…</span>}
        </div>

        {mounts.length === 0 ? (
          <DropZoneBox
            onDropPaths={(paths) => void handleDropMountPaths(paths)}
            onMissingPaths={() =>
              setErrorMsg("未读取到本地目录路径，请点击右上角「挂载本地文件夹」选择。")
            }
            onClick={() => void handleAddMount()}
            ariaLabel="拖入或点击挂载本地参考书或资料文件夹"
          >
            <FolderOpen size={20} className="ns-kb-empty-icon" />
            <div className="ns-settings-empty-card-title">尚未启用参考书架</div>
            <p className="ns-ui-empty-plain-desc">
              将本地参考书、拆书技巧或设定资料文件夹拖入此处，或点击选择文件夹挂载到参考书架。
            </p>
          </DropZoneBox>
        ) : (
          <>
            <DropZoneBox
              className="ns-skill-dropzone-compact"
              onDropPaths={(paths) => void handleDropMountPaths(paths)}
              onMissingPaths={() =>
                setErrorMsg("未读取到本地目录路径，请点击右上角「挂载本地文件夹」选择。")
              }
              onClick={() => void handleAddMount()}
              ariaLabel="拖入文件夹追加挂载到参考书架"
            >
              <UploadSimple size={15} />
              <span>将本地参考书或资料文件夹拖放到此处，或点击追加挂载</span>
            </DropZoneBox>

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
                  {
                    value: "inherit",
                    label: `跟随新书默认（${mount.enabledByDefault ? "自动挂载" : "不挂载"}）`
                  },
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
                          title="从参考书架移除"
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
                        label="新书默认自动挂载（可选）"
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
          </>
        )}
      </section>
    </div>
  );
}

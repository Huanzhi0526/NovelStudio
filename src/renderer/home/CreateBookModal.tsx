import { useEffect, useRef, useState, type FormEvent } from "react";
import { BookBookmark, Check, FolderOpen, UploadSimple, X } from "@phosphor-icons/react";
import type {
  BookshelfCatalogState,
  KbConnectorStatus,
  KbMountStatus
} from "../../shared/types";
import { PathToken } from "../components/ui";
import { ModalShell } from "../layout/ModalShell";
import { DEFAULT_COVER_PRESETS } from "./default-cover-presets";
import "../styles/bookshelf-kb-v07.css";

export interface CreateBookModalProps {
  open: boolean;
  primaryVaultPath: string | null;
  primaryVaultName: string | null;
  defaultVaultPath?: string | null;
  defaultVaultName?: string | null;
  onClose: () => void;
  onCreated: (result: {
    bookRoot: string;
    workspaceRoot: string;
    bookId: string;
    catalog: BookshelfCatalogState;
  }) => void;
}

function getPathBaseName(targetPath: string): string {
  const clean = targetPath.replace(/\\/g, "/").replace(/\/+$/, "");
  const parts = clean.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? targetPath;
}

export function CreateBookModal({
  open,
  primaryVaultPath,
  primaryVaultName,
  defaultVaultPath = null,
  defaultVaultName = null,
  onClose,
  onCreated
}: CreateBookModalProps) {
  const [title, setTitle] = useState("");
  const [customParentDir, setCustomParentDir] = useState<string | null>(null);
  const [selectedPresetId, setSelectedPresetId] = useState<string>(DEFAULT_COVER_PRESETS[0].id);
  const [coverImagePath, setCoverImagePath] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [kbMounts, setKbMounts] = useState<KbMountStatus[]>([]);
  const [kbConnectors, setKbConnectors] = useState<KbConnectorStatus[]>([]);
  const [selectedMountIds, setSelectedMountIds] = useState<Set<string>>(() => new Set());
  const [selectedConnectorIds, setSelectedConnectorIds] = useState<Set<string>>(() => new Set());
  const kbReqIdRef = useRef(0);

  useEffect(() => {
    if (!open) return;
    setTitle("");
    setCustomParentDir(null);
    setSelectedPresetId(DEFAULT_COVER_PRESETS[0].id);
    setCoverImagePath(null);
    setSubmitting(false);
    setError(null);
    setKbMounts([]);
    setKbConnectors([]);
    setSelectedMountIds(new Set());
    setSelectedConnectorIds(new Set());

    const api = window.novelApi;
    if (!api) return;
    const reqId = ++kbReqIdRef.current;
    void Promise.all([
      api.kb ? api.kb.getOverview(null) : Promise.resolve(null),
      api.kbConnector ? api.kbConnector.getOverview(null) : Promise.resolve(null)
    ])
      .then(([kbRes, connRes]) => {
        if (reqId !== kbReqIdRef.current) return;
        const mounts = kbRes && kbRes.ok ? kbRes.data.mounts : [];
        const connectors = connRes && connRes.ok ? connRes.data.connectors : [];
        setKbMounts(mounts);
        setKbConnectors(connectors);
        setSelectedMountIds(new Set(mounts.filter((m) => m.enabledByDefault).map((m) => m.id)));
        setSelectedConnectorIds(
          new Set(connectors.filter((c) => c.enabledByDefault).map((c) => c.id))
        );
      })
      .catch(() => {
        // ignore KB pool preload errors inside create-book modal
      });
  }, [open]);

  const toggleMountId = (id: string) => {
    setSelectedMountIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleConnectorId = (id: string) => {
    setSelectedConnectorIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const effectiveParentDir = customParentDir ?? primaryVaultPath ?? defaultVaultPath ?? null;
  const usingDefaultVault = !customParentDir && !primaryVaultPath && Boolean(defaultVaultPath);
  const effectiveParentLabel = customParentDir
    ? getPathBaseName(customParentDir)
    : primaryVaultName ??
      (primaryVaultPath
        ? getPathBaseName(primaryVaultPath)
        : defaultVaultName ?? (defaultVaultPath ? getPathBaseName(defaultVaultPath) : null));

  const handlePickParent = async () => {
    const api = window.novelApi;
    if (!api) return;
    const res = await api.workspace.pickFolder();
    if (!res.ok) {
      setError(res.error);
      return;
    }
    if (!res.data.canceled && res.data.path) {
      setCustomParentDir(res.data.path);
      setError(null);
    }
  };

  const handlePickCover = async () => {
    const api = window.novelApi;
    if (!api?.bookshelf) return;
    const res = await api.bookshelf.pickCoverImage();
    if (!res.ok) {
      setError(res.error);
      return;
    }
    if (!res.data.canceled && res.data.path) {
      setCoverImagePath(res.data.path);
      setError(null);
    }
  };

  const handleSelectPreset = (presetId: string) => {
    setSelectedPresetId(presetId);
    setCoverImagePath(null);
    if (error) setError(null);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) {
      setError("请输入作品名称");
      return;
    }
    if (!effectiveParentDir) {
      setError("尚未设置主书库目录，请先选择作品存放目录");
      return;
    }
    const api = window.novelApi;
    if (!api?.bookshelf) return;

    setSubmitting(true);
    setError(null);
    const kbMountIds = Array.from(selectedMountIds);
    const kbConnectorIds = Array.from(selectedConnectorIds);
    const res = await api.bookshelf.createBook({
      title: trimmed,
      parentDir: customParentDir ?? undefined,
      ...(coverImagePath
        ? { coverImagePath }
        : { coverPresetId: selectedPresetId }),
      ...(kbMountIds.length > 0 ? { kbMountIds } : {}),
      ...(kbConnectorIds.length > 0 ? { kbConnectorIds } : {})
    });
    setSubmitting(false);

    if (!res.ok) {
      setError(res.error);
      return;
    }

    onCreated(res.data);
    onClose();
  };

  const selectedPreset =
    DEFAULT_COVER_PRESETS.find((p) => p.id === selectedPresetId) ?? DEFAULT_COVER_PRESETS[0];

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      title="新建作品"
      subtitle="创建标准小说目录与第一章文档，创建后立即进入写作台"
      icon={<BookBookmark size={17} weight="duotone" style={{ color: "var(--accent-primary)" }} />}
      size="sm"
      footer={
        <div className="ns-home-modal-footer">
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            onClick={onClose}
            disabled={submitting}
          >
            取消
          </button>
          <button
            type="submit"
            form="ns-create-book-form"
            className="ns-btn ns-btn-compact ns-btn-primary"
            disabled={submitting || !title.trim() || !effectiveParentDir}
          >
            {submitting ? "正在创建…" : "创建并开始写作"}
          </button>
        </div>
      }
    >
      <form id="ns-create-book-form" className="ns-home-create-form" onSubmit={(e) => void handleSubmit(e)}>
        <label className="ns-home-form-field">
          <span className="ns-field-label">作品名称</span>
          <input
            type="text"
            data-autofocus="true"
            className="ns-input"
            placeholder="例如：星海微尘"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              if (error) setError(null);
            }}
            disabled={submitting}
          />
        </label>

        <div className="ns-home-form-field">
          <span className="ns-field-label">存放位置</span>
          <div className="ns-home-picker-row">
            <div className="ns-home-picker-value">
              {effectiveParentLabel ? (
                <>
                  <span className="ns-home-picker-tag">
                    {customParentDir ? "指定目录" : usingDefaultVault ? "默认书库" : "主书库"}
                  </span>
                  <PathToken
                    title={
                      usingDefaultVault && effectiveParentDir
                        ? `创建时将自动初始化默认书库：${effectiveParentDir}`
                        : (effectiveParentDir ?? undefined)
                    }
                  >
                    {effectiveParentLabel}
                  </PathToken>
                </>
              ) : (
                <span className="ns-home-picker-empty">尚未绑定主书库，请选择目录</span>
              )}
            </div>
            <div className="ns-home-picker-actions">
              {customParentDir && (primaryVaultPath || defaultVaultPath) && (
                <button
                  type="button"
                  className="ns-btn ns-btn-compact ns-btn-ghost"
                  onClick={() => setCustomParentDir(null)}
                  disabled={submitting}
                >
                  {primaryVaultPath ? "用主书库" : "用默认书库"}
                </button>
              )}
              <button
                type="button"
                className="ns-btn ns-btn-compact"
                onClick={() => void handlePickParent()}
                disabled={submitting}
              >
                <FolderOpen size={13} />
                <span>选择目录…</span>
              </button>
            </div>
          </div>
        </div>

        <div className="ns-home-form-field">
          <span className="ns-field-label">作品封面</span>
          <div className="ns-cover-preset-grid" role="group" aria-label="预设海报封面">
            {DEFAULT_COVER_PRESETS.map((preset) => {
              const isSelected = !coverImagePath && selectedPresetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  className={`ns-cover-preset-item ${isSelected ? "is-selected" : ""}`}
                  aria-pressed={isSelected}
                  title={preset.label}
                  disabled={submitting}
                  onClick={() => handleSelectPreset(preset.id)}
                >
                  <span className="ns-cover-preset-thumb">
                    <img src={preset.src} alt={preset.label} draggable={false} />
                    {isSelected && (
                      <span className="ns-cover-preset-check" aria-hidden="true">
                        <Check size={11} weight="bold" />
                      </span>
                    )}
                  </span>
                  <span className="ns-cover-preset-label">{preset.label}</span>
                </button>
              );
            })}
          </div>

          <div className="ns-home-picker-row">
            <div className="ns-home-picker-value">
              {coverImagePath ? (
                <>
                  <span className="ns-home-picker-tag">自定义</span>
                  <PathToken title={coverImagePath}>{getPathBaseName(coverImagePath)}</PathToken>
                </>
              ) : (
                <span className="ns-home-picker-empty">
                  已选预设：{selectedPreset.label}
                </span>
              )}
            </div>
            <div className="ns-home-picker-actions">
              {coverImagePath && (
                <button
                  type="button"
                  className="ns-icon-btn"
                  aria-label="清除自定义图片"
                  title="清除自定义图片"
                  onClick={() => setCoverImagePath(null)}
                  disabled={submitting}
                >
                  <X size={13} />
                </button>
              )}
              <button
                type="button"
                className="ns-btn ns-btn-compact"
                onClick={() => void handlePickCover()}
                disabled={submitting}
              >
                <UploadSimple size={13} />
                <span>上传自定义图片</span>
              </button>
            </div>
          </div>
        </div>

        {(kbConnectors.length > 0 || kbMounts.length > 0) && (
          <div className="ns-create-kb-section">
            <div className="ns-create-kb-header">
              <span className="ns-field-label">为本书挂载知识库（可选）</span>
              <span className="ns-muted-text">
                已选 {selectedConnectorIds.size + selectedMountIds.size} 项
              </span>
            </div>
            <div className="ns-create-kb-chips" role="group" aria-label="为本书挂载知识库">
              {kbConnectors.map((conn) => {
                const active = selectedConnectorIds.has(conn.id);
                return (
                  <button
                    key={conn.id}
                    type="button"
                    className={`ns-chip-btn ${active ? "is-active" : ""}`}
                    aria-pressed={active}
                    disabled={submitting}
                    onClick={() => toggleConnectorId(conn.id)}
                  >
                    {active && <Check size={11} weight="bold" />}
                    <span>{conn.name}</span>
                    <span className="ns-create-kb-chip-kind">直连</span>
                  </button>
                );
              })}
              {kbMounts.map((mount) => {
                const active = selectedMountIds.has(mount.id);
                return (
                  <button
                    key={mount.id}
                    type="button"
                    className={`ns-chip-btn ${active ? "is-active" : ""}`}
                    aria-pressed={active}
                    disabled={submitting}
                    onClick={() => toggleMountId(mount.id)}
                  >
                    {active && <Check size={11} weight="bold" />}
                    <span>{mount.name}</span>
                    <span className="ns-create-kb-chip-kind">书架</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {error && (
          <div className="ns-home-form-error" role="alert">
            {error}
          </div>
        )}
      </form>
    </ModalShell>
  );
}

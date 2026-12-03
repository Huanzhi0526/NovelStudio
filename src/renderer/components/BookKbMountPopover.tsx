import { Books, SlidersHorizontal, X } from "@phosphor-icons/react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { KbConnectorStatus, KbMountStatus } from "../../shared/types";
import { ModalShell } from "../layout/ModalShell";
import { useAssistantStore } from "../stores/assistant-store";
import { useSettingsStore } from "../stores/settings-store";
import { useWorkspaceStore } from "../stores/workspace-store";
import { MinimalCheck } from "./ui";
import "../styles/bookshelf-kb-v07.css";

export interface BookKbMountSummary {
  mountCount: number;
  connectorCount: number;
  totalActiveCount: number;
}

export interface BookKbMountPopoverProps {
  open: boolean;
  mode?: "popover" | "modal";
  bookKey: string | null;
  bookTitle?: string | null;
  anchorEl?: HTMLElement | null;
  placement?: "up" | "down";
  align?: "left" | "right";
  onClose: () => void;
  onChanged?: (summary: BookKbMountSummary) => void;
  onOpenSettings?: () => void;
}

function connectorKindShortLabel(conn: KbConnectorStatus): string {
  switch (conn.kind) {
    case "local-data":
      return conn.rootType === "sqlite-file" ? "SQLite" : "本地目录";
    case "mcp-stdio":
      return "MCP";
    case "mcp-http":
      return "MCP";
    case "http-api":
      return "HTTP";
  }
}

export function BookKbMountPopover({
  open,
  mode = "popover",
  bookKey,
  bookTitle,
  anchorEl = null,
  placement = "down",
  align = "left",
  onClose,
  onChanged,
  onOpenSettings
}: BookKbMountPopoverProps) {
  const flashStatus = useWorkspaceStore((s) => s.flashStatus);
  const openSettingsModal = useSettingsStore((s) => s.openModal);

  const [connectors, setConnectors] = useState<KbConnectorStatus[]>([]);
  const [mounts, setMounts] = useState<KbMountStatus[]>([]);
  const [loading, setLoading] = useState(false);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  const popoverRef = useRef<HTMLDivElement | null>(null);
  const reqIdRef = useRef(0);

  const emitSummary = useCallback(
    (nextConnectors: KbConnectorStatus[], nextMounts: KbMountStatus[]) => {
      const connectorCount = nextConnectors.filter((c) => c.effectiveEnabled).length;
      const mountCount = nextMounts.filter((m) => m.effectiveEnabled).length;
      onChanged?.({
        mountCount,
        connectorCount,
        totalActiveCount: mountCount + connectorCount
      });
    },
    [onChanged]
  );

  const loadData = useCallback(async () => {
    const api = window.novelApi;
    if (!api) return;
    const reqId = ++reqIdRef.current;
    setLoading(true);
    setError(null);

    const [connRes, kbRes] = await Promise.all([
      api.kbConnector ? api.kbConnector.getOverview(bookKey) : Promise.resolve(null),
      api.kb ? api.kb.getOverview(bookKey) : Promise.resolve(null)
    ]);

    if (reqId !== reqIdRef.current) return;
    setLoading(false);

    const nextConnectors = connRes && connRes.ok ? connRes.data.connectors : [];
    const nextMounts = kbRes && kbRes.ok ? kbRes.data.mounts : [];

    if (connRes && !connRes.ok) {
      setError(connRes.error);
    } else if (kbRes && !kbRes.ok) {
      setError(kbRes.error);
    }

    setConnectors(nextConnectors);
    setMounts(nextMounts);
  }, [bookKey]);

  useEffect(() => {
    if (!open) return;
    void loadData();
  }, [open, loadData]);

  const updatePopoverPosition = useCallback(() => {
    if (mode !== "popover" || !open) return;
    const width = 316;
    const estHeight = 360;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    if (!anchorEl) {
      setPos({
        left: Math.max(8, Math.round((vw - width) / 2)),
        top: Math.max(8, Math.round((vh - estHeight) / 2))
      });
      return;
    }

    const rect = anchorEl.getBoundingClientRect();
    const popHeight = popoverRef.current?.offsetHeight || estHeight;
    const rawLeft = align === "right" ? rect.right - width : rect.left;
    const left = Math.max(8, Math.min(rawLeft, vw - width - 8));

    const preferUp = placement === "up";
    const spaceAbove = rect.top - 8;
    const spaceBelow = vh - rect.bottom - 8;
    let top: number;
    if (preferUp) {
      top =
        spaceAbove >= Math.min(popHeight, 220) || spaceAbove >= spaceBelow
          ? Math.max(8, rect.top - popHeight - 6)
          : Math.min(vh - popHeight - 8, rect.bottom + 6);
    } else {
      top =
        spaceBelow >= Math.min(popHeight, 220) || spaceBelow >= spaceAbove
          ? Math.min(vh - popHeight - 8, rect.bottom + 6)
          : Math.max(8, rect.top - popHeight - 6);
    }

    setPos({ top: Math.max(8, top), left });
  }, [align, anchorEl, mode, open, placement]);

  useLayoutEffect(() => {
    if (!open || mode !== "popover") return;
    updatePopoverPosition();
  }, [open, mode, updatePopoverPosition, connectors.length, mounts.length, loading]);

  useEffect(() => {
    if (!open || mode !== "popover") return;

    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target) || anchorEl?.contains(target)) {
        return;
      }
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", updatePopoverPosition);
    return () => {
      document.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", updatePopoverPosition);
    };
  }, [anchorEl, mode, onClose, open, updatePopoverPosition]);

  const refreshAssistantIfIdle = useCallback(() => {
    const store = useAssistantStore.getState();
    const rt = store.runtime;
    if (rt && !rt.busy) {
      void store.loadScope({
        bookId: rt.bookId,
        bookRoot: rt.bookRoot,
        bookTitle: rt.bookTitle
      });
    }
  }, []);

  const handleToggleConnector = async (conn: KbConnectorStatus, checked: boolean) => {
    const api = window.novelApi;
    if (!api?.kbConnector || savingKey) return;
    if (!bookKey) {
      flashStatus("请先选择或打开一部作品后再设置单书知识库");
      return;
    }
    const key = `c:${conn.id}`;
    setSavingKey(key);
    setError(null);
    const res = await api.kbConnector.updateScope({
      id: conn.id,
      bookKey,
      bookEnabled: checked
    });
    setSavingKey(null);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    const nextConnectors = res.data.connectors;
    setConnectors(nextConnectors);
    emitSummary(nextConnectors, mounts);
    refreshAssistantIfIdle();
  };

  const handleToggleMount = async (mount: KbMountStatus, checked: boolean) => {
    const api = window.novelApi;
    if (!api?.kb || savingKey) return;
    if (!bookKey) {
      flashStatus("请先选择或打开一部作品后再设置单书参考书架");
      return;
    }
    const key = `m:${mount.id}`;
    setSavingKey(key);
    setError(null);
    const res = await api.kb.updateMountScope({
      mountId: mount.id,
      bookKey,
      bookEnabled: checked
    });
    setSavingKey(null);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    const nextMounts = res.data.mounts;
    setMounts(nextMounts);
    emitSummary(connectors, nextMounts);
    refreshAssistantIfIdle();
  };

  const handleOpenSettings = () => {
    onClose();
    if (onOpenSettings) {
      onOpenSettings();
    } else {
      void openSettingsModal("reference", bookKey ?? undefined);
    }
  };

  const activeTotal =
    connectors.filter((c) => c.effectiveEnabled).length +
    mounts.filter((m) => m.effectiveEnabled).length;
  const totalPool = connectors.length + mounts.length;

  const content = (
    <>
      {error && (
        <div className="ns-home-form-error" role="alert">
          {error}
        </div>
      )}

      {loading && totalPool === 0 ? (
        <div className="ns-book-kb-empty">正在读取知识库资源池…</div>
      ) : totalPool === 0 ? (
        <div className="ns-book-kb-empty">
          资源池暂无知识库或参考书架目录，可前往设置中心添加后按书勾选挂载。
        </div>
      ) : (
        <>
          {connectors.length > 0 && (
            <div className="ns-book-kb-group">
              <div className="ns-book-kb-group-title">
                外部知识库直连（{connectors.filter((c) => c.effectiveEnabled).length}/{connectors.length}）
              </div>
              {connectors.map((conn) => (
                <div
                  key={conn.id}
                  className={`ns-book-kb-item-row ${conn.effectiveEnabled ? "is-enabled" : ""}`}
                >
                  <MinimalCheck
                    className="ns-book-kb-item-check"
                    checked={conn.effectiveEnabled}
                    disabled={Boolean(savingKey) || !bookKey}
                    onChange={(checked) => void handleToggleConnector(conn, checked)}
                    label={
                      <>
                        <span className="ns-ellipsis" title={conn.name}>
                          {conn.name}
                        </span>
                      </>
                    }
                  />
                  <span className="ns-book-kb-item-meta">{connectorKindShortLabel(conn)}</span>
                </div>
              ))}
            </div>
          )}

          {mounts.length > 0 && (
            <div className="ns-book-kb-group">
              <div className="ns-book-kb-group-title">
                本地参考书架（{mounts.filter((m) => m.effectiveEnabled).length}/{mounts.length}）
              </div>
              {mounts.map((mount) => (
                <div
                  key={mount.id}
                  className={`ns-book-kb-item-row ${mount.effectiveEnabled ? "is-enabled" : ""}`}
                >
                  <MinimalCheck
                    className="ns-book-kb-item-check"
                    checked={mount.effectiveEnabled}
                    disabled={Boolean(savingKey) || !bookKey}
                    onChange={(checked) => void handleToggleMount(mount, checked)}
                    label={
                      <>
                        <span className="ns-ellipsis" title={mount.name}>
                          {mount.name}
                        </span>
                      </>
                    }
                  />
                  <span className="ns-book-kb-item-meta">{mount.docCount} 份</span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </>
  );

  if (!open) return null;

  if (mode === "modal") {
    return (
      <ModalShell
        open={open}
        onClose={onClose}
        title="挂载知识库"
        subtitle={
          bookTitle
            ? `为《${bookTitle}》单独勾选启用的知识库与参考书架（已选 ${activeTotal} 项）`
            : `选择本书启用的知识库与参考书架（已选 ${activeTotal} 项）`
        }
        icon={<Books size={17} weight="duotone" style={{ color: "var(--accent-primary)" }} />}
        size="sm"
        footer={
          <div className="ns-book-kb-modal-footer">
            <button type="button" className="ns-btn ns-btn-compact ns-btn-ghost" onClick={handleOpenSettings}>
              <SlidersHorizontal size={13} />
              <span>去设置中心管理资源池</span>
            </button>
            <button type="button" className="ns-btn ns-btn-compact ns-btn-primary" onClick={onClose}>
              完成
            </button>
          </div>
        }
      >
        <div className="ns-book-kb-modal-body">{content}</div>
      </ModalShell>
    );
  }

  return createPortal(
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="选择本书挂载的知识库"
      className="ns-book-kb-popover"
      style={pos ? { top: pos.top, left: pos.left } : { top: -9999, left: -9999 }}
    >
      <div className="ns-book-kb-popover-header">
        <div className="ns-book-kb-popover-title-wrap">
          <div className="ns-book-kb-popover-title">
            <Books size={14} weight="duotone" style={{ color: "var(--accent-primary)" }} />
            <span>本书挂载知识库</span>
            <span className="ns-badge">{activeTotal}/{totalPool}</span>
          </div>
          {bookTitle && (
            <span className="ns-book-kb-popover-sub" title={bookTitle}>
              《{bookTitle}》独立勾选，不串味其他作品
            </span>
          )}
        </div>
        <button
          type="button"
          className="ns-icon-btn"
          onClick={onClose}
          aria-label="关闭知识库挂载浮层"
        >
          <X size={13} />
        </button>
      </div>

      <div className="ns-book-kb-popover-body">{content}</div>

      <div className="ns-book-kb-popover-footer">
        <button type="button" className="ns-btn ns-btn-compact ns-btn-ghost" onClick={handleOpenSettings}>
          <SlidersHorizontal size={13} />
          <span>去设置中心管理资源池</span>
        </button>
        <button type="button" className="ns-btn ns-btn-compact" onClick={onClose}>
          完成
        </button>
      </div>
    </div>,
    document.body
  );
}

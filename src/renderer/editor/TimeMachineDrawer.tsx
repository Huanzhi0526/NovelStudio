import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import type { EditorView } from "@codemirror/view";
import { Copy, History, RotateCcw, X } from "lucide-react";
import { charDiff, computeLineDiff, formatRelativeTime } from "../../shared/diff";
import type {
  TimeMachineSnapshotDetail,
  TimeMachineSnapshotMeta,
  TimeMachineTrigger
} from "../../shared/types";
import { externalSyncAnnotation, Transaction } from "./cm6-setup";

export interface UseChapterTimeMachineOptions {
  enabled: boolean;
  bookId?: string;
  bookRoot?: string;
  relPath: string;
  getContent: () => string;
  isDirty: boolean;
  viewRef: MutableRefObject<EditorView | null>;
  lastSyncedContentRef: MutableRefObject<string>;
  onApplyRestored: (content: string, contentHash?: string) => void;
}

export function useChapterTimeMachine({
  enabled,
  bookId,
  bookRoot,
  relPath,
  getContent,
  isDirty,
  viewRef,
  lastSyncedContentRef,
  onApplyRestored
}: UseChapterTimeMachineOptions) {
  const latestRef = useRef({ enabled, bookId, bookRoot, relPath, getContent, isDirty });
  latestRef.current = { enabled, bookId, bookRoot, relPath, getContent, isDirty };

  const recordSnapshot = useCallback(async (trigger: TimeMachineTrigger) => {
    const cur = latestRef.current;
    const api = window.novelApi;
    if (!api || !cur.enabled || !cur.bookRoot) return;
    try {
      await api.timeMachine.record({
        bookRoot: cur.bookRoot,
        bookId: cur.bookId,
        relPath: cur.relPath,
        content: cur.getContent(),
        trigger
      });
    } catch {
      // ignore transient snapshot recording error
    }
  }, []);

  const handleRestored = useCallback(
    (restoredContent: string, contentHash?: string) => {
      const view = viewRef.current;
      lastSyncedContentRef.current = restoredContent;
      if (view && view.state.doc.toString() !== restoredContent) {
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: restoredContent },
          annotations: [externalSyncAnnotation.of(true), Transaction.addToHistory.of(false)]
        });
      }
      onApplyRestored(restoredContent, contentHash);
    },
    [lastSyncedContentRef, onApplyRestored, viewRef]
  );

  useEffect(() => {
    if (!enabled || !bookRoot) return;
    const timer = setInterval(() => {
      void recordSnapshot("auto_interval");
    }, 5 * 60 * 1000);

    const onWindowBlur = () => {
      if (latestRef.current.isDirty) void recordSnapshot("blur");
    };
    window.addEventListener("blur", onWindowBlur);

    return () => {
      clearInterval(timer);
      window.removeEventListener("blur", onWindowBlur);
      if (latestRef.current.isDirty) void recordSnapshot("blur");
    };
  }, [enabled, bookRoot, relPath, recordSnapshot]);

  return { recordSnapshot, handleRestored };
}

export interface TimeMachineDrawerProps {
  open: boolean;
  overlay?: boolean;
  bookId?: string;
  bookRoot?: string;
  relPath: string;
  currentContent: string;
  onClose: () => void;
  onRestored: (restoredContent: string, contentHash?: string) => void;
  onNotify: (msg: string) => void;
}

const TRIGGER_LABELS: Record<TimeMachineTrigger, string> = {
  auto_interval: "定时快照",
  blur: "切页/失焦",
  save: "手动保存",
  before_restore: "恢复前自动备份",
  manual: "手动快照"
};

function getDayGroupLabel(isoTime: string, now: Date): "今天" | "昨天" | "更早" {
  const date = new Date(isoTime);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
  const ts = date.getTime();
  if (ts >= startOfToday) return "今天";
  if (ts >= startOfYesterday) return "昨天";
  return "更早";
}

export function TimeMachineDrawer({
  open,
  overlay = false,
  bookId,
  bookRoot,
  relPath,
  currentContent,
  onClose,
  onRestored,
  onNotify
}: TimeMachineDrawerProps) {
  const [snapshots, setSnapshots] = useState<TimeMachineSnapshotMeta[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<TimeMachineSnapshotDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [restoring, setRestoring] = useState(false);

  const loadList = useCallback(async () => {
    const api = window.novelApi;
    if (!api || !bookRoot) return;
    setLoading(true);
    const res = await api.timeMachine.list({ bookRoot, bookId, relPath, limit: 120 });
    setLoading(false);
    if (res.ok) {
      setSnapshots(res.data);
      if (res.data.length > 0) {
        setSelectedId((prev) => (prev && res.data.some((s) => s.id === prev) ? prev : res.data[0].id));
      } else {
        setSelectedId(null);
        setDetail(null);
      }
    }
  }, [bookId, bookRoot, relPath]);

  useEffect(() => {
    if (!open) return;
    void loadList();
  }, [open, loadList]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // Yield to any Top Layer <dialog open> (e.g. CommandPalette / ModalShell)
        if (e.defaultPrevented || document.querySelector("dialog[open]")) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || !selectedId || !bookRoot) {
      setDetail(null);
      return;
    }
    const api = window.novelApi;
    if (!api) return;
    let cancelled = false;
    void api.timeMachine.get({ bookRoot, bookId, snapshotId: selectedId }).then((res) => {
      if (cancelled) return;
      if (res.ok) setDetail(res.data);
    });
    return () => {
      cancelled = true;
    };
  }, [open, selectedId, bookId, bookRoot]);

  const groupedSnapshots = useMemo(() => {
    const now = new Date();
    const groups: Array<{ label: "今天" | "昨天" | "更早"; items: TimeMachineSnapshotMeta[] }> = [
      { label: "今天", items: [] },
      { label: "昨天", items: [] },
      { label: "更早", items: [] }
    ];
    for (const snap of snapshots) {
      const label = getDayGroupLabel(snap.createdAt, now);
      groups.find((g) => g.label === label)?.items.push(snap);
    }
    return groups.filter((g) => g.items.length > 0);
  }, [snapshots]);

  const diffRows = useMemo(() => {
    if (!detail) return null;
    const lineDiff = computeLineDiff(currentContent, detail.content, {
      contextLines: 2,
      maxLines: 240
    });
    const rows: Array<{
      kind: "context" | "del" | "add";
      segments: Array<{ text: string; changed: boolean }>;
    }> = [];

    const ops = lineDiff.diffLines;
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i];
      const next = ops[i + 1];
      if (op.type === "del" && next && next.type === "add") {
        const inline = charDiff(op.text, next.text);
        rows.push({ kind: "del", segments: inline.a });
        rows.push({ kind: "add", segments: inline.b });
        i += 1;
      } else if (op.type === "del") {
        rows.push({ kind: "del", segments: [{ text: op.text, changed: true }] });
      } else if (op.type === "add") {
        rows.push({ kind: "add", segments: [{ text: op.text, changed: true }] });
      } else {
        rows.push({ kind: "context", segments: [{ text: op.text, changed: false }] });
      }
    }
    return {
      addedLines: lineDiff.addedLines,
      removedLines: lineDiff.removedLines,
      rows
    };
  }, [currentContent, detail]);

  const handleCopyVersion = async () => {
    if (!detail) return;
    try {
      await navigator.clipboard.writeText(detail.content);
      onNotify("已复制所选历史快照全文");
    } catch {
      onNotify("写入剪贴板失败");
    }
  };

  const handleRestore = async () => {
    const api = window.novelApi;
    if (!api || !detail || !bookRoot) return;
    setRestoring(true);
    const res = await api.timeMachine.restore({
      bookRoot,
      bookId,
      snapshotId: detail.id,
      currentEditorContent: currentContent
    });
    setRestoring(false);
    if (!res.ok) {
      onNotify(`恢复失败：${res.error}`);
      return;
    }
    onRestored(res.data.restoredContent, res.data.contentHash);
    await loadList();
    onNotify("已恢复到所选版本（当前稿已自动保存为「恢复前自动备份」）");
  };

  if (!open) return null;

  return (
    <aside className={`ns-tm-drawer ${overlay ? "is-overlay" : ""}`} aria-label="本章历史快照">
      <div className="ns-tm-header">
        <div className="ns-modal-title-row" title="查看/回退过往版本，不等同于保存当前原稿">
          <History size={14} style={{ color: "var(--accent-primary)" }} />
          <span>历史快照</span>
          <span className="ns-badge">{snapshots.length}</span>
        </div>
        <button type="button" className="ns-icon-btn" onClick={onClose} title="关闭历史快照 (Esc)">
          <X size={14} />
        </button>
      </div>
      <div className="ns-tm-backup-note" style={{ padding: "6px 12px", borderBottom: "1px solid var(--border-subtle)" }}>
        查看/回退过往版本，不等同于保存当前原稿
      </div>

      <div className="ns-tm-list">
        {loading && snapshots.length === 0 ? (
          <div className="ns-tm-empty">正在读取本地快照历史…</div>
        ) : snapshots.length === 0 ? (
          <div className="ns-tm-empty">
            暂无历史快照。编辑正文并保存、失焦或每 5 分钟将自动留存去重版本。
          </div>
        ) : (
          groupedSnapshots.map((group) => (
            <div key={group.label}>
              <div className="ns-tm-group-label">{group.label}</div>
              {group.items.map((snap) => (
                <button
                  key={snap.id}
                  type="button"
                  className={`ns-tm-item ${selectedId === snap.id ? "is-selected" : ""}`}
                  onClick={() => setSelectedId(snap.id)}
                >
                  <div className="ns-tm-item-top">
                    <span className={`ns-badge ${snap.trigger === "before_restore" ? "is-warning" : ""}`}>
                      {TRIGGER_LABELS[snap.trigger] ?? snap.trigger}
                    </span>
                    <span className="ns-tm-time">{formatRelativeTime(snap.createdAt)}</span>
                  </div>
                  <div className="ns-tm-item-sub">
                    <span>{snap.wordCount.toLocaleString("zh-CN")} 字</span>
                    <span>{new Date(snap.createdAt).toLocaleTimeString("zh-CN", { hour12: false })}</span>
                  </div>
                </button>
              ))}
            </div>
          ))
        )}
      </div>

      {detail && (
        <div className="ns-tm-preview">
          <div className="ns-tm-preview-head">
            <span>
              与当前稿对比（-{diffRows?.removedLines ?? 0} / +{diffRows?.addedLines ?? 0} 行）
            </span>
          </div>
          <div className="ns-tm-diff-box">
            {!diffRows || diffRows.rows.length === 0 ? (
              <div className="ns-tm-empty">该版本与当前编辑器正文完全一致。</div>
            ) : (
              diffRows.rows.map((row, rIdx) => (
                <div
                  key={rIdx}
                  className={`ns-tm-diff-line ${row.kind === "add" ? "is-add" : row.kind === "del" ? "is-del" : "is-ctx"}`}
                >
                  <span className="ns-tm-diff-sign">
                    {row.kind === "add" ? "+" : row.kind === "del" ? "-" : " "}
                  </span>
                  <span className="ns-tm-diff-content">
                    {row.segments.map((seg, sIdx) => (
                      <span key={sIdx} className={seg.changed ? "is-inline-changed" : ""}>
                        {seg.text || " "}
                      </span>
                    ))}
                  </span>
                </div>
              ))
            )}
          </div>
          <div className="ns-tm-actions">
            <span className="ns-tm-backup-note">将先自动备份当前稿</span>
            <div className="ns-tm-actions-btns">
              <button
                type="button"
                className="ns-btn ns-btn-compact"
                onClick={() => void handleCopyVersion()}
              >
                <Copy size={12} />
                <span>复制全文</span>
              </button>
              <button
                type="button"
                className="ns-btn ns-btn-compact ns-btn-primary"
                disabled={restoring}
                onClick={() => void handleRestore()}
              >
                <RotateCcw size={12} />
                <span>{restoring ? "恢复中…" : "恢复此版本"}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}

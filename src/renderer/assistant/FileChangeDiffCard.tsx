import { useMemo, useState } from "react";
import { CaretDown, CaretRight, GitDiff, ArrowCounterClockwise } from "@phosphor-icons/react";
import { charDiff } from "../../shared/diff";
import type { AssistantFileChange, DiffSegment, LineDiffOp } from "../../shared/types";
import { openWorkspaceTab } from "../layout/dockview-bridge";
import { useAssistantStore } from "../stores/assistant-store";
import { useWorkspaceStore } from "../stores/workspace-store";

interface RenderedDiffRow {
  key: string;
  type: LineDiffOp["type"];
  segments?: DiffSegment[];
  text: string;
}

function buildInlineDiffRows(diffLines: readonly LineDiffOp[]): RenderedDiffRow[] {
  const rows: RenderedDiffRow[] = [];
  let i = 0;

  while (i < diffLines.length) {
    const cur = diffLines[i];
    if (cur.type === "context") {
      rows.push({ key: `ctx-${i}`, type: "context", text: cur.text });
      i++;
      continue;
    }

    const dels: LineDiffOp[] = [];
    while (i < diffLines.length && diffLines[i].type === "del") {
      dels.push(diffLines[i]);
      i++;
    }
    const adds: LineDiffOp[] = [];
    while (i < diffLines.length && diffLines[i].type === "add") {
      adds.push(diffLines[i]);
      i++;
    }

    const pairCount = Math.min(dels.length, adds.length);
    for (let k = 0; k < pairCount; k++) {
      const inline = charDiff(dels[k].text, adds[k].text);
      rows.push({
        key: `del-${i}-${k}`,
        type: "del",
        text: dels[k].text,
        segments: inline.a
      });
      rows.push({
        key: `add-${i}-${k}`,
        type: "add",
        text: adds[k].text,
        segments: inline.b
      });
    }
    for (let k = pairCount; k < dels.length; k++) {
      rows.push({ key: `del-extra-${i}-${k}`, type: "del", text: dels[k].text });
    }
    for (let k = pairCount; k < adds.length; k++) {
      rows.push({ key: `add-extra-${i}-${k}`, type: "add", text: adds[k].text });
    }
  }

  return rows;
}

export interface FileChangeDiffCardProps {
  change: AssistantFileChange;
  busy?: boolean;
}

export function FileChangeDiffCard({ change, busy = false }: FileChangeDiffCardProps) {
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const countLaterChanges = useAssistantStore((s) => s.countLaterChanges);
  const undoCheckpoint = useAssistantStore((s) => s.undoCheckpoint);

  const [expanded, setExpanded] = useState(false);
  const [confirmLaterCount, setConfirmLaterCount] = useState<number | null>(null);
  const [undoing, setUndoing] = useState(false);

  const rows = useMemo(() => buildInlineDiffRows(change.diffLines), [change.diffLines]);

  const handleOpenFile = () => {
    if (!snapshot) return;
    const book = snapshot.books.find((b) => b.id === activeBookId) ?? snapshot.books[0];
    const effectiveRelPath =
      change.undone && change.renamedFrom ? change.renamedFrom : change.relPath;
    const targetRel =
      snapshot.mode === "single-book" || !book ? effectiveRelPath : `${book.id}/${effectiveRelPath}`;
    void openWorkspaceTab(targetRel);
  };

  const handleUndoClick = async () => {
    if (change.undone || busy || undoing) return;
    const later = await countLaterChanges(change.changeId);
    if (later > 0) {
      setConfirmLaterCount(later);
      return;
    }
    setUndoing(true);
    await undoCheckpoint(change.changeId, false);
    setUndoing(false);
  };

  const handleConfirmBatchUndo = async () => {
    setUndoing(true);
    setConfirmLaterCount(null);
    await undoCheckpoint(change.changeId, true);
    setUndoing(false);
  };

  return (
    <div className={`ns-asst-diff-card ${change.undone ? "is-undone" : ""}`}>
      <div className="ns-asst-diff-header">
        <button
          type="button"
          className="ns-icon-btn"
          style={{ width: 20, height: 20 }}
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          aria-label={expanded ? "折叠差异" : "展开差异"}
        >
          {expanded ? <CaretDown size={12} /> : <CaretRight size={12} />}
        </button>

        <GitDiff size={13} style={{ color: "var(--accent-primary)", flexShrink: 0 }} />

        {change.renamedFrom && (
          <span
            className="ns-asst-undone-badge"
            style={{ color: "var(--accent-text)", backgroundColor: "var(--accent-soft)", flexShrink: 0 }}
          >
            重命名
          </span>
        )}

        <button
          type="button"
          className="ns-asst-diff-file"
          onClick={handleOpenFile}
          title={
            change.renamedFrom
              ? `${change.renamedFrom} → ${change.relPath}（点击在主编辑器中打开）`
              : `在主编辑器中打开 ${change.relPath}`
          }
        >
          {change.renamedFrom ? `${change.renamedFrom} → ${change.relPath}` : change.relPath}
        </button>

        <button
          type="button"
          className="ns-asst-diff-counts"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          title={expanded ? "折叠差异详情" : "展开差异详情"}
        >
          <span className="is-add">+{change.addedLines}</span>
          <span className="is-del">-{change.removedLines}</span>
        </button>

        {change.undone ? (
          <span className="ns-asst-undone-badge">已撤回</span>
        ) : (
          <button
            type="button"
            className="ns-btn ns-btn-compact"
            disabled={busy || undoing}
            onClick={() => void handleUndoClick()}
            title="撤回此次文件修改"
          >
            <ArrowCounterClockwise size={11} />
            <span>{undoing ? "撤回中…" : "撤回"}</span>
          </button>
        )}
      </div>

      {confirmLaterCount !== null && (
        <div className="ns-asst-diff-confirm">
          <span>
            该文件在此之后还有 <strong>{confirmLaterCount}</strong> 次修改，将按逆序一并撤回？
          </span>
          <div className="ns-asst-diff-confirm-actions">
            <button
              type="button"
              className="ns-btn ns-btn-compact ns-btn-danger"
              onClick={() => void handleConfirmBatchUndo()}
            >
              确认逆序撤回
            </button>
            <button
              type="button"
              className="ns-btn ns-btn-compact"
              onClick={() => setConfirmLaterCount(null)}
            >
              取消
            </button>
          </div>
        </div>
      )}

      {expanded && rows.length > 0 && (
        <div className="ns-asst-diff-body">
          {rows.map((row) => (
            <div key={row.key} className={`ns-asst-diff-line is-${row.type}`}>
              <span className="ns-asst-diff-gutter">
                {row.type === "add" ? "+" : row.type === "del" ? "-" : " "}
              </span>
              <span className="ns-asst-diff-text">
                {row.segments
                  ? row.segments.map((seg, idx) => (
                      <span key={idx} className={seg.changed ? "is-inline-changed" : ""}>
                        {seg.text}
                      </span>
                    ))
                  : row.text || "\u00A0"}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

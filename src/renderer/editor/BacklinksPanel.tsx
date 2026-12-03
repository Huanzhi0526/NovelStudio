import { useEffect, useState } from "react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  CaretDown,
  CaretRight,
  Crosshair,
  FileText,
  LinkSimple
} from "@phosphor-icons/react";
import type { BacklinkHit, BookNoteKind, OutgoingLinkHit } from "../../shared/types";

export interface BacklinksPanelProps {
  open: boolean;
  backlinks: ReadonlyArray<BacklinkHit>;
  outgoingLinks?: ReadonlyArray<OutgoingLinkHit>;
  isManuscript?: boolean;
  onToggle: () => void;
  onOpenNote: (relPath: string, splitRight: boolean) => void;
  onJumpToLine?: (lineNumber: number) => void;
}

type BidirectionalTab = "outgoing" | "incoming";

const KIND_LABELS: Record<BookNoteKind, string> = {
  character: "人物",
  setting: "设定",
  outline: "大纲",
  chapter: "正文",
  memory: "记忆",
  log: "日志",
  other: "笔记"
};

function resolveDefaultTab(
  isManuscript: boolean | undefined,
  outgoingCount: number,
  incomingCount: number
): BidirectionalTab {
  if (isManuscript === true) return "outgoing";
  if (isManuscript === false) return "incoming";
  return outgoingCount > 0 && incomingCount === 0 ? "outgoing" : "incoming";
}

function getKindPillClass(kind: BookNoteKind): string {
  if (kind === "character" || kind === "setting" || kind === "outline") {
    return `ns-kind-pill is-${kind}`;
  }
  return "ns-kind-pill";
}

export function BacklinksPanel({
  open,
  backlinks,
  outgoingLinks = [],
  isManuscript,
  onToggle,
  onOpenNote,
  onJumpToLine
}: BacklinksPanelProps) {
  const [activeTab, setActiveTab] = useState<BidirectionalTab>(() =>
    resolveDefaultTab(isManuscript, outgoingLinks.length, backlinks.length)
  );

  useEffect(() => {
    setActiveTab(resolveDefaultTab(isManuscript, outgoingLinks.length, backlinks.length));
  }, [isManuscript]);

  return (
    <section className="ns-backlinks-panel" aria-label="双链关联面板">
      <button type="button" className="ns-backlinks-header" onClick={onToggle}>
        {open ? <CaretDown size={13} /> : <CaretRight size={13} />}
        <LinkSimple size={13} />
        <span>双链关联</span>
        <span
          style={{
            marginLeft: "auto",
            display: "inline-flex",
            alignItems: "center",
            gap: "6px"
          }}
        >
          <span
            className="ns-count-badge"
            style={{
              marginLeft: 0,
              color: "var(--text-secondary)",
              fontVariantNumeric: "tabular-nums"
            }}
          >
            出链 {outgoingLinks.length}
          </span>
          <span
            className="ns-count-badge"
            style={{
              marginLeft: 0,
              color: "var(--text-secondary)",
              fontVariantNumeric: "tabular-nums"
            }}
          >
            入链 {backlinks.length}
          </span>
        </span>
      </button>

      {open && (
        <div className="ns-backlinks-body">
          <div
            role="tablist"
            aria-label="双链关联视图切换"
            style={{
              display: "flex",
              alignItems: "center",
              gap: "6px",
              marginBottom: "8px"
            }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "outgoing"}
              onClick={() => setActiveTab("outgoing")}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "5px",
                padding: "3px 9px",
                borderRadius: "var(--radius-sm)",
                border: `1px solid ${
                  activeTab === "outgoing" ? "var(--accent-primary)" : "var(--border-subtle)"
                }`,
                backgroundColor:
                  activeTab === "outgoing" ? "var(--accent-soft)" : "var(--bg-elevated)",
                color: activeTab === "outgoing" ? "var(--accent-text)" : "var(--text-secondary)",
                fontSize: "var(--fs-xs)",
                fontWeight: activeTab === "outgoing" ? 600 : 500,
                cursor: "pointer"
              }}
            >
              <ArrowUpRight size={12} />
              <span>出链 · 本章提及 ({outgoingLinks.length})</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "incoming"}
              onClick={() => setActiveTab("incoming")}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "5px",
                padding: "3px 9px",
                borderRadius: "var(--radius-sm)",
                border: `1px solid ${
                  activeTab === "incoming" ? "var(--accent-primary)" : "var(--border-subtle)"
                }`,
                backgroundColor:
                  activeTab === "incoming" ? "var(--accent-soft)" : "var(--bg-elevated)",
                color: activeTab === "incoming" ? "var(--accent-text)" : "var(--text-secondary)",
                fontSize: "var(--fs-xs)",
                fontWeight: activeTab === "incoming" ? 600 : 500,
                cursor: "pointer"
              }}
            >
              <ArrowDownLeft size={12} />
              <span>入链 · 被引用记录 ({backlinks.length})</span>
            </button>
          </div>

          {activeTab === "outgoing" ? (
            outgoingLinks.length === 0 ? (
              <div className="ns-backlinks-empty">
                当前文档暂未提及人物、设定或大纲词条。
              </div>
            ) : (
              <div className="ns-backlinks-list">
                {outgoingLinks.map((hit, idx) => (
                  <div
                    key={`${hit.targetRelPath}:${hit.lineNumber}:${idx}`}
                    className="ns-backlink-item"
                    style={{
                      display: "flex",
                      alignItems: "stretch",
                      padding: 0,
                      overflow: "hidden"
                    }}
                  >
                    <button
                      type="button"
                      onClick={(e) => onOpenNote(hit.targetRelPath, e.ctrlKey || e.metaKey)}
                      title={`${hit.targetBookRelPath} · 首次出现在第 ${hit.lineNumber} 行（Ctrl/Cmd+点击分屏打开）`}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        padding: "6px 8px",
                        border: "none",
                        background: "transparent",
                        textAlign: "left",
                        color: "inherit",
                        cursor: "pointer"
                      }}
                    >
                      <div className="ns-backlink-item-top">
                        <span className={getKindPillClass(hit.targetKind)}>
                          {KIND_LABELS[hit.targetKind]}
                        </span>
                        <span className="ns-backlink-title">{hit.targetTitle}</span>
                        {hit.term && hit.term !== hit.targetTitle && (
                          <span
                            style={{
                              fontSize: "var(--fs-2xs)",
                              color: "var(--text-muted)",
                              fontWeight: 400
                            }}
                          >
                            提及「{hit.term}」
                          </span>
                        )}
                        <span
                          style={{
                            fontSize: "var(--fs-2xs)",
                            color: hit.source === "auto" ? "var(--accent-text)" : "var(--text-muted)",
                            fontWeight: 500
                          }}
                        >
                          {hit.source === "auto" ? "首现" : "[[双链]]"}
                        </span>
                        <span className="ns-backlink-line">L{hit.lineNumber}</span>
                      </div>
                      <div className="ns-backlink-snippet">{hit.snippet}</div>
                    </button>

                    {onJumpToLine && (
                      <button
                        type="button"
                        onClick={() => onJumpToLine(hit.lineNumber)}
                        title={`定位到本文第 ${hit.lineNumber} 行`}
                        aria-label={`定位到本文第 ${hit.lineNumber} 行`}
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          width: "30px",
                          flexShrink: 0,
                          border: "none",
                          borderLeft: "1px solid var(--border-subtle)",
                          backgroundColor: "var(--bg-surface)",
                          color: "var(--text-secondary)",
                          cursor: "pointer"
                        }}
                      >
                        <Crosshair size={13} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )
          ) : backlinks.length === 0 ? (
            <div className="ns-backlinks-empty">
              当前笔记暂无其他文档提及或通过 [[双链]] 引用。
            </div>
          ) : (
            <div className="ns-backlinks-list">
              {backlinks.map((hit, idx) => (
                <button
                  key={`${hit.sourceRelPath}:${hit.lineNumber}:${idx}`}
                  type="button"
                  className="ns-backlink-item"
                  onClick={(e) => onOpenNote(hit.sourceRelPath, e.ctrlKey || e.metaKey)}
                  title={`${hit.sourceRelPath} 第 ${hit.lineNumber} 行（Ctrl/Cmd+点击分屏打开）`}
                >
                  <div className="ns-backlink-item-top">
                    <FileText size={12} />
                    <span className="ns-backlink-title">{hit.sourceTitle}</span>
                    <span
                      style={{
                        fontSize: "var(--fs-2xs)",
                        color: hit.source === "auto" ? "var(--accent-text)" : "var(--text-muted)",
                        fontWeight: 500
                      }}
                    >
                      {hit.source === "auto" ? "首现" : "[[双链]]"}
                    </span>
                    <span className="ns-backlink-line">L{hit.lineNumber}</span>
                  </div>
                  <div className="ns-backlink-snippet">{hit.snippet}</div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

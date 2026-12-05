import { useEffect, useState } from "react";
import { Books, CaretDown, CaretRight, MagnifyingGlass } from "@phosphor-icons/react";
import type { KbDocSummary } from "../../shared/types";
import type { ExpansionKbCardRef } from "./ExpansionModal";

export interface ExpansionKbSectionProps {
  open: boolean;
  bookRoot: string | null;
  sectionOpen: boolean;
  onToggleSection: () => void;
  selectedKbCards: ExpansionKbCardRef[];
  onToggleKbCard: (doc: KbDocSummary) => void;
  onRemoveKbCard: (docId: string) => void;
}

export function ExpansionKbSection({
  open,
  bookRoot,
  sectionOpen,
  onToggleSection,
  selectedKbCards,
  onToggleKbCard,
  onRemoveKbCard
}: ExpansionKbSectionProps) {
  const [kbQuery, setKbQuery] = useState("");
  const [kbNoteDocs, setKbNoteDocs] = useState<KbDocSummary[]>([]);
  const [kbLoading, setKbLoading] = useState(false);

  useEffect(() => {
    if (!open) setKbQuery("");
  }, [open]);

  useEffect(() => {
    if (!open || !sectionOpen || !window.novelApi) return;
    let alive = true;
    setKbLoading(true);
    const trimmed = kbQuery.trim();
    const run = async () => {
      if (trimmed) {
        const res = await window.novelApi!.kb.search({
          query: trimmed,
          bookKey: bookRoot,
          docKind: "note",
          limit: 20
        });
        if (!alive) return;
        setKbLoading(false);
        if (res.ok) {
          setKbNoteDocs(
            res.data.hits.map((h) => ({
              docId: h.docId,
              mountId: h.mountId,
              mountName: h.mountName,
              relPath: h.relPath,
              folderPath: "",
              title: h.title,
              format: h.format,
              docKind: h.docKind,
              charCount: 0,
              paragraphCount: h.paragraphEnd,
              tags: h.tags,
              aliases: [],
              headings: [],
              updatedAt: ""
            }))
          );
        }
      } else {
        const res = await window.novelApi!.kb.listTree({
          bookKey: bookRoot,
          docKind: "note",
          limit: 60
        });
        if (!alive) return;
        setKbLoading(false);
        if (res.ok) setKbNoteDocs(res.data.docs);
      }
    };
    const timer = setTimeout(() => void run(), trimmed ? 180 : 0);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [open, sectionOpen, kbQuery, bookRoot]);

  return (
    <div className="ns-field-block ns-kb-exp-section">
      <button
        type="button"
        className="ns-kb-exp-toggle"
        aria-expanded={sectionOpen}
        onClick={onToggleSection}
      >
        {sectionOpen ? <CaretDown size={13} /> : <CaretRight size={13} />}
        <Books size={13} style={{ color: "var(--accent-primary)" }} />
        <span>附加知识库写作技巧/文风卡（可选，最多 3 张）</span>
        {selectedKbCards.length > 0 && (
          <span className="ns-badge is-success" style={{ marginLeft: "auto" }}>
            已选 {selectedKbCards.length}/3
          </span>
        )}
      </button>

      {sectionOpen && (
        <div className="ns-material-picker-box">
          {selectedKbCards.length > 0 && (
            <div className="ns-materials-pills" style={{ marginBottom: 6 }}>
              {selectedKbCards.map((card) => (
                <button
                  key={card.docId}
                  type="button"
                  className="ns-material-pill is-selected"
                  onClick={() => onRemoveKbCard(card.docId)}
                  title="点击取消附加此知识库卡片"
                >
                  <span>✓</span>
                  <span className="ns-pill-kind">技巧卡</span>
                  <span>{card.title}</span>
                </button>
              ))}
            </div>
          )}

          <div className="ns-search-input-wrap">
            <MagnifyingGlass size={13} className="ns-search-icon" />
            <input
              type="text"
              className="ns-search-input"
              placeholder="检索已启用知识库中的技巧卡 / 文风卡…"
              value={kbQuery}
              onChange={(e) => setKbQuery(e.target.value)}
            />
          </div>

          <div className="ns-material-picker-list">
            {kbLoading ? (
              <span className="ns-word-stat">正在检索知识库卡片…</span>
            ) : kbNoteDocs.length === 0 ? (
              <span className="ns-word-stat">
                当前无匹配的技巧/文风卡片（请确认已在设置中挂载本地知识库文件夹）。
              </span>
            ) : (
              kbNoteDocs.map((doc) => {
                const checked = selectedKbCards.some((c) => c.docId === doc.docId);
                const disabled = !checked && selectedKbCards.length >= 3;
                return (
                  <button
                    key={doc.docId}
                    type="button"
                    disabled={disabled}
                    className={`ns-material-picker-item ${checked ? "is-selected" : ""}`}
                    onClick={() => onToggleKbCard(doc)}
                  >
                    <span className="ns-pill-kind">{checked ? "✓" : "+"}</span>
                    <span className="ns-ellipsis">{doc.title}</span>
                    <span className="ns-word-stat ns-ellipsis">
                      {doc.mountName}/{doc.relPath}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

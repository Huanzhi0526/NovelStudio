import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, BookOpen, Quote, X } from "lucide-react";
import type { ReferenceParagraphItem, ReferenceReadRangeResult } from "../../shared/types";
import { useAssistantDraftStore } from "../stores/assistant-draft-store";
import { useWorkspaceStore } from "../stores/workspace-store";

export function EvidenceReaderModal() {
  const target = useWorkspaceStore((s) => s.evidenceReaderTarget);
  const closeEvidenceReader = useWorkspaceStore((s) => s.closeEvidenceReader);
  const rightSidebarOpen = useWorkspaceStore((s) => s.rightSidebarOpen);
  const toggleRightSidebar = useWorkspaceStore((s) => s.toggleRightSidebar);
  const flashStatus = useWorkspaceStore((s) => s.flashStatus);
  const addAttachment = useAssistantDraftStore((s) => s.addAttachment);

  const [data, setData] = useState<ReferenceReadRangeResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingEdge, setLoadingEdge] = useState<"before" | "after" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedOrdinals, setSelectedOrdinals] = useState<Set<number>>(new Set());

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const targetParaRef = useRef<HTMLDivElement | null>(null);
  const readyForAutoScrollRef = useRef(false);

  useEffect(() => {
    readyForAutoScrollRef.current = false;
    if (!target) {
      setData(null);
      setError(null);
      setSelectedOrdinals(new Set());
      return;
    }
    const api = window.novelApi;
    if (!api) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSelectedOrdinals(new Set());

    void api.reference
      .readRange({
        workId: target.workId,
        volumeId: target.volumeId,
        source: target.source,
        startOrdinal: target.startOrdinal,
        endOrdinal: target.endOrdinal,
        beforeCount: 8,
        afterCount: 12
      })
      .then((res) => {
        if (cancelled) return;
        setLoading(false);
        if (!res.ok) {
          setError(res.error);
          return;
        }
        setData(res.data);
        setTimeout(() => {
          if (cancelled) return;
          targetParaRef.current?.scrollIntoView({ block: "center" });
          requestAnimationFrame(() => {
            readyForAutoScrollRef.current = true;
          });
        }, 20);
      });

    return () => {
      cancelled = true;
    };
  }, [target]);

  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeEvidenceReader();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [target, closeEvidenceReader]);

  const loadMoreBefore = useCallback(async () => {
    const api = window.novelApi;
    if (!api || !data || !data.hasMoreBefore || loadingEdge) return;
    setLoadingEdge("before");
    const el = scrollRef.current;
    const prevHeight = el?.scrollHeight ?? 0;
    const prevTop = el?.scrollTop ?? 0;

    const nextStart = Math.max(1, data.startOrdinal - 15);
    const nextEnd = data.startOrdinal - 1;
    const res = await api.reference.readRange({
      workId: data.workId,
      volumeId: data.volumeId,
      source: data.source,
      startOrdinal: nextStart,
      endOrdinal: nextEnd,
      beforeCount: 0,
      afterCount: 0
    });
    setLoadingEdge(null);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setData((cur) => {
      if (!cur) return res.data;
      const existingSet = new Set(cur.paragraphs.map((p) => p.ordinal));
      const prepended = res.data.paragraphs.filter((p) => !existingSet.has(p.ordinal));
      return {
        ...cur,
        paragraphs: [...prepended, ...cur.paragraphs],
        startOrdinal: Math.min(cur.startOrdinal, res.data.startOrdinal),
        hasMoreBefore: res.data.hasMoreBefore
      };
    });
    requestAnimationFrame(() => {
      if (el) {
        const delta = el.scrollHeight - prevHeight;
        el.scrollTop = prevTop + delta;
      }
    });
  }, [data, loadingEdge]);

  const loadMoreAfter = useCallback(async () => {
    const api = window.novelApi;
    if (!api || !data || !data.hasMoreAfter || loadingEdge) return;
    setLoadingEdge("after");
    const nextStart = data.endOrdinal + 1;
    const nextEnd = Math.min(data.totalParagraphs, data.endOrdinal + 15);
    const res = await api.reference.readRange({
      workId: data.workId,
      volumeId: data.volumeId,
      source: data.source,
      startOrdinal: nextStart,
      endOrdinal: nextEnd,
      beforeCount: 0,
      afterCount: 0
    });
    setLoadingEdge(null);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setData((cur) => {
      if (!cur) return res.data;
      const existingSet = new Set(cur.paragraphs.map((p) => p.ordinal));
      const appended = res.data.paragraphs.filter((p) => !existingSet.has(p.ordinal));
      return {
        ...cur,
        paragraphs: [...cur.paragraphs, ...appended],
        endOrdinal: Math.max(cur.endOrdinal, res.data.endOrdinal),
        hasMoreAfter: res.data.hasMoreAfter
      };
    });
  }, [data, loadingEdge]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el || !data || loadingEdge || !readyForAutoScrollRef.current) return;
    if (el.scrollTop < 48 && data.hasMoreBefore) {
      void loadMoreBefore();
    } else if (el.scrollHeight - el.scrollTop - el.clientHeight < 48 && data.hasMoreAfter) {
      void loadMoreAfter();
    }
  };

  const toggleParagraphSelection = (ordinal: number) => {
    setSelectedOrdinals((prev) => {
      const next = new Set(prev);
      if (next.has(ordinal)) next.delete(ordinal);
      else next.add(ordinal);
      return next;
    });
  };

  const quotedParagraphs = useMemo<ReferenceParagraphItem[]>(() => {
    if (!data || !target) return [];
    if (selectedOrdinals.size > 0) {
      return data.paragraphs.filter((p) => selectedOrdinals.has(p.ordinal));
    }
    const targetOnly = data.paragraphs.filter(
      (p) => p.ordinal >= target.startOrdinal && p.ordinal <= target.endOrdinal
    );
    return targetOnly.length > 0 ? targetOnly : data.paragraphs.slice(0, 6);
  }, [data, selectedOrdinals, target]);

  const handleQuoteToAssistant = () => {
    if (!data || quotedParagraphs.length === 0) return;
    const startLine = quotedParagraphs[0].ordinal;
    const endLine = quotedParagraphs[quotedParagraphs.length - 1].ordinal;
    const text = quotedParagraphs.map((p) => p.text).join("\n");
    const relPath = `参考书架/${data.workTitle} · ${data.volumeTitle}`;
    addAttachment({ relPath, startLine, endLine, text });
    if (!rightSidebarOpen) toggleRightSidebar();
    flashStatus(`已引用《${data.workTitle}》#L${startLine}-${endLine} 到创作助手`);
    closeEvidenceReader();
  };

  if (!target) return null;

  return (
    <div
      className="ns-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="参考书架证据精读"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeEvidenceReader();
      }}
    >
      <div className="ns-evidence-modal">
        <div className="ns-settings-modal-header">
          <div className="ns-modal-title-row">
            <BookOpen size={16} style={{ color: "var(--accent-primary)" }} />
            <span>
              《{data?.workTitle ?? target.workTitle ?? "参考书架"}》
              {data?.volumeTitle ? ` · ${data.volumeTitle}` : ""}
            </span>
            {target.chapterTitle && <span className="ns-badge">{target.chapterTitle}</span>}
          </div>
          <button
            type="button"
            className="ns-icon-btn"
            onClick={closeEvidenceReader}
            aria-label="关闭证据精读"
          >
            <X size={15} />
          </button>
        </div>

        <div ref={scrollRef} className="ns-evidence-body" onScroll={handleScroll}>
          {loading && <div className="ns-evidence-state">正在读取参考原文…</div>}
          {error && <div className="ns-ref-banner is-error">{error}</div>}

          {data && (
            <>
              {data.hasMoreBefore && (
                <div className="ns-evidence-edge-bar">
                  <button
                    type="button"
                    className="ns-btn ns-btn-compact"
                    disabled={loadingEdge === "before"}
                    onClick={() => void loadMoreBefore()}
                  >
                    <ArrowUp size={12} />
                    <span>{loadingEdge === "before" ? "加载前文中…" : "加载前文"}</span>
                  </button>
                </div>
              )}

              <div className="ns-evidence-paras">
                {data.paragraphs.map((para, idx) => {
                  const prevChap = idx > 0 ? data.paragraphs[idx - 1].chapterTitle : "";
                  const showChap = Boolean(para.chapterTitle && para.chapterTitle !== prevChap);
                  const isTarget =
                    para.ordinal >= target.startOrdinal && para.ordinal <= target.endOrdinal;
                  const isSelected = selectedOrdinals.has(para.ordinal);
                  const isFirstTarget = para.ordinal === target.startOrdinal;

                  return (
                    <div key={para.ordinal}>
                      {showChap && <div className="ns-evidence-chap-title">{para.chapterTitle}</div>}
                      <div
                        ref={isFirstTarget ? targetParaRef : undefined}
                        className={`ns-evidence-para ${isTarget ? "is-target" : ""} ${isSelected ? "is-selected" : ""}`}
                        onClick={() => toggleParagraphSelection(para.ordinal)}
                        title="点击可选中或取消选中该段用于引用"
                      >
                        <span className="ns-evidence-ord">#{para.ordinal}</span>
                        <span className="ns-evidence-text">{para.text}</span>
                      </div>
                    </div>
                  );
                })}
              </div>

              {data.hasMoreAfter && (
                <div className="ns-evidence-edge-bar">
                  <button
                    type="button"
                    className="ns-btn ns-btn-compact"
                    disabled={loadingEdge === "after"}
                    onClick={() => void loadMoreAfter()}
                  >
                    <ArrowDown size={12} />
                    <span>{loadingEdge === "after" ? "加载后文中…" : "加载后文"}</span>
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        <div className="ns-evidence-footer">
          <span className="ns-muted-text">
            {selectedOrdinals.size > 0
              ? `已手动选中 ${selectedOrdinals.size} 段（点击段落可增减选区）`
              : `默认引用高亮命中段落（#${target.startOrdinal}-${target.endOrdinal}），点击段落可自由调整`}
          </span>
          <div style={{ display: "inline-flex", gap: 8 }}>
            <button type="button" className="ns-btn ns-btn-compact" onClick={closeEvidenceReader}>
              <span>关闭</span>
            </button>
            <button
              type="button"
              className="ns-btn ns-btn-compact ns-btn-primary"
              disabled={!data || quotedParagraphs.length === 0}
              onClick={handleQuoteToAssistant}
            >
              <Quote size={12} />
              <span>引用到对话</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

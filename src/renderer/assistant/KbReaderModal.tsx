import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Check,
  Copy,
  Quotes
} from "@phosphor-icons/react";
import type {
  KbParagraphItem,
  KbReadDocResult,
  KbReadRangeResult
} from "../../shared/types";
import { ModalShell } from "../layout/ModalShell";
import { useAssistantDraftStore } from "../stores/assistant-draft-store";
import { useWorkspaceStore } from "../stores/workspace-store";

export function KbReaderModal() {
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const target = useWorkspaceStore((s) => s.kbReaderTarget);
  const closeKbReader = useWorkspaceStore((s) => s.closeKbReader);
  const rightSidebarOpen = useWorkspaceStore((s) => s.rightSidebarOpen);
  const toggleRightSidebar = useWorkspaceStore((s) => s.toggleRightSidebar);
  const flashStatus = useWorkspaceStore((s) => s.flashStatus);
  const addAttachment = useAssistantDraftStore((s) => s.addAttachment);

  const activeBook = snapshot?.books.find((b) => b.id === activeBookId) ?? snapshot?.books[0] ?? null;
  const bookKey = activeBook?.bookRoot ?? null;

  const [docData, setDocData] = useState<KbReadDocResult | null>(null);
  const [rangeData, setRangeData] = useState<KbReadRangeResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingEdge, setLoadingEdge] = useState<"before" | "after" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedOrdinals, setSelectedOrdinals] = useState<Set<number>>(new Set());
  const [copied, setCopied] = useState(false);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const targetParaRef = useRef<HTMLDivElement | null>(null);
  const readyForAutoScrollRef = useRef(false);
  const targetGenRef = useRef(0);

  useEffect(() => {
    targetGenRef.current += 1;
    readyForAutoScrollRef.current = false;
    setCopied(false);
    setLoadingEdge(null);
    if (!target) {
      setDocData(null);
      setRangeData(null);
      setError(null);
      setSelectedOrdinals(new Set());
      return;
    }

    const api = window.novelApi;
    if (!api) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setDocData(null);
    setRangeData(null);
    setSelectedOrdinals(new Set());

    const load = async () => {
      if (target.docKind === "long_work") {
        const startIdx = Math.max(1, target.startOrdinal ?? 1);
        const endIdx = Math.max(startIdx, target.endOrdinal ?? startIdx + 14);
        const res = await api.kb.readRange({
          docId: target.docId,
          bookKey,
          startIdx,
          endIdx,
          beforeCount: 6,
          afterCount: 12
        });
        if (cancelled) return;
        setLoading(false);
        if (!res.ok) {
          setError(res.error);
          return;
        }
        setRangeData(res.data);
        setTimeout(() => {
          if (cancelled) return;
          targetParaRef.current?.scrollIntoView({ block: "center" });
          requestAnimationFrame(() => {
            readyForAutoScrollRef.current = true;
          });
        }, 20);
        return;
      }

      const docRes = await api.kb.readDoc(target.docId, bookKey);
      if (cancelled) return;
      if (!docRes.ok) {
        setLoading(false);
        setError(docRes.error);
        return;
      }
      if (docRes.data.docKind === "long_work") {
        const startIdx = Math.max(1, target.startOrdinal ?? 1);
        const endIdx = Math.max(startIdx, target.endOrdinal ?? startIdx + 14);
        const rangeRes = await api.kb.readRange({
          docId: target.docId,
          bookKey,
          startIdx,
          endIdx,
          beforeCount: 6,
          afterCount: 12
        });
        if (cancelled) return;
        setLoading(false);
        if (!rangeRes.ok) {
          setDocData(docRes.data);
          return;
        }
        setRangeData(rangeRes.data);
        return;
      }
      setLoading(false);
      setDocData(docRes.data);
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [bookKey, target]);

  const loadMoreBefore = useCallback(async () => {
    const api = window.novelApi;
    if (!api || !rangeData || !rangeData.hasMoreBefore || loadingEdge) return;
    const gen = targetGenRef.current;
    setLoadingEdge("before");
    const el = scrollRef.current;
    const prevHeight = el?.scrollHeight ?? 0;
    const prevTop = el?.scrollTop ?? 0;

    const nextStart = Math.max(1, rangeData.startOrdinal - 18);
    const nextEnd = rangeData.startOrdinal - 1;
    const res = await api.kb.readRange({
      docId: rangeData.docId,
      bookKey,
      startIdx: nextStart,
      endIdx: nextEnd,
      beforeCount: 0,
      afterCount: 0
    });
    if (gen !== targetGenRef.current) return;
    setLoadingEdge(null);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setRangeData((cur) => {
      if (!cur || cur.docId !== res.data.docId) return cur;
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
      if (el && gen === targetGenRef.current) {
        const delta = el.scrollHeight - prevHeight;
        el.scrollTop = prevTop + delta;
      }
    });
  }, [bookKey, loadingEdge, rangeData]);

  const loadMoreAfter = useCallback(async () => {
    const api = window.novelApi;
    if (!api || !rangeData || !rangeData.hasMoreAfter || loadingEdge) return;
    const gen = targetGenRef.current;
    setLoadingEdge("after");
    const nextStart = rangeData.endOrdinal + 1;
    const nextEnd = Math.min(rangeData.totalParagraphs, rangeData.endOrdinal + 18);
    const res = await api.kb.readRange({
      docId: rangeData.docId,
      bookKey,
      startIdx: nextStart,
      endIdx: nextEnd,
      beforeCount: 0,
      afterCount: 0
    });
    if (gen !== targetGenRef.current) return;
    setLoadingEdge(null);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setRangeData((cur) => {
      if (!cur || cur.docId !== res.data.docId) return cur;
      const existingSet = new Set(cur.paragraphs.map((p) => p.ordinal));
      const appended = res.data.paragraphs.filter((p) => !existingSet.has(p.ordinal));
      return {
        ...cur,
        paragraphs: [...cur.paragraphs, ...appended],
        endOrdinal: Math.max(cur.endOrdinal, res.data.endOrdinal),
        hasMoreAfter: res.data.hasMoreAfter
      };
    });
  }, [bookKey, loadingEdge, rangeData]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el || !rangeData || loadingEdge || !readyForAutoScrollRef.current) return;
    if (el.scrollTop < 48 && rangeData.hasMoreBefore) {
      void loadMoreBefore();
    } else if (el.scrollHeight - el.scrollTop - el.clientHeight < 48 && rangeData.hasMoreAfter) {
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

  const quotedParagraphs = useMemo<KbParagraphItem[]>(() => {
    if (!rangeData || !target) return [];
    if (selectedOrdinals.size > 0) {
      return rangeData.paragraphs.filter((p) => selectedOrdinals.has(p.ordinal));
    }
    const s = target.startOrdinal ?? rangeData.startOrdinal;
    const e = target.endOrdinal ?? Math.min(rangeData.endOrdinal, s + 8);
    const matched = rangeData.paragraphs.filter((p) => p.ordinal >= s && p.ordinal <= e);
    return matched.length > 0 ? matched : rangeData.paragraphs.slice(0, 8);
  }, [rangeData, selectedOrdinals, target]);

  const buildExcerptPayload = (): {
    relPath: string;
    startLine: number;
    endLine: number;
    text: string;
    displayTitle: string;
  } | null => {
    if (docData) {
      return {
        relPath: `知识库/${docData.mountName}/${docData.relPath}`,
        startLine: 1,
        endLine: Math.max(1, docData.paragraphCount),
        text: docData.content.slice(0, 4000),
        displayTitle: docData.title
      };
    }
    if (rangeData && quotedParagraphs.length > 0) {
      const startLine = quotedParagraphs[0].ordinal;
      const endLine = quotedParagraphs[quotedParagraphs.length - 1].ordinal;
      return {
        relPath: `知识库/${rangeData.mountName}/${rangeData.relPath}`,
        startLine,
        endLine,
        text: quotedParagraphs.map((p) => p.text).join("\n"),
        displayTitle: rangeData.title
      };
    }
    return null;
  };

  const handleCopyExcerpt = async () => {
    const payload = buildExcerptPayload();
    if (!payload) return;
    const formatted = `【来源：${payload.relPath}（${payload.displayTitle}）】\n${
      docData ? docData.content : payload.text
    }`;
    try {
      await navigator.clipboard.writeText(formatted);
      setCopied(true);
      flashStatus(`已复制《${payload.displayTitle}》摘录到剪贴板`);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      flashStatus("剪贴板写入失败");
    }
  };

  const handleQuoteToAssistant = () => {
    const payload = buildExcerptPayload();
    if (!payload) return;
    addAttachment({
      relPath: payload.relPath,
      startLine: payload.startLine,
      endLine: payload.endLine,
      text: payload.text
    });
    if (!rightSidebarOpen) toggleRightSidebar();
    flashStatus(`已引用《${payload.displayTitle}》到创作助手`);
    closeKbReader();
  };

  if (!target) return null;

  const title = docData?.title ?? rangeData?.title ?? target.title ?? "本地知识库精读";
  const mountName = docData?.mountName ?? rangeData?.mountName ?? target.mountName ?? "";
  const relPath = docData?.relPath ?? rangeData?.relPath ?? target.relPath ?? "";
  const docKind = docData?.docKind ?? rangeData?.docKind ?? target.docKind;

  return (
    <ModalShell
      open={Boolean(target)}
      onClose={closeKbReader}
      title={title}
      subtitle={mountName ? `${mountName} / ${relPath}` : relPath}
      icon={<BookOpen size={16} style={{ color: "var(--accent-primary)" }} />}
      headerExtra={
        docKind ? (
          <span className={`ns-badge ${docKind === "note" ? "is-success" : ""}`}>
            {docKind === "note" ? "技巧/卡片" : "长篇原著"}
          </span>
        ) : undefined
      }
      size="lg"
      bodyClassName="ns-settings-dialog-body"
      footer={
        <div className="ns-evidence-footer">
          <span className="ns-muted-text">
            {docData
              ? `只读精读 · 共 ${docData.charCount.toLocaleString("zh-CN")} 字`
              : rangeData
                ? selectedOrdinals.size > 0
                  ? `已选中 ${selectedOrdinals.size} 段（点击段落可增减选区）`
                  : `长篇分页精读（#${rangeData.startOrdinal}-${rangeData.endOrdinal} / 共 ${rangeData.totalParagraphs} 段）`
                : "只读知识库"}
          </span>
          <div style={{ display: "inline-flex", gap: 8 }}>
            <button type="button" className="ns-btn ns-btn-compact" onClick={closeKbReader}>
              <span>关闭</span>
            </button>
            <button
              type="button"
              className="ns-btn ns-btn-compact"
              disabled={!docData && quotedParagraphs.length === 0}
              onClick={() => void handleCopyExcerpt()}
            >
              {copied ? <Check size={12} /> : <Copy size={12} />}
              <span>{copied ? "已复制" : "一键复制摘录"}</span>
            </button>
            <button
              type="button"
              data-autofocus="true"
              className="ns-btn ns-btn-compact ns-btn-primary"
              disabled={!docData && quotedParagraphs.length === 0}
              onClick={handleQuoteToAssistant}
            >
              <Quotes size={12} />
              <span>引用到助手</span>
            </button>
          </div>
        </div>
      }
    >
      <div ref={scrollRef} className="ns-evidence-body" onScroll={handleScroll}>
        {loading && <div className="ns-evidence-state">正在读取本地知识库文档…</div>}
        {error && <div className="ns-ref-banner is-error">{error}</div>}

        {docData && (
          <div className="ns-kb-reader-note">
            {(docData.tags.length > 0 || docData.headings.length > 0) && (
              <div className="ns-kb-reader-meta">
                {docData.tags.map((tag) => (
                  <span key={tag} className="ns-badge">
                    #{tag}
                  </span>
                ))}
                {docData.headings.length > 0 && (
                  <span className="ns-muted-text">
                    目录：{docData.headings.slice(0, 6).join(" · ")}
                    {docData.headings.length > 6 ? " …" : ""}
                  </span>
                )}
              </div>
            )}
            <div className="ns-kb-reader-content">{docData.content}</div>
          </div>
        )}

        {rangeData && (
          <>
            {rangeData.hasMoreBefore && (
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
              {rangeData.paragraphs.map((para, idx) => {
                const prevChap = idx > 0 ? rangeData.paragraphs[idx - 1].chapterTitle : "";
                const showChap = Boolean(para.chapterTitle && para.chapterTitle !== prevChap);
                const startTarget = target.startOrdinal ?? -1;
                const endTarget = target.endOrdinal ?? startTarget;
                const isTarget =
                  startTarget > 0 && para.ordinal >= startTarget && para.ordinal <= endTarget;
                const isSelected = selectedOrdinals.has(para.ordinal);
                const isFirstTarget = startTarget > 0 && para.ordinal === startTarget;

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

            {rangeData.hasMoreAfter && (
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
    </ModalShell>
  );
}

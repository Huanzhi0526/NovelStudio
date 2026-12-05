import { BookOpenText, Books, Check, Copy, FolderPlus, Quotes } from "@phosphor-icons/react";
import type { KbDocKind, KbDocSummary, KbSearchHit } from "../../shared/types";
import { PathToken } from "../components/ui";
import type { KbReaderTarget } from "../stores/workspace-state-types";

export interface KbListItem {
  id: string;
  docId: string;
  mountId: string;
  mountName: string;
  relPath: string;
  title: string;
  format: string;
  docKind: KbDocKind;
  paragraphStart: number;
  paragraphEnd: number;
  snippet: string;
  chapterTitle?: string;
  tags: string[];
  charCount?: number;
}

export function buildKbListItems(
  query: string,
  hits: readonly KbSearchHit[],
  docs: readonly KbDocSummary[]
): KbListItem[] {
  if (query.trim()) {
    return hits.map((h) => ({
      id: h.hitId,
      docId: h.docId,
      mountId: h.mountId,
      mountName: h.mountName,
      relPath: h.relPath,
      title: h.title,
      format: h.format,
      docKind: h.docKind,
      paragraphStart: h.paragraphStart,
      paragraphEnd: h.paragraphEnd,
      snippet: h.snippet,
      chapterTitle: h.chapterTitle,
      tags: h.tags
    }));
  }
  return docs.map((d) => ({
    id: d.docId,
    docId: d.docId,
    mountId: d.mountId,
    mountName: d.mountName,
    relPath: d.relPath,
    title: d.title,
    format: d.format,
    docKind: d.docKind,
    paragraphStart: 1,
    paragraphEnd: Math.max(1, Math.min(d.paragraphCount, 12)),
    snippet:
      d.headings.length > 0
        ? `目录：${d.headings.slice(0, 4).join(" · ")}`
        : `${d.charCount.toLocaleString("zh-CN")} 字 · ${d.paragraphCount} 段`,
    tags: d.tags,
    charCount: d.charCount
  }));
}

export async function resolveKbExcerptText(
  item: KbListItem,
  bookKey: string | null
): Promise<{ text: string; startLine: number; endLine: number }> {
  const api = window.novelApi;
  if (!api) return { text: item.snippet, startLine: item.paragraphStart, endLine: item.paragraphEnd };
  if (item.docKind === "note") {
    const res = await api.kb.readDoc(item.docId, bookKey);
    if (res.ok && res.data.content) {
      return {
        text: res.data.content.slice(0, 4000),
        startLine: 1,
        endLine: Math.max(1, res.data.paragraphCount)
      };
    }
  } else {
    const res = await api.kb.readRange({
      docId: item.docId,
      bookKey,
      startIdx: item.paragraphStart,
      endIdx: item.paragraphEnd,
      beforeCount: 0,
      afterCount: 0
    });
    if (res.ok && res.data.paragraphs.length > 0) {
      return {
        text: res.data.paragraphs.map((p) => p.text).join("\n"),
        startLine: res.data.startOrdinal,
        endLine: res.data.endOrdinal
      };
    }
  }
  return { text: item.snippet, startLine: item.paragraphStart, endLine: item.paragraphEnd };
}

export interface SidebarKbCardListProps {
  activeMountCount: number;
  totalPoolMountCount: number;
  loading: boolean;
  query: string;
  searchMessage: string | null;
  items: KbListItem[];
  copiedId: string | null;
  onPickMount: () => void;
  onOpenMountPool: () => void;
  onOpenReader: (target: KbReaderTarget) => void;
  onCopyItem: (item: KbListItem) => void;
  onQuoteItem: (item: KbListItem) => void;
}

export function SidebarKbCardList({
  activeMountCount,
  totalPoolMountCount,
  loading,
  query,
  searchMessage,
  items,
  copiedId,
  onPickMount,
  onOpenMountPool,
  onOpenReader,
  onCopyItem,
  onQuoteItem
}: SidebarKbCardListProps) {
  if (activeMountCount === 0) {
    return (
      <div className="ns-kb-empty-state">
        <Books size={24} className="ns-kb-empty-icon" />
        <div className="ns-kb-empty-title">尚未启用参考书架</div>
        <p className="ns-muted-text">
          拖入或挂载本地参考书、写作技巧或设定资料文件夹（支持 .md / .txt / .epub / .docx / .canvas），绝不改动原文件夹。
        </p>
        <div className="ns-kb-empty-actions">
          <button
            type="button"
            className="ns-btn ns-btn-compact ns-btn-primary"
            onClick={onPickMount}
          >
            <FolderPlus size={13} />
            <span>挂载本地参考书/资料文件夹</span>
          </button>
          {totalPoolMountCount > 0 && (
            <button type="button" className="ns-btn ns-btn-compact" onClick={onOpenMountPool}>
              <Books size={13} />
              <span>从已有资源池勾选 ({totalPoolMountCount})</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  if (loading && items.length === 0) {
    return <div className="ns-sidebar-empty">正在检索参考书架…</div>;
  }

  if (items.length === 0) {
    return (
      <div className="ns-sidebar-empty">
        {searchMessage ?? (query.trim() ? "未找到匹配的资料" : "当前筛选条件下暂无资料")}
      </div>
    );
  }

  return (
    <div className="ns-kb-card-list">
      {items.map((item) => (
        <div key={item.id} className="ns-kb-card">
          <div className="ns-kb-card-head">
            <span className="ns-kb-card-title ns-ellipsis" title={item.title}>
              {item.title}
            </span>
            <span className={`ns-badge ${item.docKind === "note" ? "is-success" : ""}`}>
              {item.docKind === "note" ? "技巧/卡片" : "长篇原著"}
            </span>
          </div>

          <div
            className="ns-kb-card-source ns-ellipsis"
            title={`${item.mountName}/${item.relPath}`}
          >
            <PathToken>
              {item.mountName}/{item.relPath}
            </PathToken>
            {item.chapterTitle && <span> · {item.chapterTitle}</span>}
          </div>

          {item.snippet && <div className="ns-kb-card-snippet">{item.snippet}</div>}

          <div className="ns-kb-card-actions">
            <button
              type="button"
              className="ns-btn ns-btn-compact"
              onClick={() =>
                onOpenReader({
                  docId: item.docId,
                  title: item.title,
                  mountName: item.mountName,
                  relPath: item.relPath,
                  docKind: item.docKind,
                  startOrdinal: item.paragraphStart,
                  endOrdinal: item.paragraphEnd
                })
              }
            >
              <BookOpenText size={12} />
              <span>打开精读</span>
            </button>
            <button
              type="button"
              className="ns-btn ns-btn-compact"
              onClick={() => onCopyItem(item)}
            >
              {copiedId === item.id ? <Check size={12} /> : <Copy size={12} />}
              <span>{copiedId === item.id ? "已复制" : "复制摘录"}</span>
            </button>
            <button
              type="button"
              className="ns-btn ns-btn-compact"
              onClick={() => onQuoteItem(item)}
            >
              <Quotes size={12} />
              <span>引用到助手</span>
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

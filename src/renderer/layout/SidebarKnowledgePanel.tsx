import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Check,
  Copy,
  FolderPlus,
  Library,
  Quote,
  RefreshCw,
  Search,
  Settings2,
  X
} from "lucide-react";
import type {
  KbDocKind,
  KbDocSummary,
  KbSearchHit,
  KbTreeResult
} from "../../shared/types";
import { useAssistantDraftStore } from "../stores/assistant-draft-store";
import { useSettingsStore } from "../stores/settings-store";
import { useWorkspaceStore } from "../stores/workspace-store";

interface KbListItem {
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

export function SidebarKnowledgePanel() {
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const openKbReader = useWorkspaceStore((s) => s.openKbReader);
  const rightSidebarOpen = useWorkspaceStore((s) => s.rightSidebarOpen);
  const toggleRightSidebar = useWorkspaceStore((s) => s.toggleRightSidebar);
  const flashStatus = useWorkspaceStore((s) => s.flashStatus);
  const openSettingsModal = useSettingsStore((s) => s.openModal);
  const addAttachment = useAssistantDraftStore((s) => s.addAttachment);

  const activeBook = snapshot?.books.find((b) => b.id === activeBookId) ?? snapshot?.books[0] ?? null;
  const bookKey = activeBook?.bookRoot ?? null;

  const [tree, setTree] = useState<KbTreeResult | null>(null);
  const [query, setQuery] = useState("");
  const [selectedMountId, setSelectedMountId] = useState<string>("");
  const [selectedFolder, setSelectedFolder] = useState<string>("");
  const [docKindFilter, setDocKindFilter] = useState<"" | KbDocKind>("");
  const [hits, setHits] = useState<KbSearchHit[]>([]);
  const [searchMessage, setSearchMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const treeReqIdRef = useRef(0);
  const searchReqIdRef = useRef(0);

  useEffect(() => {
    setSelectedMountId("");
    setSelectedFolder("");
  }, [bookKey]);

  const loadTree = useCallback(async () => {
    const api = window.novelApi;
    if (!api) return;
    const reqId = ++treeReqIdRef.current;
    setLoading(true);
    const res = await api.kb.listTree({
      bookKey,
      mountId: selectedMountId || undefined,
      folderPrefix: selectedFolder || undefined,
      docKind: docKindFilter || undefined,
      limit: 200
    });
    if (reqId !== treeReqIdRef.current) return;
    setLoading(false);
    if (res.ok) {
      setTree(res.data);
      if (
        selectedMountId &&
        !res.data.mounts.some((m) => m.id === selectedMountId && m.effectiveEnabled)
      ) {
        setSelectedMountId("");
        setSelectedFolder("");
      }
    }
  }, [bookKey, docKindFilter, selectedFolder, selectedMountId]);

  useEffect(() => {
    void loadTree();
  }, [loadTree]);

  useEffect(() => {
    const api = window.novelApi;
    if (!api) return;
    return api.onKbSyncProgress((ev) => {
      if (ev.phase === "done" || ev.phase === "error") {
        setSyncing(false);
        void loadTree();
      } else {
        setSyncing(true);
      }
    });
  }, [loadTree]);

  const runSearch = useCallback(
    async (rawQuery: string) => {
      const api = window.novelApi;
      const trimmed = rawQuery.trim();
      const reqId = ++searchReqIdRef.current;
      if (!api || !trimmed) {
        setHits([]);
        setSearchMessage(null);
        return;
      }
      setLoading(true);
      const res = await api.kb.search({
        query: trimmed,
        bookKey,
        mountId: selectedMountId || undefined,
        folderPrefix: selectedFolder || undefined,
        docKind: docKindFilter || undefined,
        limit: 24
      });
      if (reqId !== searchReqIdRef.current) return;
      setLoading(false);
      if (res.ok) {
        setHits(res.data.hits);
        setSearchMessage(res.data.message ?? null);
      } else {
        setSearchMessage(res.error);
      }
    },
    [bookKey, docKindFilter, selectedFolder, selectedMountId]
  );

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setHits([]);
      setSearchMessage(null);
      return;
    }
    const timer = setTimeout(() => {
      void runSearch(trimmed);
    }, 220);
    return () => clearTimeout(timer);
  }, [query, runSearch]);

  const handleSyncAll = async () => {
    const api = window.novelApi;
    if (!api) return;
    setSyncing(true);
    const res = await api.kb.syncAll(bookKey);
    setSyncing(false);
    if (res.ok) {
      await loadTree();
      if (query.trim()) {
        await runSearch(query);
      }
      flashStatus(`本地知识库同步完成（共 ${res.data.totalDocs} 份资料）`);
    } else {
      flashStatus(`同步失败：${res.error}`);
    }
  };

  const handlePickMount = async () => {
    const api = window.novelApi;
    if (!api) return;
    const res = await api.kb.pickAndAddMount({ bookKey });
    if (res.ok && !res.data.canceled) {
      await loadTree();
      flashStatus(`已挂载知识库「${res.data.mount?.name ?? ""}」`);
    }
  };

  const folderOptions = useMemo(() => {
    const all = tree?.folders ?? [];
    const filtered = selectedMountId ? all.filter((f) => f.mountId === selectedMountId) : all;
    return filtered.filter((f) => f.folderPath !== "");
  }, [selectedMountId, tree?.folders]);

  const activeMounts = useMemo(
    () => (tree?.mounts ?? []).filter((m) => m.effectiveEnabled),
    [tree?.mounts]
  );

  const items = useMemo<KbListItem[]>(() => {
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
    return (tree?.docs ?? []).map((d: KbDocSummary) => ({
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
      snippet: d.headings.length > 0 ? `目录：${d.headings.slice(0, 4).join(" · ")}` : `${d.charCount.toLocaleString("zh-CN")} 字 · ${d.paragraphCount} 段`,
      tags: d.tags,
      charCount: d.charCount
    }));
  }, [hits, query, tree?.docs]);

  const resolveExcerptText = async (item: KbListItem): Promise<{ text: string; startLine: number; endLine: number }> => {
    const api = window.novelApi;
    if (!api) {
      return { text: item.snippet, startLine: item.paragraphStart, endLine: item.paragraphEnd };
    }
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
  };

  const handleCopyItem = async (item: KbListItem) => {
    const resolved = await resolveExcerptText(item);
    const payload = `【来源：${item.mountName} / ${item.relPath} · ${item.title}】\n${resolved.text}`;
    try {
      await navigator.clipboard.writeText(payload);
      setCopiedId(item.id);
      flashStatus(`已复制《${item.title}》摘录`);
      setTimeout(() => setCopiedId((cur) => (cur === item.id ? null : cur)), 1800);
    } catch {
      flashStatus("剪贴板写入失败");
    }
  };

  const handleQuoteItem = async (item: KbListItem) => {
    const resolved = await resolveExcerptText(item);
    addAttachment({
      relPath: `知识库/${item.mountName}/${item.relPath}`,
      startLine: resolved.startLine,
      endLine: resolved.endLine,
      text: resolved.text
    });
    if (!rightSidebarOpen) toggleRightSidebar();
    flashStatus(`已引用《${item.title}》到创作助手`);
  };

  return (
    <div className="ns-kb-panel">
      <div className="ns-kb-controls">
        <div className="ns-kb-toolbar-row">
          <span className="ns-kb-summary-text">
            已启用 {activeMounts.length} 库 · {tree?.totalDocs ?? 0} 份
          </span>
          <div className="ns-kb-toolbar-actions">
            <button
              type="button"
              className="ns-icon-btn"
              disabled={syncing}
              onClick={() => void handleSyncAll()}
              title="立即同步本地知识库"
              aria-label="立即同步本地知识库"
            >
              <RefreshCw size={13} className={syncing ? "ns-spin" : ""} />
            </button>
            <button
              type="button"
              className="ns-icon-btn"
              onClick={() => void openSettingsModal("reference", bookKey ?? undefined)}
              title="知识库挂载管理"
              aria-label="知识库挂载管理"
            >
              <Settings2 size={13} />
            </button>
          </div>
        </div>

        <div className="ns-search-input-wrap">
          <Search size={13} className="ns-search-icon" />
          <input
            type="text"
            className="ns-search-input"
            placeholder="繁简搜索技巧卡、设定或原著…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void runSearch(query);
            }}
          />
          {query && (
            <button
              type="button"
              className="ns-icon-btn ns-search-clear"
              onClick={() => setQuery("")}
              aria-label="清空知识库检索"
            >
              <X size={12} />
            </button>
          )}
        </div>

        {activeMounts.length > 0 && (
          <div className="ns-kb-filter-row">
            <select
              aria-label="按挂载库筛选"
              className="ns-select-compact ns-kb-select"
              value={selectedMountId}
              onChange={(e) => {
                setSelectedMountId(e.target.value);
                setSelectedFolder("");
              }}
            >
              <option value="">全部启用库 ({activeMounts.length})</option>
              {activeMounts.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} ({m.docCount})
                </option>
              ))}
            </select>

            <select
              aria-label="按文档类型筛选"
              className="ns-select-compact ns-kb-select-kind"
              value={docKindFilter}
              onChange={(e) => setDocKindFilter(e.target.value as "" | KbDocKind)}
            >
              <option value="">全部类型</option>
              <option value="note">技巧/卡片</option>
              <option value="long_work">长篇原著</option>
            </select>
          </div>
        )}

        {folderOptions.length > 0 && (
          <select
            aria-label="按子文件夹筛选"
            className="ns-select-compact ns-kb-folder-select"
            value={selectedFolder}
            onChange={(e) => setSelectedFolder(e.target.value)}
          >
            <option value="">全部子目录</option>
            {folderOptions.map((f) => (
              <option key={`${f.mountId}:${f.folderPath}`} value={f.folderPath}>
                {f.folderPath} ({f.docCount})
              </option>
            ))}
          </select>
        )}
      </div>

      <div className="ns-kb-results">
        {activeMounts.length === 0 ? (
          <div className="ns-kb-empty-state">
            <Library size={22} style={{ color: "var(--text-muted)" }} />
            <div className="ns-kb-empty-title">尚未启用外部本地知识库</div>
            <p className="ns-muted-text">
              只读挂载写作技巧、人设卡或参考小说目录（支持 .md / .txt / .epub / .docx / .canvas），绝不改动原文件夹。
            </p>
            <button
              type="button"
              className="ns-btn ns-btn-compact ns-btn-primary"
              onClick={() => void handlePickMount()}
            >
              <FolderPlus size={12} />
              <span>挂载本地文件夹</span>
            </button>
          </div>
        ) : loading && items.length === 0 ? (
          <div className="ns-sidebar-empty">正在检索本地知识库…</div>
        ) : items.length === 0 ? (
          <div className="ns-sidebar-empty">
            {searchMessage ?? (query.trim() ? "未找到匹配的资料" : "当前筛选条件下暂无资料")}
          </div>
        ) : (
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

                <div className="ns-kb-card-source ns-ellipsis" title={`${item.mountName}/${item.relPath}`}>
                  <span>{item.mountName}</span>
                  <span>/</span>
                  <span>{item.relPath}</span>
                  {item.chapterTitle && <span> · {item.chapterTitle}</span>}
                </div>

                {item.snippet && <div className="ns-kb-card-snippet">{item.snippet}</div>}

                <div className="ns-kb-card-actions">
                  <button
                    type="button"
                    className="ns-btn ns-btn-compact"
                    onClick={() =>
                      openKbReader({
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
                    <BookOpen size={11} />
                    <span>打开精读</span>
                  </button>
                  <button
                    type="button"
                    className="ns-btn ns-btn-compact"
                    onClick={() => void handleCopyItem(item)}
                  >
                    {copiedId === item.id ? <Check size={11} /> : <Copy size={11} />}
                    <span>{copiedId === item.id ? "已复制" : "复制摘录"}</span>
                  </button>
                  <button
                    type="button"
                    className="ns-btn ns-btn-compact"
                    onClick={() => void handleQuoteItem(item)}
                  >
                    <Quote size={11} />
                    <span>引用到助手</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

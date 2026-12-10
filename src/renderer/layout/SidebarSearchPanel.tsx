import {
  CaretDown,
  CaretRight,
  FileText,
  MagnifyingGlass,
  X
} from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { stripDocExtension } from "../../shared/doc-templates";
import type { WorkspaceSearchCategory, WorkspaceSearchMatch } from "../../shared/types";
import { MinimalCheck, PathToken } from "../components/ui";
import { useWorkspaceStore } from "../stores/workspace-store";
import { openWorkspaceTab } from "./dockview-bridge";

const CATEGORY_ORDER: readonly WorkspaceSearchCategory[] = [
  "manuscript",
  "outline",
  "lore",
  "other"
];

const CATEGORY_LABELS: Record<WorkspaceSearchCategory, string> = {
  manuscript: "正文",
  outline: "大纲",
  lore: "人物与设定",
  other: "其他"
};

function HighlightedLine({
  text,
  start,
  end
}: {
  text: string;
  start: number;
  end: number;
}) {
  if (start < 0 || end <= start || end > text.length) {
    return <span>{text}</span>;
  }
  return (
    <span>
      {text.slice(0, start)}
      <mark className="ns-search-highlight">{text.slice(start, end)}</mark>
      {text.slice(end)}
    </span>
  );
}

export interface SidebarSearchPanelProps {
  hideHeaderInput?: boolean;
}

export function SidebarSearchPanel({ hideHeaderInput = false }: SidebarSearchPanelProps = {}) {
  const snapshot = useWorkspaceStore((s) => s.snapshot);
  const activeBookId = useWorkspaceStore((s) => s.activeBookId);
  const searchQuery = useWorkspaceStore((s) => s.searchQuery);
  const searchResults = useWorkspaceStore((s) => s.searchResults);
  const searchLoading = useWorkspaceStore((s) => s.searchLoading);
  const searchOnlyActiveBook = useWorkspaceStore((s) => s.searchOnlyActiveBook);
  const sidebarTab = useWorkspaceStore((s) => s.sidebarTab);

  const setSearchQuery = useWorkspaceStore((s) => s.setSearchQuery);
  const setSearchOnlyActiveBook = useWorkspaceStore((s) => s.setSearchOnlyActiveBook);
  const runSearch = useWorkspaceStore((s) => s.runSearch);

  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (sidebarTab === "search") {
      const t = setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 30);
      return () => clearTimeout(t);
    }
  }, [sidebarTab]);

  useEffect(() => {
    if (!snapshot) return;
    const timer = setTimeout(() => {
      void runSearch(searchQuery);
    }, 180);
    return () => clearTimeout(timer);
  }, [searchQuery, searchOnlyActiveBook, snapshot, activeBookId, runSearch]);

  const grouped = useMemo(() => {
    const map: Record<WorkspaceSearchCategory, WorkspaceSearchMatch[]> = {
      manuscript: [],
      outline: [],
      lore: [],
      other: []
    };
    for (const item of searchResults) {
      map[item.category].push(item);
    }
    return map;
  }, [searchResults]);

  const toggleCategory = (cat: WorkspaceSearchCategory) => {
    setCollapsed((prev) => ({ ...prev, [cat]: !prev[cat] }));
  };

  if (!snapshot) {
    return <div className="ns-sidebar-empty">打开工作区后可全文检索全书笔记</div>;
  }

  return (
    <div className="ns-search-panel">
      <div className="ns-search-controls">
        {!hideHeaderInput && (
          <div className="ns-search-input-wrap">
            <MagnifyingGlass size={13} className="ns-search-icon" />
            <input
              ref={inputRef}
              type="text"
              className="ns-search-input"
              placeholder="搜索正文、大纲、人物与设定…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter") {
                  void runSearch(searchQuery);
                }
              }}
            />
            {searchQuery && (
              <button
                type="button"
                className="ns-icon-btn ns-search-clear"
                aria-label="清空搜索"
                onClick={() => setSearchQuery("")}
              >
                <X size={12} />
              </button>
            )}
          </div>
        )}

        <div className="ns-search-meta">
          {snapshot.mode === "vault" && (
            <MinimalCheck
              checked={searchOnlyActiveBook}
              onChange={setSearchOnlyActiveBook}
              label="仅搜当前作品"
            />
          )}
          <span className="ns-search-count">
            {searchLoading
              ? "搜索中…"
              : searchQuery.trim()
                ? `${searchResults.length} 条命中`
                : "输入关键词开始检索"}
          </span>
        </div>
      </div>

      <div className="ns-search-results">
        {searchQuery.trim() && !searchLoading && searchResults.length === 0 && (
          <div className="ns-sidebar-empty">未找到匹配内容</div>
        )}

        {CATEGORY_ORDER.map((cat) => {
          const items = grouped[cat];
          if (items.length === 0) return null;
          const isCollapsed = Boolean(collapsed[cat]);
          return (
            <div key={cat} className="ns-search-group">
              <button
                type="button"
                className="ns-search-group-header"
                onClick={() => toggleCategory(cat)}
              >
                {isCollapsed ? <CaretRight size={12} /> : <CaretDown size={12} />}
                <span>{CATEGORY_LABELS[cat]}</span>
                <span className="ns-count-badge">{items.length}</span>
              </button>

              {!isCollapsed && (
                <div className="ns-search-group-list">
                  {items.map((match, idx) => {
                    const cleanPath = stripDocExtension(match.relPath);
                    return (
                      <button
                        key={`${match.relPath}:${match.lineNumber}:${idx}`}
                        type="button"
                        className="ns-search-hit"
                        onClick={() => void openWorkspaceTab(match.relPath)}
                      >
                        <div className="ns-search-hit-file">
                          <FileText size={12} />
                          <PathToken className="ns-ellipsis" title={cleanPath}>
                            {cleanPath}
                          </PathToken>
                          <span className="ns-search-lineno">L{match.lineNumber}</span>
                        </div>
                        <div className="ns-search-hit-line">
                          <HighlightedLine
                            text={match.lineText}
                            start={match.matchStart}
                            end={match.matchEnd}
                          />
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

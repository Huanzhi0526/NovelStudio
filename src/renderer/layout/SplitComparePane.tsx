import { ArrowSquareOut, Columns, FileText, MagnifyingGlass, X } from "@phosphor-icons/react";
import { useEffect, useMemo, useState } from "react";
import { AGENTS_FILENAME, MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import { stripDocExtension } from "../../shared/doc-templates";
import type { BookContextInfo, FileTreeNode, WorkspaceSnapshot } from "../../shared/types";
import { FlatSelect, type FlatSelectGroup, type FlatSelectOption } from "../components/ui";
import { NovelEditorPane } from "../editor/NovelEditorPane";
import { flattenWorkspaceFiles } from "../stores/workspace-state-types";
import { useWorkspaceStore } from "../stores/workspace-store";
import { openWorkspaceTab } from "./dockview-bridge";

export interface SplitComparePaneProps {
  activeBook: BookContextInfo | null;
  snapshot: WorkspaceSnapshot | null;
}

type CompareGroupKey = "manuscript" | "outline" | "character" | "setting" | "other";

const GROUP_META: ReadonlyArray<{ key: CompareGroupKey; label: string }> = [
  { key: "manuscript", label: "正文章节" },
  { key: "outline", label: "分卷大纲" },
  { key: "character", label: "人物档案" },
  { key: "setting", label: "世界设定" },
  { key: "other", label: "其他笔记" }
];

function classifyCompareFile(relPath: string, mode: "vault" | "single-book"): CompareGroupKey {
  const parts = relPath.split("/").filter(Boolean);
  const segs = mode === "vault" ? parts.slice(1) : parts;
  const folder = segs[0] ?? "";
  if (folder === MANUSCRIPT_DIR_NAME) return "manuscript";
  if (folder === "大纲") return "outline";
  if (folder === "人物" || folder === "人设" || folder === "角色") return "character";
  if (folder === "设定" || folder === "世界观") return "setting";
  return "other";
}

function getBookMarkdownNodes(
  snapshot: WorkspaceSnapshot | null,
  activeBook: BookContextInfo | null
): FileTreeNode[] {
  if (!snapshot || !activeBook) return [];
  const rawNodes =
    snapshot.mode === "vault"
      ? snapshot.tree.find((n) => n.id === activeBook.id || n.bookId === activeBook.id)?.children ?? []
      : snapshot.tree;
  return flattenWorkspaceFiles(rawNodes).filter((node) => {
    if (node.kind !== "file" || node.extension !== ".md") return false;
    return node.name !== AGENTS_FILENAME;
  });
}

export function SplitComparePane({ activeBook, snapshot }: SplitComparePaneProps) {
  const compareRelPath = useWorkspaceStore((s) => s.compareRelPath);
  const activeRelPath = useWorkspaceStore((s) => s.activeRelPath);
  const setCompareRelPath = useWorkspaceStore((s) => s.setCompareRelPath);
  const openFile = useWorkspaceStore((s) => s.openFile);

  const [searchOpen, setSearchOpen] = useState(false);
  const [filterQuery, setFilterQuery] = useState("");

  const mdFiles = useMemo(
    () =>
      getBookMarkdownNodes(snapshot, activeBook).filter((n) => n.relPath !== activeRelPath),
    [snapshot, activeBook, activeRelPath]
  );

  const { groups, validPathSet } = useMemo(() => {
    const mode = snapshot?.mode ?? "single-book";
    const buckets: Record<CompareGroupKey, FlatSelectOption[]> = {
      manuscript: [],
      outline: [],
      character: [],
      setting: [],
      other: []
    };
    const pathSet = new Set<string>();
    for (const node of mdFiles) {
      pathSet.add(node.relPath);
      const groupKey = classifyCompareFile(node.relPath, mode);
      const displayLabel = stripDocExtension(node.name);
      const cleanRel = stripDocExtension(
        mode === "vault" && activeBook && node.relPath.startsWith(`${activeBook.id}/`)
          ? node.relPath.slice(activeBook.id.length + 1)
          : node.relPath
      );
      buckets[groupKey].push({
        value: node.relPath,
        label: displayLabel,
        description: cleanRel !== displayLabel ? cleanRel : undefined
      });
    }
    const nextGroups: FlatSelectGroup[] = GROUP_META.filter(
      (g) => buckets[g.key].length > 0
    ).map((g) => ({
      label: g.label,
      options: buckets[g.key]
    }));
    return { groups: nextGroups, validPathSet: pathSet };
  }, [mdFiles, snapshot?.mode, activeBook]);

  const resolvedCompareRelPath =
    compareRelPath && validPathSet.has(compareRelPath) ? compareRelPath : null;
  const compareBufferLoaded = useWorkspaceStore((s) =>
    Boolean(resolvedCompareRelPath && s.openFiles[resolvedCompareRelPath])
  );

  useEffect(() => {
    if (resolvedCompareRelPath && !compareBufferLoaded) {
      void openFile(resolvedCompareRelPath, false, { activate: false });
    }
  }, [resolvedCompareRelPath, compareBufferLoaded, openFile]);

  const filteredMatches = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    if (!q) return mdFiles.slice(0, 24);
    return mdFiles
      .filter((f) => f.relPath.toLowerCase().includes(q) || f.name.toLowerCase().includes(q))
      .slice(0, 24);
  }, [mdFiles, filterQuery]);

  if (!snapshot || !activeBook) {
    return (
      <div className="ns-sidebar-empty">
        打开一部作品后，可在此快速选择章节、大纲或设定进行双栏对照编辑。
      </div>
    );
  }

  return (
    <div className="ns-split-compare-pane">
      <div className="ns-pane-header">
        <div className="ns-pane-title">
          <Columns size={15} style={{ color: "var(--accent-primary)" }} />
          <span>双栏对照</span>
        </div>
        <div className="ns-split-compare-header-actions">
          <button
            type="button"
            className={`ns-icon-btn ${searchOpen ? "is-active" : ""}`}
            title="按名称搜索章节或设定"
            aria-label="按名称搜索章节或设定"
            onClick={() => setSearchOpen((v) => !v)}
          >
            <MagnifyingGlass size={14} />
          </button>
          {resolvedCompareRelPath && (
            <>
              <button
                type="button"
                className="ns-icon-btn"
                title="在中央主编辑区打开此文档"
                aria-label="在中央主编辑区打开此文档"
                onClick={() => void openWorkspaceTab(resolvedCompareRelPath)}
              >
                <ArrowSquareOut size={14} />
              </button>
              <button
                type="button"
                className="ns-icon-btn"
                title="关闭当前对照文档"
                aria-label="关闭当前对照文档"
                onClick={() => setCompareRelPath(null)}
              >
                <X size={14} />
              </button>
            </>
          )}
        </div>
      </div>

      <div className="ns-split-compare-picker-bar">
        <FlatSelect
          compact
          value={resolvedCompareRelPath ?? ""}
          groups={groups}
          placeholder="选择对照章节、大纲或设定…"
          ariaLabel="选择右侧对照文档"
          disabled={mdFiles.length === 0}
          onChange={(rel) => {
            if (rel) setCompareRelPath(rel);
          }}
        />
      </div>

      {searchOpen && (
        <div className="ns-split-compare-search-drawer">
          <div className="ns-search-input-wrap">
            <MagnifyingGlass size={13} className="ns-search-icon" />
            <input
              type="text"
              autoFocus
              className="ns-search-input"
              placeholder="输入章节名、大纲或人物名筛选…"
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
            />
            {filterQuery && (
              <button
                type="button"
                className="ns-icon-btn ns-search-clear"
                aria-label="清空筛选"
                onClick={() => setFilterQuery("")}
              >
                <X size={12} />
              </button>
            )}
          </div>
          <div className="ns-split-compare-quick-list">
            {filteredMatches.length === 0 ? (
              <div className="ns-split-compare-quick-empty">未找到匹配文档</div>
            ) : (
              filteredMatches.map((node) => (
                <button
                  key={node.relPath}
                  type="button"
                  className={`ns-split-compare-quick-item ${
                    resolvedCompareRelPath === node.relPath ? "is-active" : ""
                  }`}
                  onClick={() => {
                    setCompareRelPath(node.relPath);
                    setSearchOpen(false);
                  }}
                >
                  <FileText size={13} />
                  <span className="ns-ellipsis">{stripDocExtension(node.name)}</span>
                </button>
              ))
            )}
          </div>
        </div>
      )}

      {resolvedCompareRelPath ? (
        <div className="ns-right-dock-editor-host">
          <NovelEditorPane relPath={resolvedCompareRelPath} isSecondary />
        </div>
      ) : (
        <div className="ns-ui-empty-plain">
          <Columns size={26} weight="duotone" style={{ color: "var(--accent-primary)" }} />
          <div className="ns-ui-empty-plain-title">选择右侧对照文档</div>
          <p className="ns-ui-empty-plain-desc">
            可在上方下拉框中挑选任意章节、大纲、人物卡或设定，与左侧主稿纸同步实时编辑。
          </p>
        </div>
      )}
    </div>
  );
}

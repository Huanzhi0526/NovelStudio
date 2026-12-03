import {
  BookmarkSimple,
  Books,
  Cards,
  Columns,
  NoteBlank,
  Sparkle
} from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { stripDocExtension } from "../../shared/doc-templates";
import { useWorkspaceStore } from "../stores/workspace-store";

export type RightRailTabId =
  | "assistant"
  | "cards"
  | "compare"
  | "kb"
  | "foreshadow"
  | "docked-doc";

interface RailItemSpec {
  id: RightRailTabId;
  label: string;
  title: string;
  icon: (active: boolean) => ReactNode;
}

const CORE_RAIL_ITEMS: readonly RailItemSpec[] = [
  {
    id: "assistant",
    label: "助手",
    title: "AI 创作助手",
    icon: (active) => <Sparkle size={17} weight={active ? "fill" : "regular"} />
  },
  {
    id: "cards",
    label: "卡片",
    title: "灵感卡片盒与悬浮便签",
    icon: (active) => <Cards size={17} weight={active ? "fill" : "regular"} />
  },
  {
    id: "compare",
    label: "双栏",
    title: "快捷双栏对照阅读与编辑",
    icon: (active) => <Columns size={17} weight={active ? "fill" : "regular"} />
  },
  {
    id: "kb",
    label: "参考书架",
    title: "参考书架与本地资料检索",
    icon: (active) => <Books size={17} weight={active ? "fill" : "regular"} />
  },
  {
    id: "foreshadow",
    label: "伏笔",
    title: "全书伏笔台账",
    icon: (active) => <BookmarkSimple size={17} weight={active ? "fill" : "regular"} />
  }
];

export function RightUtilityRail() {
  const rightRailTab = useWorkspaceStore((s) => s.rightRailTab);
  const rightSidebarOpen = useWorkspaceStore((s) => s.rightSidebarOpen);
  const dockedDocRelPath = useWorkspaceStore((s) => s.dockedDocRelPath);
  const openRightRailTab = useWorkspaceStore((s) => s.openRightRailTab);
  const setRightSidebarOpen = useWorkspaceStore((s) => s.setRightSidebarOpen);

  const handleToggleTab = (tab: RightRailTabId) => {
    if (rightSidebarOpen && rightRailTab === tab) {
      setRightSidebarOpen(false);
    } else {
      openRightRailTab(tab);
    }
  };

  const dockedName = dockedDocRelPath
    ? stripDocExtension(dockedDocRelPath.split("/").pop() ?? dockedDocRelPath)
    : "";

  return (
    <nav className="ns-right-utility-rail" aria-label="右侧功能切换轨">
      <div className="ns-utility-rail-list">
        {CORE_RAIL_ITEMS.map((item) => {
          const isActive = rightSidebarOpen && rightRailTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              className={`ns-utility-rail-btn ${isActive ? "is-active" : ""}`}
              aria-pressed={isActive}
              title={item.title}
              onClick={() => handleToggleTab(item.id)}
            >
              <span className="ns-utility-rail-icon">{item.icon(isActive)}</span>
              <span className="ns-utility-rail-label">{item.label}</span>
            </button>
          );
        })}

        {dockedDocRelPath && (
          <>
            <div className="ns-utility-rail-sep" />
            <button
              type="button"
              className={`ns-utility-rail-btn ${rightSidebarOpen && rightRailTab === "docked-doc" ? "is-active" : ""}`}
              aria-pressed={rightSidebarOpen && rightRailTab === "docked-doc"}
              title={`侧栏停靠资料：${dockedName}`}
              onClick={() => handleToggleTab("docked-doc")}
            >
              <span className="ns-utility-rail-icon">
                <NoteBlank
                  size={17}
                  weight={rightSidebarOpen && rightRailTab === "docked-doc" ? "fill" : "regular"}
                />
              </span>
              <span className="ns-utility-rail-label">资料</span>
            </button>
          </>
        )}
      </div>
    </nav>
  );
}

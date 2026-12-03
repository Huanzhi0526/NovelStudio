import type { DockviewApi } from "dockview-react";
import { stripDocExtension } from "../../shared/doc-templates";
import type { WorkspaceRenamedPair } from "../../shared/types";
import { useWorkspaceStore } from "../stores/workspace-store";

export const ENTITY_GRAPH_PANEL_ID = "__entity_graph__";

let dockviewApi: DockviewApi | null = null;
const pendingOpens: Array<{ relPath: string; direction?: "right" | "below" }> = [];
let pendingGraphOpen = false;

export function setDockviewApi(api: DockviewApi | null): void {
  dockviewApi = api;
  if (api && pendingOpens.length > 0) {
    const queue = pendingOpens.splice(0, pendingOpens.length);
    for (const req of queue) {
      void openWorkspaceTab(req.relPath, { direction: req.direction });
    }
  }
  if (api && pendingGraphOpen) {
    pendingGraphOpen = false;
    openEntityGraphTab();
  }
}

export function openEntityGraphTab(): void {
  if (!dockviewApi) {
    pendingGraphOpen = true;
    return;
  }
  const existing = dockviewApi.getPanel(ENTITY_GRAPH_PANEL_ID);
  if (existing) {
    existing.api.setActive();
    return;
  }
  dockviewApi.addPanel({
    id: ENTITY_GRAPH_PANEL_ID,
    component: "entityGraphPane",
    tabComponent: "workspaceTab",
    title: "关系图谱",
    params: { relPath: ENTITY_GRAPH_PANEL_ID }
  });
}

export function getDockviewApi(): DockviewApi | null {
  return dockviewApi;
}

export async function openWorkspaceTab(
  relPath: string,
  opts?: { direction?: "right" | "below" }
): Promise<void> {
  const store = useWorkspaceStore.getState();
  // Feedback #4.2: if the bottom Whiteboard drawer is maximized over the editor,
  // opening any document immediately yields space back to the editor.
  if (store.bottomDrawerOpen && store.bottomDrawerMaximized) {
    store.setBottomDrawerOpen(false);
    useWorkspaceStore.setState({ bottomDrawerMaximized: false });
  }
  await store.openFile(relPath);

  if (!dockviewApi) {
    pendingOpens.push({ relPath, direction: opts?.direction });
    return;
  }

  const existing = dockviewApi.getPanel(relPath);
  if (existing) {
    existing.api.setActive();
    return;
  }

  const title = stripDocExtension(relPath.split("/").pop() ?? relPath);
  const activePanel = dockviewApi.activePanel;
  dockviewApi.addPanel({
    id: relPath,
    component: "markdownPane",
    tabComponent: "workspaceTab",
    title,
    params: { relPath },
    ...(opts?.direction && activePanel
      ? {
          position: {
            referencePanel: activePanel.id,
            direction: opts.direction
          }
        }
      : {})
  });
}

export function syncRenamedWorkspaceTabsBatch(pairs: ReadonlyArray<WorkspaceRenamedPair>): void {
  if (!dockviewApi || pairs.length === 0) return;

  const resolveTarget = (pRel: string): string => {
    for (const pair of pairs) {
      if (pRel === pair.from) return pair.to;
      if (pRel.startsWith(`${pair.from}/`)) {
        return `${pair.to}${pRel.slice(pair.from.length)}`;
      }
    }
    return pRel;
  };

  const panels = [...dockviewApi.panels];
  const affected: Array<{
    panel: (typeof panels)[number];
    targetRel: string;
    wasActive: boolean;
    group: (typeof panels)[number]["group"];
  }> = [];

  for (const panel of panels) {
    const pRel = (panel.params as { relPath?: string } | undefined)?.relPath ?? panel.id;
    const targetRel = resolveTarget(pRel);
    if (targetRel !== pRel) {
      affected.push({
        panel,
        targetRel,
        wasActive: dockviewApi.activePanel?.id === panel.id,
        group: panel.group
      });
    }
  }

  if (affected.length === 0) return;

  // Phase 1: close all affected panels before adding any new IDs (prevents swap-rename ID collisions)
  for (const item of affected) {
    item.panel.api.close();
  }

  // Phase 2: re-add panels with new IDs, preserving group membership and active state
  const recreatedGroupIdByOldId = new Map<string, string>();
  for (const item of affected) {
    const existingTarget = dockviewApi.getPanel(item.targetRel);
    if (existingTarget) {
      if (item.wasActive) existingTarget.api.setActive();
      continue;
    }

    const oldGroupId = item.group.id;
    const liveGroupId = dockviewApi.getGroup(oldGroupId)?.id ?? recreatedGroupIdByOldId.get(oldGroupId);
    const title = stripDocExtension(item.targetRel.split("/").pop() ?? item.targetRel);
    const added = dockviewApi.addPanel({
      id: item.targetRel,
      component: "markdownPane",
      tabComponent: "workspaceTab",
      title,
      params: { relPath: item.targetRel },
      ...(liveGroupId ? { position: { referenceGroup: liveGroupId } } : {}),
      inactive: !item.wasActive
    });
    if (!recreatedGroupIdByOldId.has(oldGroupId) && added?.group?.id) {
      recreatedGroupIdByOldId.set(oldGroupId, added.group.id);
    }
  }
}

export function syncRenamedWorkspaceTabs(oldRelPath: string, newRelPath: string): void {
  syncRenamedWorkspaceTabsBatch([{ from: oldRelPath, to: newRelPath }]);
}

export function syncDeletedWorkspaceTabs(relPath: string): void {
  if (!dockviewApi) return;
  const panels = [...dockviewApi.panels];
  for (const panel of panels) {
    const pRel = (panel.params as { relPath?: string } | undefined)?.relPath ?? panel.id;
    if (pRel === relPath || pRel.startsWith(`${relPath}/`)) {
      panel.api.close();
    }
  }
}

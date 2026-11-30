import type { DockviewApi } from "dockview-react";
import { useWorkspaceStore } from "../stores/workspace-store";

let dockviewApi: DockviewApi | null = null;
const pendingOpens: Array<{ relPath: string; direction?: "right" | "below" }> = [];

export function setDockviewApi(api: DockviewApi | null): void {
  dockviewApi = api;
  if (api && pendingOpens.length > 0) {
    const queue = pendingOpens.splice(0, pendingOpens.length);
    for (const req of queue) {
      void openWorkspaceTab(req.relPath, { direction: req.direction });
    }
  }
}

export function getDockviewApi(): DockviewApi | null {
  return dockviewApi;
}

export async function openWorkspaceTab(
  relPath: string,
  opts?: { direction?: "right" | "below" }
): Promise<void> {
  const store = useWorkspaceStore.getState();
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

  const title = relPath.split("/").pop() ?? relPath;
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

export function syncRenamedWorkspaceTabs(oldRelPath: string, newRelPath: string): void {
  if (!dockviewApi) return;
  const panels = [...dockviewApi.panels];
  for (const panel of panels) {
    const pRel = (panel.params as { relPath?: string } | undefined)?.relPath ?? panel.id;
    if (pRel === oldRelPath || pRel.startsWith(`${oldRelPath}/`)) {
      const targetRel =
        pRel === oldRelPath ? newRelPath : `${newRelPath}${pRel.slice(oldRelPath.length)}`;
      const wasActive = dockviewApi.activePanel?.id === panel.id;
      const group = panel.group;
      panel.api.close();
      const title = targetRel.split("/").pop() ?? targetRel;
      dockviewApi.addPanel({
        id: targetRel,
        component: "markdownPane",
        tabComponent: "workspaceTab",
        title,
        params: { relPath: targetRel },
        position: { referenceGroup: group },
        inactive: !wasActive
      });
    }
  }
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

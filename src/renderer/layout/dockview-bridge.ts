import type { DockviewApi } from "dockview-react";
import { stripDocExtension } from "../../shared/doc-templates";
import type { WorkspaceRenamedPair } from "../../shared/types";

export const ENTITY_GRAPH_PANEL_ID = "__entity_graph__";

type PrepareWorkspaceTabOpenFn = (relPath: string) => Promise<void>;

interface PendingOpenWaiter {
  resolve: () => void;
  reject: (err: unknown) => void;
}

interface PendingOpenRequest {
  relPath: string;
  direction?: "right" | "below";
  waiters: PendingOpenWaiter[];
}

let dockviewApi: DockviewApi | null = null;
let prepareWorkspaceTabOpen: PrepareWorkspaceTabOpenFn | null = null;
const pendingOpens: PendingOpenRequest[] = [];
let inFlightOpen: PendingOpenRequest | null = null;
let pendingGraphOpen = false;
let bridgeEpoch = 0;
let activeFlush: { epoch: number; api: DockviewApi; promise: Promise<void> } | null = null;

function resolvePendingWaiters(items: readonly PendingOpenRequest[]): void {
  for (const item of items) {
    for (const waiter of item.waiters) waiter.resolve();
    item.waiters.length = 0;
  }
}

function rejectPendingWaiters(item: PendingOpenRequest, err: unknown): void {
  for (const waiter of item.waiters) waiter.reject(err);
  item.waiters.length = 0;
}

export function clearPendingDockviewOpens(): void {
  const dropped = pendingOpens.splice(0, pendingOpens.length);
  const running = inFlightOpen;
  inFlightOpen = null;
  pendingGraphOpen = false;
  bridgeEpoch += 1;
  activeFlush = null;
  resolvePendingWaiters(running ? [running, ...dropped] : dropped);
}

function enqueuePendingOpen(
  relPath: string,
  direction: "right" | "below" | undefined,
  awaitCompletion: boolean
): Promise<void> {
  const pushOrUpdate = (waiter?: PendingOpenWaiter) => {
    if (!awaitCompletion) {
      // Pre-mount deduplication without split direction moves last-activated tab to tail
      const existingIdx = pendingOpens.findIndex((item) => item.relPath === relPath);
      if (existingIdx >= 0 && !pendingOpens[existingIdx].direction && !direction) {
        const [removed] = pendingOpens.splice(existingIdx, 1);
        if (waiter) removed.waiters.push(waiter);
        pendingOpens.push(removed);
        return;
      }
    } else {
      // When mounted, only coalesce adjacent duplicate requests so A -> B -> A preserves final A activation
      const tail = pendingOpens[pendingOpens.length - 1];
      if (tail && tail.relPath === relPath && !tail.direction && !direction) {
        if (waiter) tail.waiters.push(waiter);
        return;
      }
    }
    pendingOpens.push({ relPath, direction, waiters: waiter ? [waiter] : [] });
  };
  if (!awaitCompletion) {
    pushOrUpdate();
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    pushOrUpdate({ resolve, reject });
  });
}

async function openWorkspaceTabNow(
  relPath: string,
  opts: { direction?: "right" | "below" } | undefined,
  epoch: number,
  expectedApi: DockviewApi
): Promise<void> {
  if (prepareWorkspaceTabOpen) {
    await prepareWorkspaceTabOpen(relPath);
  }
  if (epoch !== bridgeEpoch || dockviewApi !== expectedApi) {
    return;
  }

  const existing = expectedApi.getPanel(relPath);
  if (existing) {
    existing.api.setActive();
    return;
  }

  const title = stripDocExtension(relPath.split("/").pop() ?? relPath);
  const activePanel = expectedApi.activePanel;
  expectedApi.addPanel({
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

function ensureFlushScheduled(): void {
  const api = dockviewApi;
  if (!api || pendingOpens.length === 0) return;
  const epoch = bridgeEpoch;
  if (activeFlush && activeFlush.epoch === epoch && activeFlush.api === api) {
    return;
  }

  const runner = (async () => {
    try {
      while (dockviewApi === api && epoch === bridgeEpoch && pendingOpens.length > 0) {
        const req = pendingOpens.shift()!;
        inFlightOpen = req;
        try {
          await openWorkspaceTabNow(req.relPath, { direction: req.direction }, epoch, api);
          resolvePendingWaiters([req]);
        } catch (err) {
          if (epoch !== bridgeEpoch || dockviewApi !== api) {
            resolvePendingWaiters([req]);
          } else {
            rejectPendingWaiters(req, err);
          }
        } finally {
          if (inFlightOpen === req) {
            inFlightOpen = null;
          }
        }
      }
    } finally {
      if (activeFlush && activeFlush.epoch === epoch && activeFlush.api === api) {
        activeFlush = null;
      }
      if (dockviewApi && pendingOpens.length > 0) {
        ensureFlushScheduled();
      }
    }
  })();

  activeFlush = { epoch, api, promise: runner };
}

export function registerWorkspaceTabOpener(fn: PrepareWorkspaceTabOpenFn): void {
  prepareWorkspaceTabOpen = fn;
}

export function setDockviewApi(api: DockviewApi | null): void {
  dockviewApi = api;
  if (!api) {
    const running = inFlightOpen;
    inFlightOpen = null;
    activeFlush = null;
    resolvePendingWaiters(running ? [running, ...pendingOpens] : pendingOpens);
    return;
  }
  ensureFlushScheduled();
  if (pendingGraphOpen) {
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

export function openWorkspaceTab(
  relPath: string,
  opts?: { direction?: "right" | "below" }
): Promise<void> {
  const done = enqueuePendingOpen(relPath, opts?.direction, Boolean(dockviewApi));
  ensureFlushScheduled();
  return done;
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

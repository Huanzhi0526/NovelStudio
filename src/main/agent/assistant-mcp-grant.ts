import { randomUUID } from "node:crypto";
import type { AssistantStreamEvent } from "../../shared/types";
import type { EntryToolContextOverrides } from "./assistant-cli-turn";
import type { BookEntry } from "./assistant-types";
import { McpHttpServer } from "./mcp-server";
import { getToolDisplayMeta, type ToolExecutionContext } from "./mcp-tools";

export async function ensureEntryMcpServer(params: {
  entry: BookEntry;
  createToolContext: (
    entry: BookEntry,
    overrides?: EntryToolContextOverrides
  ) => ToolExecutionContext;
  emit: (event: AssistantStreamEvent) => void;
}): Promise<{ url: string; token: string; server: McpHttpServer }> {
  const { entry, createToolContext, emit } = params;
  if (!entry.mcpServer) {
    entry.mcpServer = new McpHttpServer({
      getContext: () => createToolContext(entry),
      getSignal: () => entry.turnController?.signal,
      requireExplicitGrants: true,
      onToolActivity: (phase, name, args, detail) => {
        const meta = getToolDisplayMeta(name, args);
        if (phase === "start") {
          entry.liveToolSteps.push({
            id: randomUUID(),
            tool: name,
            label: meta.label,
            ...(meta.targetPath ? { targetPath: meta.targetPath } : {}),
            status: "running"
          });
          entry.activity = meta.label;
        } else {
          const idx = [...entry.liveToolSteps]
            .reverse()
            .findIndex((s) => s.tool === name && s.status === "running");
          if (idx >= 0) {
            const realIdx = entry.liveToolSteps.length - 1 - idx;
            entry.liveToolSteps[realIdx] = {
              ...entry.liveToolSteps[realIdx],
              status: phase === "done" ? "done" : "error",
              ...(detail ? { detail } : {})
            };
          }
        }
        if (entry.requestId) {
          emit({
            bookKey: entry.bookKey,
            type: "tool_step",
            requestId: entry.requestId,
            activity: entry.activity,
            steps: [...entry.liveToolSteps]
          });
        }
      }
    });
  }
  const info = await entry.mcpServer.start();
  return { url: info.url, token: info.token, server: entry.mcpServer };
}

export function issueExternalCliMcpGrant(params: {
  entry: BookEntry;
  server: McpHttpServer;
  isAcpPersistent: boolean;
  canReuseAcp: boolean;
  signal: AbortSignal;
  createToolContext: (
    entry: BookEntry,
    overrides?: EntryToolContextOverrides
  ) => ToolExecutionContext;
}): { token: string; revokeTurnGrant: (() => void) | null } {
  const { entry, server, isAcpPersistent, canReuseAcp, signal, createToolContext } = params;

  if (isAcpPersistent) {
    if (canReuseAcp && entry.acpMcpGrantToken) {
      return { token: entry.acpMcpGrantToken, revokeTurnGrant: null };
    }
    entry.acpMcpGrantRevoke?.();
    let acpToken = "";
    const acpGrant = server.issueGrant({
      getContext: () =>
        createToolContext(entry, {
          allowManuscriptWrite: false,
          extraTurnActiveCheck: () => entry.acpMcpGrantToken === acpToken
        }),
      getSignal: () => entry.turnController?.signal
    });
    acpToken = acpGrant.token;
    entry.acpMcpGrantToken = acpGrant.token;
    entry.acpMcpGrantRevoke = acpGrant.revoke;
    return { token: acpGrant.token, revokeTurnGrant: null };
  }

  const frozenTurnToken = entry.activeTurnToken;
  const frozenThreadId = entry.activeTurnThreadId;
  const turnGrant = server.issueGrant({
    getContext: () =>
      createToolContext(entry, {
        extraTurnActiveCheck: () =>
          Boolean(
            frozenTurnToken &&
              entry.activeTurnToken === frozenTurnToken &&
              entry.activeTurnThreadId === frozenThreadId
          )
      }),
    getSignal: () => signal
  });
  return { token: turnGrant.token, revokeTurnGrant: turnGrant.revoke };
}

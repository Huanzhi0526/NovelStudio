import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type {
  AssistantCheckpoint,
  AssistantMessage,
  AssistantThreadDetail
} from "../../shared/types";
import { SandboxError } from "../book/book-sandbox-fs";
import type { VaultBookAdapter } from "../book/vault-book-adapter";

export function atomicWriteJson(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
    renameSync(tmp, filePath);
  } finally {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // ignore
    }
  }
}

export function deriveThreadTitle(messages: readonly AssistantMessage[], fallback = "新对话"): string {
  for (const m of messages) {
    if (m?.role === "user" && typeof m.text === "string" && m.text.trim()) {
      return m.text.trim().replace(/\s+/g, " ").slice(0, 24);
    }
  }
  return fallback;
}

export function createThreadRecord(opts: {
  id?: string;
  title?: string;
  modelId?: string;
  lastTargetSignature?: string;
  lastTargetLabel?: string;
  acpSessionId?: string | null;
  compactedSummary?: string;
  messages?: AssistantMessage[];
} = {}): AssistantThreadDetail {
  const now = new Date().toISOString();
  return {
    id: opts.id ?? randomUUID(),
    title: opts.title?.trim() || "新对话",
    createdAt: now,
    updatedAt: now,
    ...(opts.modelId ? { modelId: opts.modelId } : {}),
    ...(opts.lastTargetSignature ? { lastTargetSignature: opts.lastTargetSignature } : {}),
    ...(opts.lastTargetLabel ? { lastTargetLabel: opts.lastTargetLabel } : {}),
    acpSessionId: opts.acpSessionId ?? null,
    compactedSummary: opts.compactedSummary ?? "",
    messages: opts.messages ?? []
  };
}

export function planCheckpointUndoRestores(
  toUndo: readonly AssistantCheckpoint[],
  adapter: VaultBookAdapter
): Array<{ relPath: string; existedBefore: boolean; beforeContent: string }> {
  const grouped = new Map<string, AssistantCheckpoint[]>();
  for (const cp of toUndo) {
    const normPath = cp.relPath.split(/[\\/]+/).filter(Boolean).join("/");
    const list = grouped.get(normPath) ?? [];
    list.push(cp);
    grouped.set(normPath, list);
  }

  const plannedRestores: Array<{
    relPath: string;
    existedBefore: boolean;
    beforeContent: string;
  }> = [];

  for (const [relPath, items] of grouped.entries()) {
    const newest = items[0];
    const oldest = items[items.length - 1];

    for (let i = 0; i < items.length - 1; i++) {
      const later = items[i];
      const earlier = items[i + 1];
      if (!later.existedBefore || later.beforeContent !== earlier.afterContent) {
        throw new SandboxError(
          "CHECKPOINT_CONFLICT",
          `文件 ${relPath} 的历史快照链不连续，已中止撤回以保护当前内容`
        );
      }
    }

    const disk = adapter.readCurrentFileForConflictCheck(relPath);
    if (!disk.exists || disk.content !== newest.afterContent) {
      throw new SandboxError(
        "CHECKPOINT_CONFLICT",
        `文件 ${relPath} 在 AI 修改后已被手动修改或删除，已中止撤回以保护后续手写内容`
      );
    }

    plannedRestores.push({
      relPath: oldest.relPath,
      existedBefore: oldest.existedBefore,
      beforeContent: oldest.beforeContent
    });
  }

  return plannedRestores;
}

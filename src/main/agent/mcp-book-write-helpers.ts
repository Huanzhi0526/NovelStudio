import { existsSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { MANUSCRIPT_DIR_NAME } from "../../shared/brand";
import type { BookVisualBoard, FileWriteSnapshot } from "../../shared/types";
import { isStrictlyInside, SandboxError } from "../book/book-sandbox-fs";
import type { VaultBookAdapter } from "../book/vault-book-adapter";
import type { BookToolExecutionContext } from "./mcp-book-tools";

export function collectBoardLinkedWarnings(
  adapter: VaultBookAdapter,
  board: BookVisualBoard
): string[] {
  const cards = adapter.readCards().cards;
  const cardById = new Map(cards.map((c) => [c.id, c]));
  const relPaths = new Set<string>();
  const warnings: string[] = [];

  for (const page of board.pages) {
    for (const placement of page.placements) {
      const card = cardById.get(placement.cardId);
      if (!card) {
        warnings.push(`画布节点 ${placement.id} 引用的卡片不存在: ${placement.cardId}`);
        continue;
      }
      if (card.origin.kind === "doc-whole" || card.origin.kind === "doc-excerpt") {
        relPaths.add(card.origin.relPath);
      }
    }
  }

  for (const rel of relPaths) {
    const clean = rel.replace(/\\/g, "/").trim();
    if (!clean || clean.includes("..")) {
      warnings.push(`linkedRelPath 格式不合法: ${rel}`);
      continue;
    }
    const candidate = resolve(adapter.bookRoot, ...clean.split("/").filter(Boolean));
    if (!existsSync(candidate)) {
      warnings.push(`linkedRelPath 指向的文件暂不存在: ${clean}`);
      continue;
    }
    try {
      const real = realpathSync(candidate);
      if (!isStrictlyInside(adapter.bookRoot, real)) {
        warnings.push(`linkedRelPath 越界: ${clean}`);
      }
    } catch {
      warnings.push(`linkedRelPath 无法解析: ${clean}`);
    }
  }
  return warnings;
}

export function finishBookWrite(
  ctx: BookToolExecutionContext,
  snapshot: FileWriteSnapshot,
  summaryArg: unknown,
  fallbackSummary: string,
  extra: Record<string, unknown> = {},
  stagedChangeId?: string
) {
  const summary =
    typeof summaryArg === "string" && summaryArg.trim() ? summaryArg.trim() : fallbackSummary;
  let recorded: { changeId: string } | undefined;
  let checkpointCommitFailed = false;
  try {
    recorded = ctx.onWriteSnapshot?.(snapshot, summary, stagedChangeId);
  } catch (err) {
    if (!stagedChangeId) throw err;
    checkpointCommitFailed = true;
    recorded = { changeId: stagedChangeId };
  }
  return {
    handled: true,
    result: {
      ok: true,
      ...(recorded ? { changeId: recorded.changeId } : {}),
      ...(checkpointCommitFailed
        ? {
            checkpointCommitFailed: true,
            warning: "文件已写入且写前快照与暂存撤回记录已保留，但最终账本确认写入失败，重启后将自动对账。"
          }
        : {}),
      relPath: snapshot.relPath,
      addedLines: snapshot.addedLines,
      removedLines: snapshot.removedLines,
      ...extra
    }
  };
}

export function assertActiveTurnIfManuscript(
  ctx: BookToolExecutionContext,
  rawPath: string
): boolean {
  const parts = rawPath.split(/[\\/]+/).filter(Boolean);
  const touchesManuscript = parts.some(
    (p) => p.toLowerCase() === MANUSCRIPT_DIR_NAME.toLowerCase()
  );
  if (!touchesManuscript) return false;
  if (ctx.isTurnActive && !ctx.isTurnActive()) {
    throw new SandboxError(
      "FORBIDDEN_MANUSCRIPT_WRITE",
      "当前没有活跃的创作助手回合，已拒绝写入正文目录"
    );
  }
  return Boolean(ctx.allowManuscriptWrite);
}

export function buildBeforeWriteGuard(
  ctx: BookToolExecutionContext,
  adapter: VaultBookAdapter,
  summaryArg: unknown,
  onStaged: (changeId: string) => void
) {
  return (info: {
    relPath: string;
    existedBefore: boolean;
    beforeContent: string;
    afterContent: string;
  }) => {
    const isManuscript = info.relPath.startsWith(`${MANUSCRIPT_DIR_NAME}/`);
    if (isManuscript) {
      if (ctx.isTurnActive && !ctx.isTurnActive()) {
        throw new SandboxError(
          "FORBIDDEN_MANUSCRIPT_WRITE",
          "当前没有活跃的创作助手回合，已拒绝写入正文目录"
        );
      }
      if (info.existedBefore) {
        if (!ctx.recordManuscriptSnapshot) {
          throw new SandboxError(
            "TIME_MACHINE_UNAVAILABLE",
            "时光机快照服务不可用，已中止改写已有正文以保护原稿"
          );
        }
        try {
          ctx.recordManuscriptSnapshot({
            bookRoot: adapter.bookRoot,
            relPath: info.relPath,
            content: info.beforeContent
          });
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          throw new SandboxError(
            "TIME_MACHINE_UNAVAILABLE",
            `时光机写前快照记录失败，已中止改写正文以保护原稿：${detail}`
          );
        }
      }
    }
    if (ctx.stageWriteCheckpoint) {
      const summary =
        typeof summaryArg === "string" && summaryArg.trim()
          ? summaryArg.trim()
          : `${info.existedBefore ? "更新" : "新建"} ${info.relPath}`;
      const staged = ctx.stageWriteCheckpoint(info, summary);
      onStaged(staged.changeId);
    }
  };
}

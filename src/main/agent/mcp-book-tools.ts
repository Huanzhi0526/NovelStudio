import type { AssistantCheckpointRelatedFile } from "../../shared/agent-types";
import {
  isBookCardColor,
  type BoardPatchOp,
  type BookCardColor,
  type FileWriteSnapshot
} from "../../shared/types";
import type { VaultBookAdapter } from "../book/vault-book-adapter";
import {
  abortStagedIfClean,
  assertActiveTurnIfManuscript,
  assertManuscriptSnapshotGuard,
  buildBeforeRenameGuard,
  buildBeforeWriteGuard,
  collectBoardLinkedWarnings,
  finishBookWrite
} from "./mcp-book-write-helpers";

export interface ReferenceProvider {
  search(args: {
    query: string;
    mode?: string;
    workIds?: string[];
    categories?: string[];
  }): Promise<unknown> | unknown;
  getResult(args: { jobId: string }): Promise<unknown> | unknown;
  getCard(args: { workId?: string; cardId: string }): Promise<unknown> | unknown;
  readRange(args: {
    workId?: string;
    volumeId: string;
    revisionId?: string;
    start?: string;
    end?: string;
  }): Promise<unknown> | unknown;
}

export interface BookToolExecutionContext {
  adapter: VaultBookAdapter | null;
  referenceProvider?: ReferenceProvider | null;
  allowManuscriptWrite?: boolean;
  isTurnActive?: () => boolean;
  recordManuscriptSnapshot?: (params: {
    bookRoot: string;
    relPath: string;
    content: string;
  }) => void;
  stageWriteCheckpoint?: (
    meta: {
      opKind?: "write" | "rename";
      relPath: string;
      renamedFrom?: string;
      tempRenamePath?: string;
      existedBefore: boolean;
      beforeContent: string;
      afterContent: string;
      relatedFiles?: AssistantCheckpointRelatedFile[];
    },
    summary: string
  ) => { changeId: string };
  abortWriteCheckpoint?: (changeId: string) => void;
  onFileRenamed?: (info: {
    oldRelPath: string;
    newRelPath: string;
    relatedFiles?: AssistantCheckpointRelatedFile[];
  }) => void;
  readSkillFile?: (
    skillId: string,
    filePath?: string
  ) =>
    | { skillId: string; filePath: string; files: string[]; content: string }
    | Promise<{ skillId: string; filePath: string; files: string[]; content: string }>;
  onWriteSnapshot?: (
    snapshot: FileWriteSnapshot,
    summary: string,
    stagedChangeId?: string
  ) => { changeId: string };
}

function emptyReferenceNotice(toolName: string): Record<string, unknown> {
  return {
    available: false,
    tool: toolName,
    hits: [],
    message:
      "当前尚未导入本地参考书架资料（Milestone 5 将接入参考书架 FTS5 全文检索；当前可正常使用本书设定、看板及联网搜索工具）。"
  };
}

export async function executeBookDomainTool(
  ctx: BookToolExecutionContext,
  name: string,
  args: Record<string, unknown>
): Promise<{ handled: boolean; result?: unknown }> {
  const requireAdapter = (): VaultBookAdapter => {
    if (!ctx.adapter) {
      throw new Error("当前未绑定具体作品目录，请先在工作区打开或选择一本小说。");
    }
    return ctx.adapter;
  };

  switch (name) {
    case "book_list_files":
      return { handled: true, result: requireAdapter().listWorkspaceFiles() };

    case "book_read_file":
      return { handled: true, result: requireAdapter().readBookFile(String(args.path ?? "")) };

    case "book_write_file": {
      const adapter = requireAdapter();
      const targetPath = String(args.path ?? "");
      const allowManuscriptWrite = assertActiveTurnIfManuscript(ctx, targetPath);
      let stagedChangeId: string | undefined;
      try {
        const diff = adapter.writeMaterialFile(targetPath, String(args.content ?? ""), {
          allowManuscriptWrite,
          onBeforeWrite: buildBeforeWriteGuard(ctx, adapter, args.summary, (id) => {
            stagedChangeId = id;
          })
        });
        return finishBookWrite(
          ctx,
          diff,
          args.summary,
          `${diff.existedBefore ? "更新" : "新建"} ${diff.relPath}`,
          { existedBefore: diff.existedBefore },
          stagedChangeId
        );
      } catch (err) {
        abortStagedIfClean(ctx, stagedChangeId, err);
        throw err;
      }
    }

    case "book_patch_file": {
      const adapter = requireAdapter();
      const targetPath = String(args.path ?? "");
      const allowManuscriptWrite = assertActiveTurnIfManuscript(ctx, targetPath);
      let stagedChangeId: string | undefined;
      try {
        const diff = adapter.patchMaterialFile(
          targetPath,
          String(args.target ?? ""),
          String(args.replacement ?? ""),
          {
            allowManuscriptWrite,
            onBeforeWrite: buildBeforeWriteGuard(ctx, adapter, args.summary, (id) => {
              stagedChangeId = id;
            })
          }
        );
        return finishBookWrite(
          ctx,
          diff,
          args.summary,
          `修补 ${diff.relPath}`,
          { existedBefore: diff.existedBefore },
          stagedChangeId
        );
      } catch (err) {
        abortStagedIfClean(ctx, stagedChangeId, err);
        throw err;
      }
    }

    case "book_rename_file": {
      const adapter = requireAdapter();
      const targetPath = String(args.path ?? "");
      const newTitle = String(args.newTitle ?? "");
      const allowManuscriptWrite = assertActiveTurnIfManuscript(ctx, targetPath);
      let stagedChangeId: string | undefined;
      try {
        const diff = adapter.renameBookFile(targetPath, newTitle, {
          allowManuscriptWrite,
          onBeforeRename: buildBeforeRenameGuard(ctx, adapter, args.summary, (id) => {
            stagedChangeId = id;
          }),
          onBeforeWrite: (info) =>
            assertManuscriptSnapshotGuard(
              ctx,
              adapter,
              info.relPath,
              info.beforeContent,
              info.existedBefore
            )
        });
        if (diff.renamedFrom === diff.relPath) {
          if (stagedChangeId) ctx.abortWriteCheckpoint?.(stagedChangeId);
          return {
            handled: true,
            result: {
              ok: true,
              unchanged: true,
              relPath: diff.relPath,
              renamedFrom: diff.renamedFrom,
              addedLines: 0,
              removedLines: 0
            }
          };
        }
        const res = finishBookWrite(
          ctx,
          diff,
          args.summary,
          `重命名 ${diff.renamedFrom ?? targetPath} → ${diff.relPath}`,
          {
            renamedFrom: diff.renamedFrom,
            relatedFilesCount: diff.relatedFiles?.length ?? 0
          },
          stagedChangeId
        );
        ctx.onFileRenamed?.({
          oldRelPath: diff.renamedFrom ?? targetPath,
          newRelPath: diff.relPath,
          relatedFiles: diff.relatedFiles
        });
        return res;
      } catch (err) {
        abortStagedIfClean(ctx, stagedChangeId, err);
        throw err;
      }
    }

    case "skill_read": {
      const skillId = String(args.skillId ?? "").trim();
      if (!skillId) throw new Error("缺少 skillId");
      if (!ctx.readSkillFile) {
        throw new Error("当前会话未挂载技能读取上下文");
      }
      const filePath =
        typeof args.filePath === "string" && args.filePath.trim() ? args.filePath.trim() : undefined;
      return { handled: true, result: await ctx.readSkillFile(skillId, filePath) };
    }

    case "memory_read":
      return { handled: true, result: requireAdapter().readMemory() };

    case "memory_write": {
      const text = String(args.text ?? "");
      if (!text.trim()) {
        throw new Error("AGENTS.md 记忆内容不能为空");
      }
      const diff = requireAdapter().writeMaterialFile("AGENTS.md", text);
      return finishBookWrite(ctx, diff, args.summary, "更新 AGENTS.md 长期记忆");
    }

    case "log_read": {
      const limit =
        typeof args.limitEntries === "number" && Number.isInteger(args.limitEntries)
          ? args.limitEntries
          : undefined;
      return { handled: true, result: requireAdapter().readLog({ limitEntries: limit }) };
    }

    case "log_append": {
      const title = String(args.title ?? "");
      const content = String(args.content ?? "");
      const res = requireAdapter().appendLog({ title, content });
      return finishBookWrite(ctx, res, undefined, `追加创作日志 · ${title.trim()}`, {
        entry: res.entry
      });
    }

    case "board_read":
      return { handled: true, result: requireAdapter().readBoard() };

    case "board_write": {
      const adapter = requireAdapter();
      const diff = adapter.writeBoard(args.board);
      const warnings = collectBoardLinkedWarnings(adapter, adapter.readBoard());
      return finishBookWrite(ctx, diff, args.summary, "更新故事看板配置", { warnings });
    }

    case "board_patch": {
      const adapter = requireAdapter();
      const ops = Array.isArray(args.ops) ? (args.ops as BoardPatchOp[]) : [];
      const res = adapter.patchBoard(ops);
      const warnings = collectBoardLinkedWarnings(adapter, res.board);
      return finishBookWrite(ctx, res, args.summary, "增量更新故事看板", { warnings });
    }

    case "card_list": {
      const adapter = requireAdapter();
      const allCards = adapter.readCards().cards;
      const q = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
      const tag = typeof args.tag === "string" ? args.tag.trim().toLowerCase() : "";
      const color = isBookCardColor(args.color) ? args.color : undefined;
      const limit =
        typeof args.limit === "number" && Number.isFinite(args.limit)
          ? Math.min(200, Math.max(1, Math.trunc(args.limit)))
          : 50;

      const filtered = allCards.filter((card) => {
        if (color && card.color !== color) return false;
        if (tag && !card.tags.some((t) => t.toLowerCase() === tag)) return false;
        if (q) {
          const hay = `${card.title}\n${card.content}\n${card.tags.join(" ")}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
      return {
        handled: true,
        result: {
          total: filtered.length,
          cards: filtered.slice(0, limit)
        }
      };
    }

    case "card_read": {
      const adapter = requireAdapter();
      const id = String(args.id ?? "").trim();
      if (!id) throw new Error("缺少卡片 id");
      const card = adapter.readCards().cards.find((c) => c.id === id);
      if (!card) {
        throw new Error(`找不到指定卡片: ${id}`);
      }
      return { handled: true, result: card };
    }

    case "card_create": {
      const adapter = requireAdapter();
      const title = String(args.title ?? "").trim();
      if (!title) throw new Error("卡片标题不能为空");
      const color: BookCardColor | undefined = isBookCardColor(args.color) ? args.color : undefined;
      const tags = Array.isArray(args.tags) ? args.tags.map(String) : undefined;
      const res = adapter.upsertCard({
        title,
        ...(typeof args.content === "string" ? { content: args.content } : {}),
        ...(color ? { color } : {}),
        ...(tags ? { tags } : {}),
        ...(typeof args.pinnedTop === "boolean" ? { pinnedTop: args.pinnedTop } : {}),
        origin: { kind: "manual" }
      });
      return finishBookWrite(ctx, res, args.summary, `新建卡片 · ${res.card.title}`, {
        card: res.card
      });
    }

    case "card_update": {
      const adapter = requireAdapter();
      const id = String(args.id ?? "").trim();
      if (!id) throw new Error("缺少卡片 id");
      const existing = adapter.readCards().cards.find((c) => c.id === id);
      if (!existing) {
        throw new Error(`找不到指定卡片: ${id}`);
      }
      const nextTitle =
        typeof args.title === "string" && args.title.trim() ? args.title.trim() : existing.title;
      const color: BookCardColor | undefined = isBookCardColor(args.color) ? args.color : undefined;
      const tags = Array.isArray(args.tags) ? args.tags.map(String) : undefined;
      const res = adapter.upsertCard({
        id,
        title: nextTitle,
        ...(typeof args.content === "string" ? { content: args.content } : {}),
        ...(color ? { color } : {}),
        ...(tags ? { tags } : {}),
        ...(typeof args.pinnedTop === "boolean" ? { pinnedTop: args.pinnedTop } : {})
      });
      return finishBookWrite(ctx, res, args.summary, `更新卡片 · ${res.card.title}`, {
        card: res.card
      });
    }

    case "card_delete": {
      const adapter = requireAdapter();
      const id = String(args.id ?? "").trim();
      if (!id) throw new Error("缺少卡片 id");
      const res = adapter.deleteCard(id);
      if (!res.deleted) {
        throw new Error(`找不到指定卡片: ${id}`);
      }
      return finishBookWrite(ctx, res, args.summary, `删除卡片 · ${id}`, {
        deleted: true,
        id
      });
    }

    case "reference_search": {
      const query = String(args.query ?? "").trim();
      if (!query || query.length > 1000) throw new Error("检索词无效");
      if (!ctx.referenceProvider) return { handled: true, result: emptyReferenceNotice("reference_search") };
      return {
        handled: true,
        result: await ctx.referenceProvider.search({
          query,
          mode: typeof args.mode === "string" ? args.mode : "local",
          workIds: Array.isArray(args.workIds) ? args.workIds.map(String) : undefined,
          categories: Array.isArray(args.categories) ? args.categories.map(String) : undefined
        })
      };
    }

    case "reference_result": {
      const jobId = String(args.jobId ?? "").trim();
      if (!jobId) throw new Error("缺少 jobId");
      if (!ctx.referenceProvider) return { handled: true, result: emptyReferenceNotice("reference_result") };
      return { handled: true, result: await ctx.referenceProvider.getResult({ jobId }) };
    }

    case "reference_card": {
      const cardId = String(args.cardId ?? "").trim();
      if (!cardId) throw new Error("缺少 cardId");
      if (!ctx.referenceProvider) return { handled: true, result: emptyReferenceNotice("reference_card") };
      return {
        handled: true,
        result: await ctx.referenceProvider.getCard({
          workId: typeof args.workId === "string" ? args.workId : undefined,
          cardId
        })
      };
    }

    case "reference_read": {
      const volumeId = String(args.volumeId ?? "").trim();
      if (!volumeId) throw new Error("缺少 volumeId");
      if (!ctx.referenceProvider) return { handled: true, result: emptyReferenceNotice("reference_read") };
      return {
        handled: true,
        result: await ctx.referenceProvider.readRange({
          workId: typeof args.workId === "string" ? args.workId : undefined,
          volumeId,
          revisionId: typeof args.revisionId === "string" ? args.revisionId : undefined,
          start: typeof args.start === "string" ? args.start : undefined,
          end: typeof args.end === "string" ? args.end : undefined
        })
      };
    }

    default:
      return { handled: false };
  }
}

import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type {
  AssistantFileChange,
  AssistantMessage,
  AssistantRuntimeState,
  KbCitation,
  ReferenceSearchResult
} from "../../shared/types";
import { formatHistoryMessages, parseCompactPayload } from "./assistant-context";
import type { AssistantCommandDeps, BookEntry } from "./assistant-types";
import { executeBookMcpTool } from "./mcp-tools";
import { runPiAssistantTurn } from "./pi-assistant-runner";

export async function handleAssistantSlashCommand(
  deps: AssistantCommandDeps,
  entry: BookEntry,
  trimmed: string
): Promise<AssistantRuntimeState | null> {
  const [cmdRaw, ...rest] = trimmed.split(/\s+/);
  const cmd = cmdRaw.toLowerCase();
  const argText = rest.join(" ").trim();
  const thread = entry.store.getActiveThread();

  if (cmd === "/status") {
    const statePreview = deps.buildRuntimeState(entry);
    const skills = deps.skillsManager.getEnabledSkillIds(entry.bookKey);
    const msg: AssistantMessage = {
      id: randomUUID(),
      kind: "system",
      role: "system",
      createdAt: new Date().toISOString(),
      text: [
        "当前状态：",
        `- 作品：《${entry.bookTitle}》`,
        `- 助手通道：${statePreview.activeChannelLabel ?? statePreview.resolvedHarness}`,
        `- 当前模型：${statePreview.activeModel}`,
        `- 已启用技能包：${skills.length} 个`,
        `- 当前会话消息数：${thread.messages.length}`
      ].join("\n")
    };
    thread.messages.push(msg);
    entry.store.saveThread(thread);
    const state = deps.buildRuntimeState(entry);
    deps.emit({ bookKey: entry.bookKey, type: "done", state });
    return state;
  }

  if (cmd === "/memory") {
    if (!entry.adapter) throw new Error("请先打开具体作品，再查看或更新 AGENTS.md。");
    if (argText) {
      const diff = entry.adapter.writeMaterialFile("AGENTS.md", argText);
      const fileChange = deps.recordCheckpoint(entry, diff, "通过 /memory 更新 AGENTS.md");
      thread.messages.push({
        id: randomUUID(),
        kind: "system",
        role: "system",
        createdAt: new Date().toISOString(),
        text: "已更新本书 AGENTS.md。",
        fileChanges: [fileChange]
      });
    } else {
      thread.messages.push({
        id: randomUUID(),
        kind: "system",
        role: "system",
        createdAt: new Date().toISOString(),
        text: `### AGENTS.md\n\n${entry.adapter.readMemory()}`
      });
    }
    entry.store.saveThread(thread);
    const state = deps.buildRuntimeState(entry);
    deps.emit({ bookKey: entry.bookKey, type: "done", state });
    return state;
  }

  if (cmd === "/log") {
    if (!entry.adapter) throw new Error("请先打开具体作品，再查看创作日志。");
    const log = entry.adapter.readLog({ limitEntries: 5 });
    thread.messages.push({
      id: randomUUID(),
      kind: "system",
      role: "system",
      createdAt: new Date().toISOString(),
      text: log.entries.length > 0 ? `### 最近创作日志\n\n${log.text}` : "当前创作日志为空。"
    });
    entry.store.saveThread(thread);
    const state = deps.buildRuntimeState(entry);
    deps.emit({ bookKey: entry.bookKey, type: "done", state });
    return state;
  }

  if (cmd === "/init") {
    if (!entry.adapter) throw new Error("请先打开具体作品，再初始化创作工作区记忆。");
    const files = entry.adapter.listWorkspaceFiles();
    const mem = entry.adapter.readMemory();
    if (!existsSync(entry.adapter.agentsMdPath)) {
      entry.adapter.writeMemory(mem);
    }
    thread.messages.push({
      id: randomUUID(),
      kind: "system",
      role: "system",
      createdAt: new Date().toISOString(),
      text: `已检查《${entry.bookTitle}》工作区结构：现有设定文档 ${files.materials.length} 份、正文章节 ${files.chapters.length} 章，AGENTS.md 已就绪。`
    });
    entry.store.saveThread(thread);
    const state = deps.buildRuntimeState(entry);
    deps.emit({ bookKey: entry.bookKey, type: "done", state });
    return state;
  }

  if (cmd === "/search") {
    const queryText = argText || "核心设定";
    const rawResult = await executeBookMcpTool(
      deps.createToolContext(entry),
      "reference_search",
      { query: queryText, mode: "local" }
    );
    const searchRes = isReferenceSearchResult(rawResult) ? rawResult : undefined;
    const summaryText = searchRes
      ? searchRes.hits.length > 0
        ? `参考书架检索「${searchRes.query}」命中 ${searchRes.hits.length} 条结果（点击下方卡片可精读前后文并引用到对话）：`
        : searchRes.message || `参考书架中未检索到「${searchRes.query}」相关内容。`
      : typeof (rawResult as Record<string, unknown>)?.message === "string"
        ? ((rawResult as Record<string, unknown>).message as string)
        : JSON.stringify(rawResult, null, 2);

    thread.messages.push({
      id: randomUUID(),
      kind: "chat",
      role: "user",
      createdAt: new Date().toISOString(),
      text: trimmed
    });
    thread.messages.push({
      id: randomUUID(),
      kind: "chat",
      role: "assistant",
      createdAt: new Date().toISOString(),
      text: summaryText,
      ...(searchRes ? { referenceSearch: searchRes } : {})
    });
    entry.store.saveThread(thread);
    const state = deps.buildRuntimeState(entry);
    deps.emit({ bookKey: entry.bookKey, type: "done", state });
    return state;
  }

  if (cmd === "/clear") {
    if (entry.adapter && thread.messages.some((m) => m.kind !== "compact")) {
      const userTopics = thread.messages
        .filter((m) => m.role === "user")
        .slice(-4)
        .map((m) => `- ${m.text.replace(/\s+/g, " ").slice(0, 80)}`);
      const logRes = entry.adapter.appendLog({
        title: thread.title !== "新对话" ? thread.title : "阶段讨论归档",
        content: userTopics.length ? userTopics.join("\n") : "- 归档当前对话并开启新线程。"
      });
      deps.recordCheckpoint(entry, logRes, "通过 /clear 归档创作日志");
    }
    return deps.newThread(entry);
  }

  if (cmd === "/compact") {
    return compactAssistantThread(deps, entry, argText);
  }

  return null;
}

async function compactAssistantThread(
  deps: AssistantCommandDeps,
  entry: BookEntry,
  instructions: string
): Promise<AssistantRuntimeState> {
  const thread = entry.store.getActiveThread();
  const nonCompact = thread.messages.filter((m) => m.kind !== "compact");
  if (nonCompact.length === 0) {
    return deps.buildRuntimeState(entry);
  }

  const conn = deps.resolveCompactConnection?.() ?? deps.providerManager.resolveConnection();
  const history = formatHistoryMessages(thread.messages, thread.compactedSummary);
  let summaryRaw = "";
  const apiKeyOptional = Boolean(
    conn && ("apiKeyOptional" in conn ? conn.apiKeyOptional : conn.preset?.apiKeyOptional)
  );

  if (conn && (conn.hasApiKey || apiKeyOptional)) {
    const ctrl = new AbortController();
    const timeoutId = setTimeout(() => ctrl.abort(new Error("会话压缩请求超时")), 60_000);
    timeoutId.unref?.();
    const onParentAbort = () => ctrl.abort(deps.signal?.reason);
    if (deps.signal?.aborted) {
      ctrl.abort(deps.signal.reason);
    } else {
      deps.signal?.addEventListener("abort", onParentAbort, { once: true });
    }
    try {
      const res = await runPiAssistantTurn({
        connection: conn,
        systemPrompt:
          '你是小说创作工作台的上下文压缩助手。请输出纯 JSON：{"summary":"简洁 Markdown 概括已确认设定、剧情决策与待办（<=800字）","logTitle":"简短阶段标题（<=18字）","logBullets":"- 要点1\\n- 要点2"}。禁止编造。',
        historyMessages: [],
        userPrompt: `作品：《${entry.bookTitle}》${instructions ? `\n额外要求：${instructions}` : ""}\n\n历史对话：\n${history.map((h) => `${h.role}: ${h.content}`).join("\n\n")}`,
        toolContext: { adapter: null },
        signal: ctrl.signal,
        disableTools: true,
        maxToolRounds: 1,
        onDelta: () => {},
        onThought: () => {},
        onToolStep: () => {}
      });
      summaryRaw = res.text;
    } catch {
      if (deps.signal?.aborted) {
        throw new Error("已停止会话压缩");
      }
      summaryRaw = "";
    } finally {
      clearTimeout(timeoutId);
      deps.signal?.removeEventListener("abort", onParentAbort);
    }
  }

  if (!summaryRaw) {
    summaryRaw = thread.messages
      .filter((m) => m.role === "user" || m.role === "assistant")
      .slice(-6)
      .map((m) => `- ${m.role === "user" ? "作者" : "助手"}：${m.text.replace(/\s+/g, " ").slice(0, 90)}`)
      .join("\n");
  }

  const parsed = parseCompactPayload(summaryRaw, "会话压缩归档");
  let fileChange: AssistantFileChange | undefined;
  if (entry.adapter) {
    const logSnap = entry.adapter.appendLog({
      title: parsed.logTitle,
      content: parsed.logBullets
    });
    fileChange = deps.recordCheckpoint(entry, logSnap, `会话压缩归档 · ${parsed.logTitle}`);
  }

  // Preserve KB citation provenance across compaction (preferring explicit tool_read evidence)
  const citationMap = new Map<string, KbCitation>();
  for (const msg of thread.messages) {
    if (!msg.kbCitations?.length) continue;
    for (const cit of msg.kbCitations) {
      const key = `${cit.docId}:${cit.paragraphStart}-${cit.paragraphEnd}`;
      const existing = citationMap.get(key);
      if (!existing || (cit.source === "tool_read" && existing.source !== "tool_read")) {
        citationMap.set(key, { ...cit });
      }
    }
  }
  const preservedCitations = Array.from(citationMap.values())
    .sort((a, b) => (a.source === "tool_read" ? 0 : 1) - (b.source === "tool_read" ? 0 : 1))
    .slice(0, 12);

  await deps.closeEntryAcp(entry);
  thread.acpSessionId = null;
  thread.compactedSummary = parsed.summary;
  thread.messages = [
    {
      id: randomUUID(),
      kind: "compact",
      role: "system",
      text: parsed.summary,
      createdAt: new Date().toISOString(),
      ...(fileChange ? { fileChanges: [fileChange] } : {}),
      ...(preservedCitations.length > 0 ? { kbCitations: preservedCitations } : {})
    }
  ];
  entry.store.saveThread(thread);
  const state = deps.buildRuntimeState(entry);
  deps.emit({ bookKey: entry.bookKey, type: "done", state });
  return state;
}

function isReferenceSearchResult(value: unknown): value is ReferenceSearchResult {
  if (!value || typeof value !== "object") return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.available === "boolean" &&
    typeof rec.jobId === "string" &&
    typeof rec.query === "string" &&
    Array.isArray(rec.hits)
  );
}

import type { AssistantMessage } from "../../shared/types";

export const HANDOFF_TRIGGER_MIN_CHAT_MESSAGES = 1;
export const HANDOFF_KEEP_RECENT_COUNT = 6;
export const MAX_HANDOFF_CONTEXT_CHARS = 3_200;
export const MAX_HANDOFF_SUMMARY_CHARS = 800;

const WRITE_TOOL_NAME_RE = /(?:write|edit|patch|delete|remove|move|rename|append|restore)/i;

export interface BuildHandoffInput {
  previousTargetSignature?: string;
  previousTargetLabel?: string;
  nextTargetSignature: string;
  nextTargetLabel: string;
  messages: readonly AssistantMessage[];
  compactedSummary?: string;
}

export interface BuildHandoffResult {
  triggered: boolean;
  handoffXml: string;
  summaryText: string;
  retainedMessages: AssistantMessage[];
  omittedCount: number;
  fromLabel: string;
  toLabel: string;
}

export function escapeXmlText(raw: string): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function escapeXmlAttr(raw: string): string {
  return escapeXmlText(raw).replace(/"/g, "&quot;");
}

function compactText(raw: string, maxLen: number): string {
  const clean = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1))}…`;
}

function summarizeTouchedFiles(
  messages: readonly AssistantMessage[],
  maxChars: number,
  escapeXml = true
): string {
  const readPaths: string[] = [];
  const readSet = new Set<string>();
  const modStats = new Map<
    string,
    { added: number; removed: number; activeCount: number; totalCount: number }
  >();

  for (const msg of messages) {
    if (Array.isArray(msg.toolSteps)) {
      for (const step of msg.toolSteps) {
        const path = step.targetPath?.trim();
        if (!path || WRITE_TOOL_NAME_RE.test(step.tool)) continue;
        if (!readSet.has(path)) {
          readSet.add(path);
          readPaths.push(path);
        }
      }
    }
    if (Array.isArray(msg.fileChanges)) {
      for (const ch of msg.fileChanges) {
        const path = ch.relPath?.trim();
        if (!path) continue;
        const prev = modStats.get(path) ?? { added: 0, removed: 0, activeCount: 0, totalCount: 0 };
        prev.added += ch.addedLines || 0;
        prev.removed += ch.removedLines || 0;
        prev.totalCount += 1;
        if (!ch.undone) prev.activeCount += 1;
        modStats.set(path, prev);
      }
    }
  }

  const formatPath = (p: string) => (escapeXml ? escapeXmlText(p) : p);
  const lines: string[] = [];
  if (readPaths.length > 0) {
    const formattedReads = readPaths.slice(0, 12).map(formatPath);
    const suffix = readPaths.length > 12 ? ` 等 ${readPaths.length} 项` : "";
    lines.push(`- 已读：${formattedReads.join("、")}${suffix}`);
  }
  if (modStats.size > 0) {
    const items: string[] = [];
    for (const [path, st] of modStats.entries()) {
      const undoneNote = st.activeCount === 0 && st.totalCount > 0 ? ", 已撤回" : "";
      items.push(`${formatPath(path)} (+${st.added}/-${st.removed}${undoneNote})`);
      if (items.length >= 10) break;
    }
    const suffix = modStats.size > 10 ? ` 等 ${modStats.size} 项` : "";
    lines.push(`- 已改：${items.join("、")}${suffix}`);
  }
  if (lines.length === 0) {
    lines.push("- 暂无文件读写记录");
  }

  const joined = lines.join("\n");
  return joined.length <= maxChars ? joined : `${joined.slice(0, Math.max(1, maxChars - 1))}…`;
}

function summarizeKbReferences(
  messages: readonly AssistantMessage[],
  maxChars: number,
  escapeXml = true
): string {
  const byDocId = new Map<string, { title: string; mountName: string; relPath: string; isRead: boolean }>();
  for (const msg of messages) {
    if (!Array.isArray(msg.kbCitations)) continue;
    for (const cit of msg.kbCitations) {
      const id = cit.docId?.trim() || `${cit.mountName}:${cit.relPath}`;
      const existing = byDocId.get(id);
      const isRead = cit.source === "tool_read";
      if (!existing || (isRead && !existing.isRead)) {
        byDocId.set(id, {
          title: cit.title || cit.relPath,
          mountName: cit.mountName || "知识库",
          relPath: cit.relPath || "",
          isRead
        });
      }
    }
  }

  if (byDocId.size === 0) {
    return "暂无知识库引用";
  }

  const fmt = (raw: string) => (escapeXml ? escapeXmlText(raw) : raw);
  const parts: string[] = [];
  for (const item of byDocId.values()) {
    const entry = `${fmt(item.mountName)}/${fmt(item.title)}${
      item.relPath ? ` (${fmt(item.relPath)})` : ""
    }`;
    parts.push(entry);
    if (parts.length >= 8) break;
  }
  const joined = parts.join("；");
  return joined.length <= maxChars ? joined : `${joined.slice(0, Math.max(1, maxChars - 1))}…`;
}

function buildPriorTurnsDigest(
  sourceMessages: readonly AssistantMessage[],
  budgetChars: number
): string {
  if (sourceMessages.length === 0 || budgetChars <= 20) return "";
  const lines: string[] = [];
  let used = 0;
  let turnIndex = 0;

  for (let i = 0; i < sourceMessages.length; i++) {
    const m = sourceMessages[i];
    if (m.role === "user") turnIndex += 1;
    const roleLabel = m.role === "user" ? `第${Math.max(1, turnIndex)}轮·作者` : "助手";
    const snippet = escapeXmlText(compactText(m.text, 140));
    if (!snippet) continue;
    const line = `- ${roleLabel}：${snippet}`;
    const addLen = line.length + (lines.length > 0 ? 1 : 0);
    if (used + addLen > budgetChars) {
      const remaining = sourceMessages.length - i;
      const tailNote = `- （另有 ${remaining} 条消息已省略）`;
      if (used + tailNote.length + 1 <= budgetChars) {
        lines.push(tailNote);
      }
      break;
    }
    lines.push(line);
    used += addLen;
  }

  if (lines.length === 0 && sourceMessages.length > 0) {
    const fallback = `- 共 ${sourceMessages.length} 条历史消息已摘要交接`;
    return fallback.slice(0, budgetChars);
  }
  return lines.join("\n");
}

function buildPlainHandoffSummary(params: {
  plainGoal: string;
  chatMessages: readonly AssistantMessage[];
  omittedCount: number;
  allMessages: readonly AssistantMessage[];
}): string {
  const bullets: string[] = [];
  bullets.push(`• 对话目标：${compactText(params.plainGoal, 160)}`);

  const recentSnippetSource = params.chatMessages.slice(-2);
  const recentSnippets = recentSnippetSource
    .map((m) => `${m.role === "user" ? "作者" : "助手"}：${compactText(m.text, 80)}`)
    .filter(Boolean);
  const turnHeader =
    params.omittedCount > 0
      ? `共 ${params.chatMessages.length} 条对话（保留近期 ${params.chatMessages.length - params.omittedCount} 条，归档摘要 ${params.omittedCount} 条）`
      : `共 ${params.chatMessages.length} 条对话（已完整衔接）`;
  bullets.push(
    recentSnippets.length > 0
      ? `• 近期脉络（${turnHeader}）：${recentSnippets.join(" / ")}`
      : `• 近期脉络：${turnHeader}`
  );

  const touchedPlain = summarizeTouchedFiles(params.allMessages, 220, false)
    .replace(/^- /gm, "")
    .replace(/\n+/g, "；");
  bullets.push(`• 涉及文件：${touchedPlain}`);

  const kbPlain = summarizeKbReferences(params.allMessages, 180, false);
  if (kbPlain !== "暂无知识库引用") {
    bullets.push(`• 知识库引用：${kbPlain}`);
  }

  const joined = bullets.join("\n");
  if (joined.length <= MAX_HANDOFF_SUMMARY_CHARS) {
    return joined;
  }
  return `${joined.slice(0, MAX_HANDOFF_SUMMARY_CHARS - 1)}…`;
}

function assembleHandoffXml(params: {
  fromLabel: string;
  toLabel: string;
  goalText: string;
  digestText: string;
  touchedFilesText: string;
  kbRefsText: string;
}): string {
  return [
    `<handoff_context data_only="true" from="${escapeXmlAttr(params.fromLabel)}" to="${escapeXmlAttr(params.toLabel)}">`,
    `  <thread_goal>${params.goalText}</thread_goal>`,
    `  <prior_turns_digest>\n${params.digestText}\n  </prior_turns_digest>`,
    `  <touched_files>\n${params.touchedFilesText}\n  </touched_files>`,
    `  <kb_references>${params.kbRefsText}</kb_references>`,
    `</handoff_context>`
  ].join("\n");
}

/**
 * Deterministically assembles a zero-latency `<handoff_context>` block and human-readable
 * summary when switching channels or models mid-thread once >= 1 valid chat message exists.
 */
export function buildHandoffContext(input: BuildHandoffInput): BuildHandoffResult {
  const fromLabel = compactText(
    input.previousTargetLabel?.trim() || input.previousTargetSignature?.trim() || "上一模型",
    80
  );
  const toLabel = compactText(
    input.nextTargetLabel?.trim() || input.nextTargetSignature?.trim() || "当前模型",
    80
  );

  const chatMessages = input.messages.filter(
    (m) => m.kind === "chat" && (m.role === "user" || m.role === "assistant")
  );

  if (
    !input.previousTargetSignature ||
    input.previousTargetSignature === input.nextTargetSignature ||
    chatMessages.length < HANDOFF_TRIGGER_MIN_CHAT_MESSAGES
  ) {
    return {
      triggered: false,
      handoffXml: "",
      summaryText: "",
      retainedMessages: [...input.messages],
      omittedCount: 0,
      fromLabel,
      toLabel
    };
  }

  const splitIndex = Math.max(0, chatMessages.length - HANDOFF_KEEP_RECENT_COUNT);
  const omittedMessages = chatMessages.slice(0, splitIndex);
  const retainedMessages = chatMessages.slice(splitIndex);

  const firstUser = chatMessages.find((m) => m.role === "user");
  const plainGoalParts: string[] = [];
  const xmlGoalParts: string[] = [];
  if (firstUser?.text?.trim()) {
    const compacted = compactText(firstUser.text, 240);
    plainGoalParts.push(compacted);
    xmlGoalParts.push(escapeXmlText(compacted));
  }
  if (input.compactedSummary?.trim()) {
    const compacted = compactText(input.compactedSummary, 260);
    plainGoalParts.push(`早期压缩脉络：${compacted}`);
    xmlGoalParts.push(`早期压缩脉络：${escapeXmlText(compacted)}`);
  }
  const plainGoal = plainGoalParts.join(" | ") || "延续当前会话创作讨论";
  const goalText = xmlGoalParts.join(" | ") || "延续当前会话创作讨论";

  const touchedFilesText = summarizeTouchedFiles(input.messages, 650, true);
  const kbRefsText = summarizeKbReferences(input.messages, 450, true);
  const digestSource = omittedMessages.length > 0 ? omittedMessages : chatMessages;

  const emptyEnvelope = assembleHandoffXml({
    fromLabel,
    toLabel,
    goalText,
    digestText: "",
    touchedFilesText,
    kbRefsText
  });
  const digestBudget = Math.max(0, MAX_HANDOFF_CONTEXT_CHARS - emptyEnvelope.length);
  let digestText = buildPriorTurnsDigest(digestSource, digestBudget);
  let xml = assembleHandoffXml({
    fromLabel,
    toLabel,
    goalText,
    digestText,
    touchedFilesText,
    kbRefsText
  });

  if (xml.length > MAX_HANDOFF_CONTEXT_CHARS) {
    const excess = xml.length - MAX_HANDOFF_CONTEXT_CHARS;
    digestText = digestText.slice(0, Math.max(0, digestText.length - excess));
    xml = assembleHandoffXml({
      fromLabel,
      toLabel,
      goalText,
      digestText,
      touchedFilesText,
      kbRefsText
    });
  }

  if (xml.length > MAX_HANDOFF_CONTEXT_CHARS) {
    const fixedShell = assembleHandoffXml({
      fromLabel,
      toLabel,
      goalText: "",
      digestText: "",
      touchedFilesText: "- 已摘要",
      kbRefsText: "暂无"
    });
    const availGoal = Math.max(0, MAX_HANDOFF_CONTEXT_CHARS - fixedShell.length);
    const trimmedGoal = escapeXmlText(
      compactText(firstUser?.text || "延续当前会话", Math.max(12, Math.floor(availGoal / 6)))
    ).slice(0, availGoal);
    xml = assembleHandoffXml({
      fromLabel,
      toLabel,
      goalText: trimmedGoal,
      digestText: "",
      touchedFilesText: "- 已摘要",
      kbRefsText: "暂无"
    });
  }

  const summaryText = buildPlainHandoffSummary({
    plainGoal,
    chatMessages,
    omittedCount: omittedMessages.length,
    allMessages: input.messages
  });

  return {
    triggered: true,
    handoffXml: xml,
    summaryText,
    retainedMessages,
    omittedCount: omittedMessages.length,
    fromLabel,
    toLabel
  };
}

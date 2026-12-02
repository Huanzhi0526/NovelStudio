import type { AssistantMessage } from "../../shared/types";

export const HANDOFF_TRIGGER_MIN_CHAT_MESSAGES = 8;
export const HANDOFF_KEEP_RECENT_COUNT = 6;
export const MAX_HANDOFF_CONTEXT_CHARS = 3_200;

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

function summarizeTouchedFiles(messages: readonly AssistantMessage[], maxChars: number): string {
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

  const lines: string[] = [];
  if (readPaths.length > 0) {
    const escapedReads = readPaths.slice(0, 12).map((p) => escapeXmlText(p));
    const suffix = readPaths.length > 12 ? ` 等 ${readPaths.length} 项` : "";
    lines.push(`- 已读：${escapedReads.join("、")}${suffix}`);
  }
  if (modStats.size > 0) {
    const items: string[] = [];
    for (const [path, st] of modStats.entries()) {
      const undoneNote = st.activeCount === 0 && st.totalCount > 0 ? ", 已撤回" : "";
      items.push(`${escapeXmlText(path)} (+${st.added}/-${st.removed}${undoneNote})`);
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

function summarizeKbReferences(messages: readonly AssistantMessage[], maxChars: number): string {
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

  const parts: string[] = [];
  for (const item of byDocId.values()) {
    const entry = `${escapeXmlText(item.mountName)}/${escapeXmlText(item.title)}${
      item.relPath ? ` (${escapeXmlText(item.relPath)})` : ""
    }`;
    parts.push(entry);
    if (parts.length >= 8) break;
  }
  const joined = parts.join("；");
  return joined.length <= maxChars ? joined : `${joined.slice(0, Math.max(1, maxChars - 1))}…`;
}

function buildPriorTurnsDigest(
  omittedMessages: readonly AssistantMessage[],
  budgetChars: number
): string {
  if (omittedMessages.length === 0 || budgetChars <= 20) return "";
  const lines: string[] = [];
  let used = 0;
  let turnIndex = 0;

  for (let i = 0; i < omittedMessages.length; i++) {
    const m = omittedMessages[i];
    if (m.role === "user") turnIndex += 1;
    const roleLabel = m.role === "user" ? `第${Math.max(1, turnIndex)}轮·作者` : "助手";
    const snippet = escapeXmlText(compactText(m.text, 140));
    if (!snippet) continue;
    const line = `- ${roleLabel}：${snippet}`;
    const addLen = line.length + (lines.length > 0 ? 1 : 0);
    if (used + addLen > budgetChars) {
      const remaining = omittedMessages.length - i;
      const tailNote = `- （另有 ${remaining} 条早期消息已省略）`;
      if (used + tailNote.length + 1 <= budgetChars) {
        lines.push(tailNote);
      }
      break;
    }
    lines.push(line);
    used += addLen;
  }

  if (lines.length === 0 && omittedMessages.length > 0) {
    const fallback = `- 早期共 ${omittedMessages.length} 条消息已摘要交接`;
    return fallback.slice(0, budgetChars);
  }
  return lines.join("\n");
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
 * Deterministically assembles a zero-latency `<handoff_context>` block when switching
 * channels or models mid-thread once valid chat history exceeds 8 messages.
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
    chatMessages.length <= HANDOFF_TRIGGER_MIN_CHAT_MESSAGES
  ) {
    return {
      triggered: false,
      handoffXml: "",
      retainedMessages: [...input.messages],
      omittedCount: 0,
      fromLabel,
      toLabel
    };
  }

  const splitIndex = chatMessages.length - HANDOFF_KEEP_RECENT_COUNT;
  const omittedMessages = chatMessages.slice(0, splitIndex);
  const retainedMessages = chatMessages.slice(splitIndex);

  const firstUser = chatMessages.find((m) => m.role === "user");
  const goalParts: string[] = [];
  if (firstUser?.text?.trim()) {
    goalParts.push(escapeXmlText(compactText(firstUser.text, 240)));
  }
  if (input.compactedSummary?.trim()) {
    goalParts.push(`早期压缩脉络：${escapeXmlText(compactText(input.compactedSummary, 260))}`);
  }
  const goalText = goalParts.join(" | ") || "延续当前会话创作讨论";

  const touchedFilesText = summarizeTouchedFiles(input.messages, 650);
  const kbRefsText = summarizeKbReferences(input.messages, 450);

  const emptyEnvelope = assembleHandoffXml({
    fromLabel,
    toLabel,
    goalText,
    digestText: "",
    touchedFilesText,
    kbRefsText
  });
  const digestBudget = Math.max(0, MAX_HANDOFF_CONTEXT_CHARS - emptyEnvelope.length);
  let digestText = buildPriorTurnsDigest(omittedMessages, digestBudget);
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
    const trimmedGoal = escapeXmlText(compactText(firstUser?.text || "延续当前会话", Math.max(12, Math.floor(availGoal / 6)))).slice(
      0,
      availGoal
    );
    xml = assembleHandoffXml({
      fromLabel,
      toLabel,
      goalText: trimmedGoal,
      digestText: "",
      touchedFilesText: "- 已摘要",
      kbRefsText: "暂无"
    });
  }

  return {
    triggered: true,
    handoffXml: xml,
    retainedMessages,
    omittedCount: omittedMessages.length,
    fromLabel,
    toLabel
  };
}

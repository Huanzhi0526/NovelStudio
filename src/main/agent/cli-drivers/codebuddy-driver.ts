import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  CliInstanceInfo,
  CliModelOption,
  CliProbeResult
} from "../../../shared/types";
import type { AcpPermissionParams } from "../acp-client";
import { AcpGenericDriver } from "./acp-generic-driver";
import { hasMutatingOrShellRawInput, selectRejectOutcome } from "./acp-permission-guard";
import type { CliDriverTurnInput } from "./types";

export const CODEBUDDY_AUTH_HINT =
  "请在终端运行 codebuddy 完成腾讯云登录，或在 ~/.codebuddy/models.json 中配置自定义模型后重试";

const MAX_CODEBUDDY_MODELS_BYTES = 512 * 1024;

const NATIVE_MUTATING_OR_SHELL_KIND_RE =
  /^(?:edit|write|delete|execute|shell|terminal|bash|move|rename)$/i;

const NATIVE_MUTATING_OR_SHELL_NAME_RE =
  /(?:write|edit|multiedit|multi_edit|patch|delete|remove|unlink|rm|mv|move|rename|cp|copy|create|mkdir|truncate|chmod|chown|bash|sh|shell|exec|execute|run_command|terminal|notebook_edit|fs_write|file_write|str_replace)/i;

function readBoundedNoFollowUtf8(filePath: string, maxBytes: number): string | null {
  const openFlags = constants.O_RDONLY | (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0);
  let fd: number | null = null;
  try {
    fd = openSync(filePath, openFlags);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > maxBytes) return null;
    const buf = Buffer.allocUnsafe(maxBytes + 1);
    let total = 0;
    while (total <= maxBytes) {
      const n = readSync(fd, buf, total, maxBytes + 1 - total, null);
      if (n <= 0) break;
      total += n;
      if (total > maxBytes) return null;
    }
    return buf.subarray(0, total).toString("utf8");
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}

/**
 * Safely reads `<home>/.codebuddy/models.json` (<= 512 KiB) without following symlinks
 * and extracts ONLY public display fields (`id`, `name`). Never reads, retains, or exposes `apiKey` or `url`.
 */
export function readCodeBuddyCustomModels(
  env: NodeJS.ProcessEnv = process.env
): CliModelOption[] {
  const home = env.HOME || env.USERPROFILE || homedir();
  const codebuddyDir = join(home, ".codebuddy");
  const modelsPath = join(codebuddyDir, "models.json");
  if (!existsSync(modelsPath)) return [];

  try {
    const dirLst = lstatSync(codebuddyDir);
    if (dirLst.isSymbolicLink() || !dirLst.isDirectory()) return [];
    const fileLst = lstatSync(modelsPath);
    if (fileLst.isSymbolicLink() || !fileLst.isFile() || fileLst.size > MAX_CODEBUDDY_MODELS_BYTES) {
      return [];
    }
    const rawText = readBoundedNoFollowUtf8(modelsPath, MAX_CODEBUDDY_MODELS_BYTES);
    if (rawText === null) return [];
    const parsed = JSON.parse(rawText) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object" && Array.isArray((parsed as { models?: unknown }).models)
        ? (parsed as { models: unknown[] }).models
        : [];

    const out: CliModelOption[] = [];
    for (const item of list) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      const id =
        (typeof rec.id === "string" && rec.id.trim()) ||
        (typeof rec.modelId === "string" && rec.modelId.trim()) ||
        (typeof rec.model === "string" && rec.model.trim()) ||
        "";
      if (!id || out.some((m) => m.id === id)) continue;

      const rawName = typeof rec.name === "string" ? rec.name.trim() : "";
      const rawVendor = typeof rec.vendor === "string" ? rec.vendor.trim() : "";
      const displayName = rawName
        ? rawVendor && !rawName.includes(rawVendor)
          ? `${rawName} (${rawVendor})`
          : rawName
        : rawVendor
          ? `${id} (${rawVendor})`
          : id;

      out.push({
        id,
        name: displayName,
        source: "custom"
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function mergeCodeBuddyModels(
  probed: readonly CliModelOption[],
  custom: readonly CliModelOption[]
): CliModelOption[] {
  const out: CliModelOption[] = [...probed];
  for (const item of custom) {
    if (!item.id || out.some((m) => m.id === item.id)) continue;
    out.push(item);
  }
  return out;
}

/**
 * Identifies native local write/edit/delete/shell/terminal permission requests from CodeBuddy
 * without trusting self-reported MCP tool names for auto-approval.
 */
export function isCodeBuddyNativeMutatingOrShellRequest(params: AcpPermissionParams): boolean {
  const toolCall = params.toolCall;
  if (!toolCall) return false;
  if (hasMutatingOrShellRawInput(toolCall.rawInput)) return true;

  const kind = (toolCall.kind ?? "").trim();
  const name = (toolCall.name ?? "").trim();
  const title = (toolCall.title ?? "").trim();
  if (NATIVE_MUTATING_OR_SHELL_KIND_RE.test(kind)) return true;
  if (NATIVE_MUTATING_OR_SHELL_NAME_RE.test(kind)) return true;
  if (NATIVE_MUTATING_OR_SHELL_NAME_RE.test(name)) return true;
  if (NATIVE_MUTATING_OR_SHELL_NAME_RE.test(title)) return true;
  return false;
}

export class CodeBuddyCliDriver extends AcpGenericDriver {
  private readonly env: NodeJS.ProcessEnv;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    super(CODEBUDDY_AUTH_HINT);
    this.env = env;
  }

  override async probe(instance: CliInstanceInfo, signal?: AbortSignal): Promise<CliProbeResult> {
    const customModels = readCodeBuddyCustomModels(this.env);
    const base = await super.probe(instance, signal);
    const mergedModels = mergeCodeBuddyModels(base.models, customModels);
    const defaultModelId = base.defaultModelId ?? mergedModels[0]?.id;

    if (base.status === "auth_required") {
      return {
        ...base,
        authHint: CODEBUDDY_AUTH_HINT,
        models: mergedModels,
        defaultModelId
      };
    }

    if (base.status === "ready") {
      return {
        ...base,
        models: mergedModels,
        defaultModelId,
        message: mergedModels.length > 0 ? `已就绪 · ${mergedModels.length} 个模型` : base.message
      };
    }

    return {
      ...base,
      models: mergedModels,
      defaultModelId
    };
  }

  override async runChatTurn(input: CliDriverTurnInput): Promise<{ text: string; thought: string }> {
    const guardedInput: CliDriverTurnInput = {
      ...input,
      onPermissionRequest: async (params) => {
        if (isCodeBuddyNativeMutatingOrShellRequest(params)) {
          return selectRejectOutcome(params.options);
        }
        return input.onPermissionRequest(params);
      }
    };
    return super.runChatTurn(guardedInput);
  }
}

import type { IpcResult } from "../../shared/types";
import { BookConfigValidationError } from "../book/book-config-schema";
import { SandboxError } from "../book/book-sandbox-fs";
import { ExpansionContractError } from "../llm/expansion-contract";

export function toIpcError(err: unknown): { ok: false; error: string; code?: string } {
  if (
    err instanceof SandboxError ||
    err instanceof BookConfigValidationError ||
    err instanceof ExpansionContractError
  ) {
    return { ok: false, error: err.message, code: err.code };
  }
  if (err instanceof Error) {
    const withCode = err as Error & { code?: unknown };
    return {
      ok: false,
      error: err.message,
      ...(typeof withCode.code === "string" && withCode.code ? { code: withCode.code } : {})
    };
  }
  return { ok: false, error: String(err) };
}

export async function wrapIpc<T>(fn: () => Promise<T> | T): Promise<IpcResult<T>> {
  try {
    const data = await fn();
    return { ok: true, data };
  } catch (err) {
    return toIpcError(err);
  }
}

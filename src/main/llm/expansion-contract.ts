import type {
  ExpansionGenerateRequest,
  ExpansionGenerateResponse
} from "../../shared/types";

export class ExpansionContractError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ExpansionContractError";
    this.code = code;
  }
}

export type ExpansionEngineHandler = (
  request: ExpansionGenerateRequest,
  signal: AbortSignal
) => Promise<ExpansionGenerateResponse>;

let registeredEngine: ExpansionEngineHandler | null = null;
const activeControllers = new Map<string, AbortController>();

/**
 * Registers the active expansion generation handler (injected by DirectExpansionEngine / ACP in M3).
 */
export function registerExpansionEngine(handler: ExpansionEngineHandler | null): void {
  registeredEngine = handler;
}

export function getRegisteredExpansionEngine(): ExpansionEngineHandler | null {
  return registeredEngine;
}

export async function runExpansionGeneration(
  request: ExpansionGenerateRequest
): Promise<ExpansionGenerateResponse> {
  if (!registeredEngine) {
    throw new ExpansionContractError(
      "EXPAND_NOT_CONFIGURED",
      "尚未配置 AI 扩写模型，请先在 Milestone 3 配模向导中配置模型或 API Key。"
    );
  }

  const requestId = request.requestId?.trim();
  if (!requestId) {
    throw new ExpansionContractError("INVALID_REQUEST", "扩写请求缺少有效的 requestId");
  }

  const prev = activeControllers.get(requestId);
  if (prev) {
    prev.abort();
  }

  const controller = new AbortController();
  activeControllers.set(requestId, controller);

  try {
    const result = await registeredEngine(request, controller.signal);
    if (controller.signal.aborted) {
      throw new ExpansionContractError("CANCELLED", "扩写请求已取消");
    }
    return result;
  } catch (err) {
    if (controller.signal.aborted) {
      throw new ExpansionContractError("CANCELLED", "扩写请求已取消");
    }
    throw err;
  } finally {
    if (activeControllers.get(requestId) === controller) {
      activeControllers.delete(requestId);
    }
  }
}

export function cancelExpansionGeneration(requestId: string): { cancelled: boolean } {
  const cleanId = String(requestId ?? "").trim();
  if (!cleanId) return { cancelled: false };
  const controller = activeControllers.get(cleanId);
  if (!controller) return { cancelled: false };
  controller.abort();
  activeControllers.delete(cleanId);
  return { cancelled: true };
}

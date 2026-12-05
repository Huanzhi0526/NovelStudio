import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";
import type { DnsLookupImpl } from "./update-url-security";

export const DEFAULT_DIFF_CONNECT_TIMEOUT_MS = 10_000;
export const DEFAULT_DIFF_IDLE_TIMEOUT_MS = 15_000;

export class DifferentialTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DifferentialTimeoutError";
  }
}

export interface PinnedAddress {
  address: string;
  family: number;
}

/**
 * Executes a single HTTPS GET request bound directly to a pre-vetted public IP address
 * (preventing DNS rebinding between validation and TCP connect) with TLS SNI set to the
 * original hostname and redirects never followed automatically.
 */
export function pinnedHttpsFetch(
  targetUrl: string,
  options: {
    headers?: Record<string, string>;
    signal?: AbortSignal;
    pinned: PinnedAddress;
  }
): Promise<Response> {
  const parsed = new URL(targetUrl);
  if (parsed.protocol !== "https:") {
    return Promise.reject(new Error(`仅允许通过 HTTPS 发起固定解析连接: ${parsed.protocol}`));
  }

  return new Promise<Response>((resolveResponse, rejectResponse) => {
    if (options.signal?.aborted) {
      rejectResponse(new Error("请求已取消"));
      return;
    }

    let settled = false;
    const finishError = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanupSignal();
      rejectResponse(err instanceof Error ? err : new Error(String(err)));
    };

    const req = httpsRequest(
      {
        protocol: "https:",
        hostname: parsed.hostname,
        port: parsed.port ? Number(parsed.port) : 443,
        path: `${parsed.pathname}${parsed.search}`,
        method: "GET",
        headers: options.headers,
        servername: parsed.hostname,
        lookup: (_host, opts, cb) => {
          if (opts && typeof opts === "object" && opts.all) {
            cb(null, [{ address: options.pinned.address, family: options.pinned.family }]);
            return;
          }
          cb(null, options.pinned.address, options.pinned.family);
        }
      },
      (res) => {
        if (settled) {
          res.resume();
          return;
        }
        settled = true;
        cleanupSignal();

        const status = res.statusCode ?? 500;
        const headers = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (v === undefined) continue;
          if (Array.isArray(v)) {
            for (const item of v) headers.append(k, item);
          } else {
            headers.set(k, v);
          }
        }

        const isNullBodyStatus = status === 204 || status === 205 || status === 304;
        if (isNullBodyStatus) {
          res.resume();
          resolveResponse(new Response(null, { status, statusText: res.statusMessage ?? "", headers }));
          return;
        }

        const onStreamAbort = () => {
          res.destroy(new Error("请求已取消"));
          req.destroy(new Error("请求已取消"));
        };
        if (options.signal) {
          if (options.signal.aborted) {
            onStreamAbort();
            rejectResponse(new Error("请求已取消"));
            return;
          }
          options.signal.addEventListener("abort", onStreamAbort, { once: true });
          res.once("close", () => {
            options.signal?.removeEventListener("abort", onStreamAbort);
          });
        }

        const webStream = Readable.toWeb(res) as ReadableStream<Uint8Array>;
        resolveResponse(
          new Response(webStream, {
            status,
            statusText: res.statusMessage ?? "",
            headers
          })
        );
      }
    );

    const onAbort = () => {
      req.destroy(new Error("请求已取消"));
      finishError(new Error("请求已取消"));
    };
    const cleanupSignal = () => {
      options.signal?.removeEventListener("abort", onAbort);
    };
    if (options.signal) {
      options.signal.addEventListener("abort", onAbort, { once: true });
    }

    req.on("error", finishError);
    req.end();
  });
}

/**
 * Fetches an authoritative response body with separate connect/header and per-chunk
 * body-idle deadlines so a stalled stream throws `DifferentialTimeoutError` instead of hanging.
 */
export async function fetchBoundedBytesWithDeadlines(params: {
  url: string;
  headers?: Record<string, string>;
  expectedStatus?: 200 | 206;
  maxBytes: number;
  connectTimeoutMs: number;
  idleTimeoutMs: number;
  fetchSafe: (url: string, opts: {
    fetchImpl: typeof fetch;
    headers?: Record<string, string>;
    signal: AbortSignal;
    allowQueryOnRedirect: boolean;
    authoritativeOnly: boolean;
    verifyDns: boolean;
    lookupImpl?: DnsLookupImpl;
    fieldLabel: string;
  }) => Promise<Response>;
  fetchImpl: typeof fetch;
  lookupImpl?: DnsLookupImpl;
  verifyDns: boolean;
  parentSignal: AbortSignal;
  fieldLabel: string;
}): Promise<Buffer> {
  const reqController = new AbortController();
  let timedOutReason: DifferentialTimeoutError | null = null;
  const onParentAbort = () => reqController.abort(new Error("下载已取消"));
  if (params.parentSignal.aborted) throw new Error("下载已取消");
  params.parentSignal.addEventListener("abort", onParentAbort, { once: true });

  let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    timedOutReason = new DifferentialTimeoutError(`${params.fieldLabel} 连接超时（>${params.connectTimeoutMs}ms）`);
    reqController.abort(timedOutReason);
  }, params.connectTimeoutMs);
  timer.unref?.();

  try {
    const res = await params.fetchSafe(params.url, {
      fetchImpl: params.fetchImpl,
      headers: params.headers,
      signal: reqController.signal,
      allowQueryOnRedirect: true,
      authoritativeOnly: true,
      verifyDns: params.verifyDns,
      lookupImpl: params.lookupImpl,
      fieldLabel: params.fieldLabel
    });
    if (timer) { clearTimeout(timer); timer = null; }
    if (timedOutReason) throw timedOutReason;

    if (params.expectedStatus === 206) {
      if (res.status !== 206) {
        try { await res.body?.cancel?.(); } catch { /* ignore */ }
        throw new Error(`服务器未返回 HTTP 206 Range 响应（实际 HTTP ${res.status}）`);
      }
    } else if (!res.ok) {
      try { await res.body?.cancel?.(); } catch { /* ignore */ }
      throw new Error(`拉取 blockmap 失败 (HTTP ${res.status})`);
    }

    if (!res.body) {
      const arr = Buffer.from(await res.arrayBuffer());
      if (arr.byteLength > params.maxBytes) throw new Error("响应体积超出安全上限");
      return arr;
    }

    const reader = res.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;

    const armIdleTimer = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timedOutReason = new DifferentialTimeoutError(`${params.fieldLabel} 响应数据流停滞超时（>${params.idleTimeoutMs}ms）`);
        reqController.abort(timedOutReason);
        void reader.cancel(timedOutReason).catch(() => {});
      }, params.idleTimeoutMs);
      timer.unref?.();
    };

    try {
      armIdleTimer();
      while (true) {
        if (timedOutReason) throw timedOutReason;
        if (params.parentSignal.aborted) throw new Error("下载已取消");
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        armIdleTimer();
        total += value.byteLength;
        if (total > params.maxBytes) throw new Error("响应体积超出安全上限");
        chunks.push(Buffer.from(value));
      }
    } finally {
      if (timer) { clearTimeout(timer); timer = null; }
      try { await reader.cancel(); } catch { /* ignore */ }
    }
    if (timedOutReason) throw timedOutReason;
    return Buffer.concat(chunks, total);
  } catch (err) {
    if (timedOutReason) throw timedOutReason;
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
    params.parentSignal.removeEventListener("abort", onParentAbort);
  }
}

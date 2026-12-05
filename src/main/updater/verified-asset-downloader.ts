import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  mkdirSync,
  renameSync,
  rmSync,
  statSync
} from "node:fs";
import { join } from "node:path";
import type { UpdateDownloadProgress } from "../../shared/types";
import {
  fetchWithSafeRedirects,
  isSafeArtifactFilename,
  MAX_UPDATE_INSTALLER_BYTES,
  validateHttpsUpdateUrl,
  type DnsLookupImpl
} from "./update-source-resolver";

export const DEFAULT_CONNECT_TIMEOUT_MS = 8_000;
export const DEFAULT_LOW_SPEED_WINDOW_MS = 10_000;
export const DEFAULT_MIN_BYTES_PER_SECOND = 15 * 1024;
const PROGRESS_THROTTLE_MS = 100;

export interface VerifiedAssetCandidate {
  url: string;
  label: string;
}

export interface VerifiedAssetDownloadOptions {
  candidates: readonly VerifiedAssetCandidate[];
  destDir: string;
  fileName: string;
  expectedSize: number;
  expectedSha512: string;
  fetchImpl?: typeof fetch;
  lookupImpl?: DnsLookupImpl;
  verifyDns?: boolean;
  connectTimeoutMs?: number;
  lowSpeedWindowMs?: number;
  minBytesPerSecond?: number;
  signal?: AbortSignal;
  onProgress?: (progress: UpdateDownloadProgress) => void;
}

export interface VerifiedAssetDownloadResult {
  filePath: string;
  size: number;
  sha512: string;
  sourceLabel: string;
  sourceUrl: string;
}

function decodeValidSha512Base64(raw: string): Buffer {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) {
    throw new Error("缺少权威清单提供的 SHA-512 校验摘要，已拒绝下载未核验安装包。");
  }
  const buf = Buffer.from(trimmed, "base64");
  if (buf.length !== 64) {
    throw new Error("权威清单提供的 SHA-512 摘要格式无效，已拒绝下载。");
  }
  return buf;
}

function writeChunkWithBackpressure(
  stream: ReturnType<typeof createWriteStream>,
  chunk: Uint8Array
): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const cleanup = () => {
      stream.off("error", onError);
      stream.off("drain", onDrain);
    };
    stream.once("error", onError);
    const ok = stream.write(chunk);
    if (ok) {
      cleanup();
      resolve();
    } else {
      stream.once("drain", onDrain);
    }
  });
}

function closeWriteStream(stream: ReturnType<typeof createWriteStream>): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.once("error", reject);
    stream.end(() => resolve());
  });
}

export async function verifyFileIntegrity(
  filePath: string,
  expectedSize: number,
  expectedSha512: string
): Promise<{ size: number; sha512: string }> {
  const expectedBuf = decodeValidSha512Base64(expectedSha512);
  if (!Number.isSafeInteger(expectedSize) || expectedSize <= 0) {
    throw new Error("缺少有效的期望文件体积，无法校验安装包。");
  }
  const stat = statSync(filePath);
  if (expectedSize > MAX_UPDATE_INSTALLER_BYTES) {
    throw new Error("安装包期望体积超过安全上限，已拒绝校验。");
  }
  if (stat.size !== expectedSize) {
    throw new Error(`安装包体积不匹配（期望 ${expectedSize} 字节，实际 ${stat.size} 字节）。`);
  }
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }
  const actualBuf = hash.digest();
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
    throw new Error("安装包 SHA-512 校验不匹配，文件可能已被损坏或篡改。");
  }
  return {
    size: stat.size,
    sha512: actualBuf.toString("base64")
  };
}

async function downloadFromSingleCandidate(
  candidate: VerifiedAssetCandidate,
  options: {
    destDir: string;
    fileName: string;
    expectedSize: number;
    expectedSha512Buf: Buffer;
    fetchImpl: typeof fetch;
    lookupImpl?: DnsLookupImpl;
    verifyDns: boolean;
    connectTimeoutMs: number;
    lowSpeedWindowMs: number;
    minBytesPerSecond: number;
    parentSignal?: AbortSignal;
    onProgress?: (progress: UpdateDownloadProgress) => void;
  }
): Promise<VerifiedAssetDownloadResult> {
  const urlValidation = validateHttpsUpdateUrl(candidate.url, { fieldLabel: candidate.label });
  if (!urlValidation.ok || !urlValidation.normalized) {
    throw new Error(urlValidation.ok ? "下载节点 URL 为空" : urlValidation.error);
  }

  const partPath = join(options.destDir, `${options.fileName}.${randomUUID()}.part`);
  const finalPath = join(options.destDir, options.fileName);
  const controller = new AbortController();
  let abortReason: Error | null = null;

  const onParentAbort = () => {
    abortReason = new Error("下载已取消");
    controller.abort(abortReason);
  };
  if (options.parentSignal) {
    if (options.parentSignal.aborted) {
      throw new Error("下载已取消");
    }
    options.parentSignal.addEventListener("abort", onParentAbort, { once: true });
  }

  let connectTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    abortReason = new Error(`连接 ${candidate.label} 超时（>${options.connectTimeoutMs}ms）`);
    controller.abort(abortReason);
  }, options.connectTimeoutMs);
  connectTimer.unref?.();

  let speedTimer: ReturnType<typeof setInterval> | null = null;
  let writeStream: ReturnType<typeof createWriteStream> | null = null;
  let completed = false;

  try {
    const response = await fetchWithSafeRedirects(urlValidation.normalized, {
      fetchImpl: options.fetchImpl,
      signal: controller.signal,
      allowQueryOnRedirect: true,
      authoritativeOnly: false,
      verifyDns: options.verifyDns,
      lookupImpl: options.lookupImpl,
      fieldLabel: candidate.label
    });

    if (connectTimer) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }

    if (!response.ok) {
      throw new Error(`${candidate.label} 返回 HTTP ${response.status}`);
    }
    if (!response.body) {
      throw new Error(`${candidate.label} 响应体为空`);
    }

    const contentLengthHeader = response.headers?.get?.("content-length");
    if (contentLengthHeader) {
      const parsedLen = Number(contentLengthHeader);
      if (Number.isFinite(parsedLen) && parsedLen > 0 && parsedLen !== options.expectedSize) {
        throw new Error(
          `${candidate.label} 响应体积与权威清单不一致（期望 ${options.expectedSize}，返回 ${parsedLen}）`
        );
      }
    }

    writeStream = createWriteStream(partPath, { flags: "wx" });
    const hash = createHash("sha512");
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = response.body.getReader();

    let transferred = 0;
    let windowStartMs = Date.now();
    let windowBytes = 0;
    let lastEmitMs = 0;
    const downloadStartMs = Date.now();

    const checkIntervalMs = Math.max(40, Math.min(1000, Math.floor(options.lowSpeedWindowMs / 4)));
    speedTimer = setInterval(() => {
      const now = Date.now();
      const elapsedMs = now - windowStartMs;
      if (elapsedMs >= options.lowSpeedWindowMs) {
        const bps = (windowBytes * 1000) / Math.max(1, elapsedMs);
        if (bps < options.minBytesPerSecond) {
          abortReason = new Error(
            `${candidate.label} 下载速率过低（${Math.round(bps / 1024)} KB/s），自动切换节点`
          );
          controller.abort(abortReason);
        } else {
          windowStartMs = now;
          windowBytes = 0;
        }
      }
    }, checkIntervalMs);
    speedTimer.unref?.();

    try {
      while (true) {
        if (abortReason) {
          throw abortReason;
        }
        const { done, value } = await reader.read();
        if (done) {
          reader = null;
          break;
        }
        if (!value || value.byteLength === 0) continue;

        transferred += value.byteLength;
        windowBytes += value.byteLength;
        if (transferred > options.expectedSize) {
          throw new Error(
            `${candidate.label} 传输字节超出权威清单大小（>${options.expectedSize} 字节），已中止并丢弃`
          );
        }

        hash.update(value);
        await writeChunkWithBackpressure(writeStream, value);

        const now = Date.now();
        if (
          options.onProgress &&
          (transferred === options.expectedSize || now - lastEmitMs >= PROGRESS_THROTTLE_MS)
        ) {
          lastEmitMs = now;
          const totalElapsedSec = Math.max(0.001, (now - downloadStartMs) / 1000);
          const windowElapsedSec = Math.max(0.001, (now - windowStartMs) / 1000);
          const bytesPerSecond =
            windowBytes > 0 && windowElapsedSec >= 0.25
              ? Math.round(windowBytes / windowElapsedSec)
              : Math.round(transferred / totalElapsedSec);
          options.onProgress({
            percent: Math.min(100, (transferred / options.expectedSize) * 100),
            transferred,
            total: options.expectedSize,
            bytesPerSecond,
            sourceLabel: candidate.label
          });
        }
      }
    } finally {
      if (reader) {
        try {
          await reader.cancel();
        } catch {
          // ignore stream cancel errors
        }
      }
    }

    if (abortReason) {
      throw abortReason;
    }

    await closeWriteStream(writeStream);
    writeStream = null;

    if (transferred !== options.expectedSize) {
      throw new Error(
        `${candidate.label} 安装包体积不完整（期望 ${options.expectedSize} 字节，实际 ${transferred} 字节）`
      );
    }

    const diskStat = statSync(partPath);
    if (diskStat.size !== options.expectedSize) {
      throw new Error(
        `${candidate.label} 落盘体积不匹配（期望 ${options.expectedSize} 字节，实际 ${diskStat.size} 字节）`
      );
    }

    const actualSha512Buf = hash.digest();
    if (
      actualSha512Buf.length !== options.expectedSha512Buf.length ||
      !timingSafeEqual(actualSha512Buf, options.expectedSha512Buf)
    ) {
      throw new Error(`${candidate.label} 下载包 SHA-512 校验失败，已立即销毁临时文件`);
    }

    rmSync(finalPath, { force: true });
    renameSync(partPath, finalPath);
    completed = true;

    return {
      filePath: finalPath,
      size: transferred,
      sha512: actualSha512Buf.toString("base64"),
      sourceLabel: candidate.label,
      sourceUrl: urlValidation.normalized
    };
  } catch (err) {
    if (abortReason) {
      throw abortReason;
    }
    throw err;
  } finally {
    if (connectTimer) clearTimeout(connectTimer);
    if (speedTimer) clearInterval(speedTimer);
    if (options.parentSignal) {
      options.parentSignal.removeEventListener("abort", onParentAbort);
    }
    if (writeStream) {
      try {
        writeStream.destroy();
      } catch {
        // ignore close failure
      }
    }
    if (!completed) {
      try {
        rmSync(partPath, { force: true });
      } catch {
        // ignore cleanup failure
      }
    }
  }
}

export async function downloadVerifiedAsset(
  options: VerifiedAssetDownloadOptions
): Promise<VerifiedAssetDownloadResult> {
  if (!isSafeArtifactFilename(options.fileName)) {
    throw new Error(`非法更新包文件名：${options.fileName}`);
  }
  if (
    !Number.isSafeInteger(options.expectedSize) ||
    options.expectedSize <= 0 ||
    options.expectedSize > MAX_UPDATE_INSTALLER_BYTES
  ) {
    throw new Error("权威清单提供的文件体积无效或超出安全上限，已拒绝下载。");
  }
  const expectedSha512Buf = decodeValidSha512Base64(options.expectedSha512);
  if (!Array.isArray(options.candidates) || options.candidates.length === 0) {
    throw new Error("没有可用的更新下载节点。");
  }

  mkdirSync(options.destDir, { recursive: true });

  const fetchImpl = options.fetchImpl ?? fetch;
  const verifyDns = options.verifyDns ?? !options.fetchImpl;
  const connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  const lowSpeedWindowMs = options.lowSpeedWindowMs ?? DEFAULT_LOW_SPEED_WINDOW_MS;
  const minBytesPerSecond = options.minBytesPerSecond ?? DEFAULT_MIN_BYTES_PER_SECOND;

  const errors: string[] = [];
  for (const candidate of options.candidates) {
    if (options.signal?.aborted) {
      throw new Error("下载已取消");
    }
    try {
      return await downloadFromSingleCandidate(candidate, {
        destDir: options.destDir,
        fileName: options.fileName.trim(),
        expectedSize: options.expectedSize,
        expectedSha512Buf,
        fetchImpl,
        lookupImpl: options.lookupImpl,
        verifyDns,
        connectTimeoutMs,
        lowSpeedWindowMs,
        minBytesPerSecond,
        parentSignal: options.signal,
        onProgress: options.onProgress
      });
    } catch (err) {
      if (options.signal?.aborted) {
        throw err instanceof Error ? err : new Error(String(err));
      }
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`${candidate.label}: ${msg}`);
    }
  }

  throw new Error(`所有更新下载节点均失败：${errors.join("；")}`);
}

import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  createWriteStream,
  fstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  rmSync
} from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { APP_LATEST_RELEASE_DOWNLOAD_BASE_URL, APP_RELEASES_URL } from "../../shared/brand";
import type {
  UpdateChannelMode,
  UpdateSourcePreferences,
  UpdateStateSnapshot,
  UpdateSupportMode
} from "../../shared/types";
import {
  computeBlockMapOperations,
  MAX_BLOCKMAP_COMPRESSED_BYTES,
  parseCompressedBlockMap,
  parseRawDeflateBlockMap,
  persistDifferentialBaseCache,
  readEmbeddedAppImageBlockMap,
  resolveLocalDifferentialBase,
  verifyBlockmapSha256,
  type ParsedBlockMapV2
} from "./blockmap-engine";
import {
  DEFAULT_DIFF_CONNECT_TIMEOUT_MS,
  DEFAULT_DIFF_IDLE_TIMEOUT_MS,
  DifferentialTimeoutError,
  fetchBoundedBytesWithDeadlines
} from "./pinned-https-transport";
import {
  fetchWithSafeRedirects,
  isAuthoritativeOfficialBaseUrl,
  isSafeArtifactFilename,
  normalizeUpdateChannelMode,
  resolveAuthoritativeOfficialBaseUrl,
  validateHttpsUpdateUrl,
  type DnsLookupImpl
} from "./update-source-resolver";
import { runVerifiedDownloadFlow } from "./updater-state-helpers";
import { PROGRESS_EMIT_INTERVAL_MS, type PendingVerifiedAsset } from "./updater-types";
import { verifyFileIntegrity } from "./verified-asset-downloader";

export { DEFAULT_DIFF_CONNECT_TIMEOUT_MS, DEFAULT_DIFF_IDLE_TIMEOUT_MS, DifferentialTimeoutError };

export interface DifferentialFeedCandidate {
  url: string;
  label: string;
}

export interface DifferentialDownloadOptions {
  supportMode: UpdateSupportMode;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  verifiedAsset: PendingVerifiedAsset;
  prefs: UpdateSourcePreferences;
  channelMode: UpdateChannelMode;
  userDataDir: string;
  fetchImpl: typeof fetch;
  lookupImpl?: DnsLookupImpl;
  verifyDns: boolean;
  connectTimeoutMs?: number;
  idleTimeoutMs?: number;
  isStale: () => boolean;
  getState: () => UpdateStateSnapshot;
  emitState: (patch: Partial<UpdateStateSnapshot>) => UpdateStateSnapshot;
  setActiveController: (controller: AbortController | null) => void;
  setVerifiedInstallerPath: (filePath: string | null) => void;
  getLastProgressEmitMs: () => number;
  setLastProgressEmitMs: (ms: number) => void;
  onFallbackNotice?: (reason: string) => void;
}

export function resolveDifferentialFeedCandidate(
  prefs: UpdateSourcePreferences,
  version?: string,
  authoritativeSourceKind?: "official-custom" | "github-direct",
  verifiedSourceBaseUrl?: string
): DifferentialFeedCandidate | null {
  const channelMode = normalizeUpdateChannelMode(prefs.updateChannelMode);
  if (channelMode !== "github-direct" && authoritativeSourceKind !== "github-direct") {
    const officialCandidate =
      verifiedSourceBaseUrl && isAuthoritativeOfficialBaseUrl(verifiedSourceBaseUrl)
        ? verifiedSourceBaseUrl
        : resolveAuthoritativeOfficialBaseUrl(prefs);
    if (officialCandidate) {
      const valid = validateHttpsUpdateUrl(officialCandidate, { trailingSlash: false, fieldLabel: "官网主源" });
      if (valid.ok && valid.normalized) return { url: valid.normalized, label: "官网主源" };
    }
    if (channelMode === "official-custom") return null;
  }

  const cleanVer = (version ?? "").trim().replace(/^v/i, "");
  const githubUrl = cleanVer
    ? `${APP_RELEASES_URL}/download/v${encodeURIComponent(cleanVer)}`
    : APP_LATEST_RELEASE_DOWNLOAD_BASE_URL;
  const validGithub = validateHttpsUpdateUrl(githubUrl, { trailingSlash: false, fieldLabel: "GitHub 官方源" });
  if (!validGithub.ok || !validGithub.normalized) return null;
  return { url: validGithub.normalized, label: "GitHub 官方源" };
}

function isUserCancellationError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err instanceof DifferentialTimeoutError) return false;
  if (err.name === "CancellationError" || err.name === "AbortError") return true;
  return err.message.includes("取消") || /\bcancel(?:led|ed)?\b/i.test(err.message);
}

function writeChunk(stream: ReturnType<typeof createWriteStream>, chunk: Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => {
    const onErr = (err: Error) => { cleanup(); reject(err); };
    const onDrain = () => { cleanup(); resolve(); };
    const cleanup = () => { stream.off("error", onErr); stream.off("drain", onDrain); };
    stream.once("error", onErr);
    if (stream.write(chunk)) { cleanup(); resolve(); }
    else stream.once("drain", onDrain);
  });
}

function closeStream(stream: ReturnType<typeof createWriteStream>): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.once("error", reject);
    stream.end(() => resolve());
  });
}

/**
 * Seeds `<userData>/pending-updates/` differential baseline cache right after a verified
 * full download succeeds so the very next upgrade automatically uses `.blockmap` differential updates.
 */
export async function seedDifferentialCacheAfterFullDownload(params: {
  platform: NodeJS.Platform;
  userDataDir: string;
  finalPath: string;
  verifiedAsset: PendingVerifiedAsset;
  prefs: UpdateSourcePreferences;
  fetchImpl: typeof fetch;
  lookupImpl?: DnsLookupImpl;
  verifyDns: boolean;
  connectTimeoutMs?: number;
  idleTimeoutMs?: number;
  skipRemoteSidecar?: boolean;
  isStale?: () => boolean;
  signal: AbortSignal;
}): Promise<void> {
  if (params.isStale?.()) return;
  const pendingDir = join(params.userDataDir, "pending-updates");
  if (params.platform === "linux") {
    const embedded = readEmbeddedAppImageBlockMap(params.finalPath);
    if (embedded) {
      if (!params.isStale?.()) {
        persistDifferentialBaseCache(pendingDir, params.platform, params.finalPath, embedded.gzippedBytes);
      }
      return;
    }
  }
  if (params.skipRemoteSidecar) return;
  const bm = params.verifiedAsset.blockmap;
  if (!bm || bm.embedded) return;
  const feed = resolveDifferentialFeedCandidate(
    params.prefs,
    params.verifiedAsset.version,
    params.verifiedAsset.sourceKind,
    params.verifiedAsset.sourceBaseUrl
  );
  if (!feed) return;
  try {
    const bmUrl = `${feed.url}/${encodeURIComponent(bm.file)}`;
    const bmBytes = await fetchBoundedBytesWithDeadlines({
      url: bmUrl,
      maxBytes: Math.min(MAX_BLOCKMAP_COMPRESSED_BYTES, bm.size),
      connectTimeoutMs: params.connectTimeoutMs ?? DEFAULT_DIFF_CONNECT_TIMEOUT_MS,
      idleTimeoutMs: params.idleTimeoutMs ?? DEFAULT_DIFF_IDLE_TIMEOUT_MS,
      fetchSafe: fetchWithSafeRedirects,
      fetchImpl: params.fetchImpl,
      lookupImpl: params.lookupImpl,
      verifyDns: params.verifyDns,
      parentSignal: params.signal,
      fieldLabel: `${feed.label}（基准缓存）`
    });
    if (params.isStale?.()) return;
    verifyBlockmapSha256(bmBytes, bm.sha256, bm.size);
    parseCompressedBlockMap(bmBytes);
    persistDifferentialBaseCache(pendingDir, params.platform, params.finalPath, bmBytes);
  } catch {
    // Non-fatal: full download already verified; cache seeding failure never fails update
  }
}

function toVerifiedFlowOptions(options: DifferentialDownloadOptions, skipRemoteSidecar = false) {
  return {
    platform: options.platform,
    verifiedAsset: options.verifiedAsset,
    prefs: options.prefs,
    channelMode: options.channelMode,
    userDataDir: options.userDataDir,
    fetchImpl: options.fetchImpl,
    lookupImpl: options.lookupImpl,
    verifyDns: options.verifyDns,
    isStale: options.isStale,
    getState: options.getState,
    emitState: options.emitState,
    setActiveController: options.setActiveController,
    setVerifiedInstallerPath: options.setVerifiedInstallerPath,
    getLastProgressEmitMs: options.getLastProgressEmitMs,
    setLastProgressEmitMs: options.setLastProgressEmitMs,
    onFullDownloadVerified: (finalPath: string, signal: AbortSignal) =>
      seedDifferentialCacheAfterFullDownload({
        platform: options.platform,
        userDataDir: options.userDataDir,
        finalPath,
        verifiedAsset: options.verifiedAsset,
        prefs: options.prefs,
        fetchImpl: options.fetchImpl,
        lookupImpl: options.lookupImpl,
        verifyDns: options.verifyDns,
        connectTimeoutMs: options.connectTimeoutMs,
        idleTimeoutMs: options.idleTimeoutMs,
        skipRemoteSidecar,
        isStale: options.isStale,
        signal
      })
  };
}

/**
 * Pure-Node `.blockmap` HTTP `206 Range` differential downloader supporting both sidecar
 * `.exe.blockmap` (Windows NSIS) and embedded trailing AppImage blockmaps (Linux).
 */
export async function runDifferentialWithFallbackFlow(
  options: DifferentialDownloadOptions
): Promise<UpdateStateSnapshot> {
  const { verifiedAsset } = options;
  const feed = resolveDifferentialFeedCandidate(
    options.prefs,
    verifiedAsset.version,
    verifiedAsset.sourceKind,
    verifiedAsset.sourceBaseUrl
  );
  const localBase =
    options.supportMode === "native" && verifiedAsset.blockmap && feed && isSafeArtifactFilename(verifiedAsset.file)
      ? resolveLocalDifferentialBase({ userDataDir: options.userDataDir, platform: options.platform, env: options.env })
      : null;

  if (!feed || !verifiedAsset.blockmap || !localBase) {
    return runVerifiedDownloadFlow(toVerifiedFlowOptions(options));
  }

  const controller = new AbortController();
  options.setActiveController(controller);
  const diffSourceLabel = `${feed.label}（增量更新）`;
  const connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_DIFF_CONNECT_TIMEOUT_MS;
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_DIFF_IDLE_TIMEOUT_MS;
  options.emitState({
    status: "downloading",
    channelMode: options.channelMode,
    activeSourceLabel: diffSourceLabel,
    downloadProgress: { percent: 0, transferred: 0, total: verifiedAsset.size, bytesPerSecond: 0, sourceLabel: diffSourceLabel },
    errorMessage: undefined
  });

  const pendingDir = join(options.userDataDir, "pending-updates");
  mkdirSync(pendingDir, { recursive: true });
  const partPath = join(pendingDir, `${verifiedAsset.file.trim()}.${randomUUID()}.diff.part`);
  const finalPath = join(pendingDir, verifiedAsset.file.trim());

  let oldFd: number | null = null;
  let writeStream: ReturnType<typeof createWriteStream> | null = null;
  let completed = false;
  let fallbackReason: string | null = null;
  let fetchedSidecarBlockmap = false;

  try {
    const assetUrl = `${feed.url}/${encodeURIComponent(verifiedAsset.file.trim())}`;
    let newBlockMap: ParsedBlockMapV2;
    let nextGzippedBlockmap: Buffer;
    let embeddedTrailerBuf: Buffer | null = null;

    if (verifiedAsset.blockmap.embedded) {
      const trailerLen = verifiedAsset.blockmap.size + 4;
      const trailerStart = verifiedAsset.size - trailerLen;
      if (trailerStart <= 0) throw new Error("内嵌 blockmap 偏移无效");
      embeddedTrailerBuf = await fetchBoundedBytesWithDeadlines({
        url: assetUrl,
        headers: { Range: `bytes=${trailerStart}-${verifiedAsset.size - 1}` },
        expectedStatus: 206,
        maxBytes: trailerLen,
        connectTimeoutMs,
        idleTimeoutMs,
        fetchSafe: fetchWithSafeRedirects,
        fetchImpl: options.fetchImpl,
        lookupImpl: options.lookupImpl,
        verifyDns: options.verifyDns,
        parentSignal: controller.signal,
        fieldLabel: diffSourceLabel
      });
      if (embeddedTrailerBuf.byteLength !== trailerLen) throw new Error("内嵌 blockmap 尾部长度不匹配");
      const rawBmSlice = embeddedTrailerBuf.subarray(0, verifiedAsset.blockmap.size);
      verifyBlockmapSha256(rawBmSlice, verifiedAsset.blockmap.sha256, verifiedAsset.blockmap.size);
      newBlockMap = parseRawDeflateBlockMap(rawBmSlice);
      nextGzippedBlockmap = gzipSync(Buffer.from(JSON.stringify(newBlockMap), "utf8"));
    } else {
      const bmUrl = `${feed.url}/${encodeURIComponent(verifiedAsset.blockmap.file)}`;
      const newBmBuf = await fetchBoundedBytesWithDeadlines({
        url: bmUrl,
        maxBytes: Math.min(MAX_BLOCKMAP_COMPRESSED_BYTES, verifiedAsset.blockmap.size),
        connectTimeoutMs,
        idleTimeoutMs,
        fetchSafe: fetchWithSafeRedirects,
        fetchImpl: options.fetchImpl,
        lookupImpl: options.lookupImpl,
        verifyDns: options.verifyDns,
        parentSignal: controller.signal,
        fieldLabel: diffSourceLabel
      });
      verifyBlockmapSha256(newBmBuf, verifiedAsset.blockmap.sha256, verifiedAsset.blockmap.size);
      newBlockMap = parseCompressedBlockMap(newBmBuf);
      nextGzippedBlockmap = newBmBuf;
      fetchedSidecarBlockmap = true;
    }

    const openFlags = fsConstants.O_RDONLY | (typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0);
    oldFd = openSync(localBase.oldFilePath, openFlags);
    const oldStat = fstatSync(oldFd);
    if (!oldStat.isFile()) throw new Error("本地旧版安装包句柄无效");

    const targetPayloadSize = embeddedTrailerBuf ? verifiedAsset.size - embeddedTrailerBuf.byteLength : verifiedAsset.size;
    const plan = computeBlockMapOperations(localBase.oldBlockMap, newBlockMap, oldStat.size, targetPayloadSize);
    writeStream = createWriteStream(partPath, { flags: "wx" });
    const streamHash = createHash("sha512");
    let assembledBytes = 0;
    let downloadedBytes = 0;
    const startMs = Date.now();

    for (const op of plan.operations) {
      if (options.isStale() || controller.signal.aborted) throw new Error("下载已取消");
      if (op.kind === "copy") {
        let remaining = op.length;
        let offset = op.oldStart;
        while (remaining > 0) {
          const toRead = Math.min(remaining, 256 * 1024);
          const chunk = Buffer.allocUnsafe(toRead);
          const n = readSync(oldFd, chunk, 0, toRead, offset);
          if (n !== toRead) throw new Error("读取本地旧版数据块不完整");
          streamHash.update(chunk);
          await writeChunk(writeStream, chunk);
          offset += n;
          remaining -= n;
          assembledBytes += n;
        }
      } else {
        const rangeBuf = await fetchBoundedBytesWithDeadlines({
          url: assetUrl,
          headers: { Range: `bytes=${op.newStart}-${op.newStart + op.length - 1}` },
          expectedStatus: 206,
          maxBytes: op.length,
          connectTimeoutMs,
          idleTimeoutMs,
          fetchSafe: fetchWithSafeRedirects,
        fetchImpl: options.fetchImpl,
          lookupImpl: options.lookupImpl,
          verifyDns: options.verifyDns,
          parentSignal: controller.signal,
          fieldLabel: diffSourceLabel
        });
        if (rangeBuf.byteLength !== op.length) {
          throw new Error(`HTTP Range 分片长度不匹配（期望 ${op.length}，实际 ${rangeBuf.byteLength}）`);
        }
        streamHash.update(rangeBuf);
        await writeChunk(writeStream, rangeBuf);
        downloadedBytes += rangeBuf.byteLength;
        assembledBytes += rangeBuf.byteLength;
      }

      const now = Date.now();
      if (assembledBytes === verifiedAsset.size || now - options.getLastProgressEmitMs() >= PROGRESS_EMIT_INTERVAL_MS) {
        options.setLastProgressEmitMs(now);
        const elapsedSec = Math.max(0.001, (now - startMs) / 1000);
        options.emitState({
          status: "downloading",
          activeSourceLabel: diffSourceLabel,
          downloadProgress: {
            percent: Math.min(99, (assembledBytes / verifiedAsset.size) * 100),
            transferred: assembledBytes,
            total: verifiedAsset.size,
            bytesPerSecond: Math.round(downloadedBytes / elapsedSec),
            sourceLabel: diffSourceLabel
          },
          errorMessage: undefined
        });
      }
    }

    if (embeddedTrailerBuf) {
      streamHash.update(embeddedTrailerBuf);
      await writeChunk(writeStream, embeddedTrailerBuf);
      assembledBytes += embeddedTrailerBuf.byteLength;
    }

    await closeStream(writeStream);
    writeStream = null;
    await verifyFileIntegrity(partPath, verifiedAsset.size, verifiedAsset.sha512);
    if (options.isStale() || controller.signal.aborted) throw new Error("下载已取消");

    rmSync(finalPath, { force: true });
    renameSync(partPath, finalPath);
    completed = true;
    persistDifferentialBaseCache(pendingDir, options.platform, finalPath, nextGzippedBlockmap);

    options.setVerifiedInstallerPath(finalPath);
    return options.emitState({
      status: "downloaded",
      activeSourceLabel: diffSourceLabel,
      channelMode: options.channelMode,
      downloadProgress: { percent: 100, transferred: verifiedAsset.size, total: verifiedAsset.size, bytesPerSecond: 0, sourceLabel: diffSourceLabel },
      errorMessage: undefined
    });
  } catch (err) {
    if (options.isStale()) return options.getState();
    if (controller.signal.aborted || isUserCancellationError(err)) {
      return options.emitState({ status: "error", channelMode: options.channelMode, errorMessage: "下载已取消" });
    }
    fallbackReason = err instanceof Error ? err.message : String(err ?? "unknown error");
  } finally {
    if (oldFd !== null) { try { closeSync(oldFd); } catch { /* ignore */ } }
    if (writeStream) { try { writeStream.destroy(); } catch { /* ignore */ } }
    if (!completed) { try { rmSync(partPath, { force: true }); } catch { /* ignore */ } }
    options.setActiveController(null);
  }

  const notice = `[updater] differential update unavailable (${fallbackReason}), falling back to full verified download`;
  if (options.onFallbackNotice) options.onFallbackNotice(notice);
  else console.warn(notice);
  return runVerifiedDownloadFlow(toVerifiedFlowOptions(options, !fetchedSidecarBlockmap));
}

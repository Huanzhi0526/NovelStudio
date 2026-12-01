import type JSZip from "jszip";

const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
const MAX_ZIP_CENTRAL_DIR_BYTES = 16 * 1024 * 1024;

/**
 * Inspects the ZIP End-of-Central-Directory (and ZIP64 EOCD when present)
 * BEFORE calling JSZip.loadAsync so archives with massive central directories
 * or excessive entry counts are rejected without allocating metadata structures.
 */
export function assertZipEntryCountWithinLimit(
  buf: Buffer,
  maxEntries: number,
  label: string
): void {
  if (buf.length < 22) return;
  const minOffset = Math.max(0, buf.length - (22 + 0xffff));
  let eocdPos = -1;
  for (let pos = buf.length - 22; pos >= minOffset; pos -= 1) {
    if (buf.readUInt32LE(pos) === EOCD_SIGNATURE) {
      const commentLen = buf.readUInt16LE(pos + 20);
      if (pos + 22 + commentLen === buf.length) {
        eocdPos = pos;
        break;
      }
    }
  }
  if (eocdPos < 0) return;

  const diskEntries = buf.readUInt16LE(eocdPos + 8);
  const totalEntries = buf.readUInt16LE(eocdPos + 10);
  const centralDirBytes = buf.readUInt32LE(eocdPos + 12);

  if (centralDirBytes !== 0xffffffff && centralDirBytes > MAX_ZIP_CENTRAL_DIR_BYTES) {
    throw new Error(`${label} 中央目录元数据过大，已拒绝解析`);
  }

  if (totalEntries === 0xffff || diskEntries === 0xffff) {
    const locPos = eocdPos - 20;
    if (locPos >= 0 && buf.readUInt32LE(locPos) === ZIP64_LOCATOR_SIGNATURE) {
      const z64OffsetBig = buf.readBigUInt64LE(locPos + 8);
      if (z64OffsetBig <= BigInt(buf.length - 56)) {
        const z64Offset = Number(z64OffsetBig);
        if (buf.readUInt32LE(z64Offset) === ZIP64_EOCD_SIGNATURE) {
          const z64Entries = buf.readBigUInt64LE(z64Offset + 32);
          const z64CdSize = buf.readBigUInt64LE(z64Offset + 40);
          if (z64CdSize > BigInt(MAX_ZIP_CENTRAL_DIR_BYTES)) {
            throw new Error(`${label} 中央目录元数据过大，已拒绝解析`);
          }
          if (z64Entries > BigInt(maxEntries)) {
            throw new Error(`${label} 内部条目数超过上限（>${maxEntries}）`);
          }
          return;
        }
      }
    }
    throw new Error(`${label} 内部条目数超过上限（>${maxEntries}）`);
  }

  if (Math.max(diskEntries, totalEntries) > maxEntries) {
    throw new Error(`${label} 内部条目数超过上限（>${maxEntries}）`);
  }
}

export interface ZipEntryBudgetLimits {
  maxEntryBytes: number;
  remainingTotalBytes: number;
  label: string;
}

interface JsZipInternalWorker {
  error?: (err: Error) => boolean;
  pause?: () => boolean;
}

interface JsZipStreamHelper {
  _worker?: JsZipInternalWorker;
  on: (event: string, cb: (...args: unknown[]) => void) => JsZipStreamHelper;
  pause: () => JsZipStreamHelper;
  resume: () => JsZipStreamHelper;
}

interface JsZipEntryInternal extends JSZip.JSZipObject {
  _data?: { uncompressedSize?: number };
  internalStream?: (type: "nodebuffer") => JsZipStreamHelper;
}

/**
 * Streams a JSZip entry via internalStream and halts the underlying JSZip worker immediately
 * when per-entry or cumulative byte budgets are exceeded (also rejecting declared header bombs upfront).
 */
export function readZipEntryWithBudget(
  entry: JSZip.JSZipObject,
  limits: ZipEntryBudgetLimits
): Promise<Buffer> {
  const internalEntry = entry as JsZipEntryInternal;
  const declaredSize = internalEntry._data?.uncompressedSize;
  if (typeof declaredSize === "number" && Number.isFinite(declaredSize) && declaredSize >= 0) {
    if (declaredSize > limits.maxEntryBytes) {
      const limitMb = Math.round(limits.maxEntryBytes / (1024 * 1024));
      return Promise.reject(
        new Error(`${limits.label} 单条目解压大小超过 ${limitMb}MB 上限: ${entry.name}`)
      );
    }
    if (declaredSize > limits.remainingTotalBytes) {
      return Promise.reject(new Error(`${limits.label} 累计解压大小超过安全上限`));
    }
  }

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let entryBytes = 0;
    let settled = false;

    if (typeof internalEntry.internalStream === "function") {
      const helper = internalEntry.internalStream("nodebuffer");

      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        chunks.length = 0;
        try {
          // Call _worker.error(err) BEFORE pause() so GenericWorker propagates error upward and cleans up immediately
          helper._worker?.error?.(err);
          helper.pause();
        } catch {
          // ignore worker abort errors
        }
        reject(err);
      };

      helper
        .on("data", (chunk: unknown) => {
          if (settled) return;
          const buf = Buffer.isBuffer(chunk)
            ? chunk
            : chunk instanceof Uint8Array
              ? Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
              : Buffer.from(String(chunk));
          entryBytes += buf.length;
          if (entryBytes > limits.maxEntryBytes) {
            const limitMb = Math.round(limits.maxEntryBytes / (1024 * 1024));
            fail(new Error(`${limits.label} 单条目解压大小超过 ${limitMb}MB 上限: ${entry.name}`));
            return;
          }
          if (entryBytes > limits.remainingTotalBytes) {
            fail(new Error(`${limits.label} 累计解压大小超过安全上限`));
            return;
          }
          chunks.push(buf);
        })
        .on("error", (err: unknown) => {
          fail(err instanceof Error ? err : new Error(String(err)));
        })
        .on("end", () => {
          if (settled) return;
          settled = true;
          resolve(Buffer.concat(chunks, entryBytes));
        })
        .resume();
      return;
    }

    const stream = entry.nodeStream("nodebuffer");
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      chunks.length = 0;
      try {
        stream.pause();
        (stream as NodeJS.ReadableStream & { destroy?: () => void }).destroy?.();
      } catch {
        // ignore stream destroy errors
      }
      reject(err);
    };

    stream.on("data", (chunk: Buffer | Uint8Array | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      entryBytes += buf.length;
      if (entryBytes > limits.maxEntryBytes) {
        const limitMb = Math.round(limits.maxEntryBytes / (1024 * 1024));
        fail(new Error(`${limits.label} 单条目解压大小超过 ${limitMb}MB 上限: ${entry.name}`));
        return;
      }
      if (entryBytes > limits.remainingTotalBytes) {
        fail(new Error(`${limits.label} 累计解压大小超过安全上限`));
        return;
      }
      chunks.push(buf);
    });

    stream.on("error", (err) => {
      fail(err instanceof Error ? err : new Error(String(err)));
    });

    stream.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, entryBytes));
    });
  });
}

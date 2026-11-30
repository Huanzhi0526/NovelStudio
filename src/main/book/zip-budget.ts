import type JSZip from "jszip";

export interface ZipEntryBudgetLimits {
  maxEntryBytes: number;
  remainingTotalBytes: number;
  label: string;
}

/**
 * Streams a JSZip entry and aborts immediately when per-entry or cumulative byte budgets are exceeded.
 */
export function readZipEntryWithBudget(
  entry: JSZip.JSZipObject,
  limits: ZipEntryBudgetLimits
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const stream = entry.nodeStream("nodebuffer");
    const chunks: Buffer[] = [];
    let entryBytes = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      try {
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

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { SecretVault } from "../secret-vault";
import { canonicalizePath, normalizePathKey } from "../utils/path-utils";
import {
  computeIntegrityMac,
  readPermissionEpoch,
  resolveIntegrityKey,
  rotatePermissionEpoch,
  verifyIntegrityMac
} from "./integrity-seal";
import { atomicWriteJson } from "./session-record-helpers";

const PERM_MAC_DOMAIN = "manuscript-permissions:v1";

interface ManuscriptPermissionsFile {
  version: 1;
  allowedBookKeys: string[];
  epoch?: string;
  hmac?: string;
}

function toBookPermissionKey(bookRoot: string): string {
  return normalizePathKey(canonicalizePath(bookRoot));
}

/**
 * Main-process-owned persistent trust store (`<userData>/manuscript-permissions.json`)
 * for books where the author explicitly opted into persistent AI manuscript edits.
 * Sealed with a SecretVault-backed HMAC-SHA256 + anti-replay epoch rotated on every
 * mutation so revoked permission files copied earlier can never be replayed.
 */
export class ManuscriptPermissionStore {
  readonly filePath: string;
  private readonly integrityKey: Buffer;
  private readonly vault: SecretVault | null;
  private localEpoch: string;

  constructor(filePath: string, integrityKey?: Buffer, vault?: SecretVault | null) {
    this.filePath = resolve(filePath);
    this.vault = vault ?? null;
    this.integrityKey = integrityKey ?? resolveIntegrityKey(this.vault);
    this.localEpoch = readPermissionEpoch(this.vault);
  }

  private currentEpoch(): string {
    if (this.vault) {
      const fromVault = readPermissionEpoch(this.vault);
      if (fromVault) this.localEpoch = fromVault;
    }
    return this.localEpoch;
  }

  private loadRaw(): ManuscriptPermissionsFile {
    if (!existsSync(this.filePath)) {
      return { version: 1, allowedBookKeys: [] };
    }
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, "utf8")) as Partial<ManuscriptPermissionsFile>;
      if (parsed?.version !== 1 || !Array.isArray(parsed.allowedBookKeys)) {
        return { version: 1, allowedBookKeys: [] };
      }
      const deduped = Array.from(
        new Set(
          parsed.allowedBookKeys
            .filter((k): k is string => typeof k === "string" && k.trim().length > 0 && !k.includes("\0"))
            .map((k) => k.trim())
        )
      ).slice(0, 500);
      const epoch = this.currentEpoch();
      if (epoch && parsed.epoch !== epoch) {
        return { version: 1, allowedBookKeys: [] };
      }
      const macPayload = {
        version: 1,
        allowedBookKeys: parsed.allowedBookKeys,
        ...(epoch ? { epoch } : {})
      };
      if (!verifyIntegrityMac(this.integrityKey, `${PERM_MAC_DOMAIN}:${epoch}`, macPayload, parsed.hmac)) {
        return { version: 1, allowedBookKeys: [] };
      }
      return { version: 1, allowedBookKeys: deduped };
    } catch {
      return { version: 1, allowedBookKeys: [] };
    }
  }

  private saveRaw(data: { version: 1; allowedBookKeys: string[] }): void {
    const nextEpoch = rotatePermissionEpoch(this.vault);
    this.localEpoch = nextEpoch;
    const macPayload = { ...data, epoch: nextEpoch };
    const hmac = computeIntegrityMac(this.integrityKey, `${PERM_MAC_DOMAIN}:${nextEpoch}`, macPayload);
    atomicWriteJson(this.filePath, { ...macPayload, hmac });
  }

  isBookAllowed(bookRoot: string | null | undefined): boolean {
    if (!bookRoot || !bookRoot.trim()) return false;
    const key = toBookPermissionKey(bookRoot);
    return this.loadRaw().allowedBookKeys.includes(key);
  }

  setBookAllowed(bookRoot: string, allowed: boolean): void {
    const key = toBookPermissionKey(bookRoot);
    const current = this.loadRaw();
    const set = new Set(current.allowedBookKeys);
    if (allowed) {
      set.add(key);
    } else {
      set.delete(key);
    }
    this.saveRaw({ version: 1, allowedBookKeys: Array.from(set).slice(0, 500) });
  }
}

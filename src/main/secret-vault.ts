import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
  scryptSync
} from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { arch, hostname, platform, userInfo } from "node:os";
import { dirname, resolve } from "node:path";
import { APP_ID } from "../shared/brand";

export interface SafeStorageAdapter {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
  getSelectedStorageBackend?: () => string;
}

export interface SecretVaultOptions {
  vaultPath: string;
  safeStorage?: SafeStorageAdapter | null;
  fallbackPassphrase?: string;
  machineSeed?: string;
}

export type SecretVaultBackendMode = "safeStorage" | "keyfile" | "passphrase";

interface LegacyAesV1Envelope {
  version: 1;
  mode: "aes-256-gcm";
  salt: string;
  iv: string;
  authTag: string;
  ciphertext: string;
}

interface AesV2Envelope {
  version: 2;
  mode: "aes-256-gcm-keyfile" | "aes-256-gcm-passphrase";
  salt?: string;
  iv: string;
  authTag: string;
  ciphertext: string;
}

interface SafeStorageVaultEnvelope {
  version: 1 | 2;
  mode: "safeStorage";
  payload: string;
}

type VaultEnvelope = LegacyAesV1Envelope | AesV2Envelope | SafeStorageVaultEnvelope;

export class SecretVaultError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "SecretVaultError";
    this.code = code;
  }
}

function legacyMachineSeed(): string {
  let user = "unknown";
  try {
    user = userInfo().username || "unknown";
  } catch {
    user = "unknown";
  }
  return `${APP_ID}:${hostname()}:${user}:${platform()}:${arch()}`;
}

function isPlainStringRecord(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  for (const v of Object.values(value)) {
    if (typeof v !== "string") return false;
  }
  return true;
}

function atomicWriteFile0600(filePath: string, data: string | Buffer): void {
  const parent = dirname(filePath);
  mkdirSync(parent, { recursive: true });
  const tmpPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    if (typeof data === "string") {
      writeFileSync(tmpPath, data, { encoding: "utf8", mode: 0o600, flag: "wx" });
    } else {
      writeFileSync(tmpPath, data, { mode: 0o600, flag: "wx" });
    }
    if (process.platform !== "win32") {
      chmodSync(tmpPath, 0o600);
    }
    renameSync(tmpPath, filePath);
  } finally {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup failure
    }
  }
}

/**
 * Cross-platform encrypted key-value secret store.
 * Uses Electron safeStorage when backed by a real OS keyring (rejecting plain-equivalent `basic_text`),
 * and falls back to AES-256-GCM with a CSPRNG 32-byte keyfile (<vaultPath>.key, 0o600) or explicit passphrase.
 */
export class SecretVault {
  readonly vaultPath: string;
  readonly keyFilePath: string;
  private readonly safeStorage: SafeStorageAdapter | null;
  private readonly explicitPassphrase: string | null;
  private readonly legacySeedForV1: string;

  constructor(options: SecretVaultOptions) {
    if (!options?.vaultPath || typeof options.vaultPath !== "string") {
      throw new SecretVaultError("INVALID_VAULT_PATH", "SecretVault vaultPath must be a non-empty string");
    }
    this.vaultPath = resolve(options.vaultPath);
    this.keyFilePath = `${this.vaultPath}.key`;
    this.safeStorage = options.safeStorage ?? null;
    this.explicitPassphrase =
      typeof options.fallbackPassphrase === "string"
        ? options.fallbackPassphrase
        : typeof options.machineSeed === "string"
          ? options.machineSeed
          : null;
    this.legacySeedForV1 = this.explicitPassphrase ?? legacyMachineSeed();
  }

  getBackendMode(): SecretVaultBackendMode {
    if (this.canUseSafeStorage()) return "safeStorage";
    if (this.explicitPassphrase !== null) return "passphrase";
    return "keyfile";
  }

  get(key: string): string | null {
    this.assertValidKey(key);
    const data = this.loadSecrets();
    return Object.hasOwn(data, key) ? data[key] : null;
  }

  set(key: string, value: string): void {
    this.assertValidKey(key);
    if (typeof value !== "string" || value.includes("\0")) {
      throw new SecretVaultError("INVALID_SECRET_VALUE", "Secret value must be a valid string without null bytes");
    }
    const data = this.loadSecrets();
    data[key] = value;
    this.saveSecrets(data);
  }

  delete(key: string): boolean {
    this.assertValidKey(key);
    const data = this.loadSecrets();
    if (!Object.hasOwn(data, key)) return false;
    delete data[key];
    this.saveSecrets(data);
    return true;
  }

  has(key: string): boolean {
    this.assertValidKey(key);
    const data = this.loadSecrets();
    return Object.hasOwn(data, key);
  }

  listKeys(): string[] {
    const data = this.loadSecrets();
    return Object.keys(data).sort();
  }

  clear(): void {
    this.saveSecrets({});
  }

  private assertValidKey(key: string): void {
    if (typeof key !== "string" || !key.trim() || key.includes("\0")) {
      throw new SecretVaultError("INVALID_SECRET_KEY", "Secret key must be a non-empty string");
    }
  }

  private canUseSafeStorage(): boolean {
    if (!this.safeStorage) return false;
    try {
      if (!this.safeStorage.isEncryptionAvailable()) return false;
      if (typeof this.safeStorage.getSelectedStorageBackend === "function") {
        if (this.safeStorage.getSelectedStorageBackend() === "basic_text") {
          return false;
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  private readKeyfileKey(createIfMissing: boolean): Buffer {
    if (existsSync(this.keyFilePath)) {
      if (lstatSync(this.keyFilePath).isSymbolicLink()) {
        throw new SecretVaultError("VAULT_CORRUPT", "Secret vault keyfile cannot be a symbolic link");
      }
      const raw = readFileSync(this.keyFilePath);
      if (raw.length === 32) return raw;
      const asText = raw.toString("utf8").trim();
      if (/^[a-f0-9]{64}$/i.test(asText)) {
        return Buffer.from(asText, "hex");
      }
      throw new SecretVaultError("VAULT_CORRUPT", "Secret vault keyfile has invalid key length");
    }
    if (!createIfMissing) {
      throw new SecretVaultError("VAULT_KEY_MISSING", "Secret vault keyfile is missing");
    }
    const key = randomBytes(32);
    atomicWriteFile0600(this.keyFilePath, key);
    return key;
  }

  private decryptAesGcm(key: Buffer, ivB64: string, tagB64: string, ctB64: string): Record<string, string> {
    const iv = Buffer.from(ivB64, "base64");
    const authTag = Buffer.from(tagB64, "base64");
    const ciphertext = Buffer.from(ctB64, "base64");
    if (iv.length !== 12 || authTag.length !== 16) {
      throw new Error("Invalid AES-GCM parameter lengths");
    }
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(authTag);
    const plainBuf = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    const obj = JSON.parse(plainBuf.toString("utf8")) as unknown;
    if (!isPlainStringRecord(obj)) {
      throw new Error("Invalid decrypted secret map");
    }
    return obj;
  }

  private loadSecrets(): Record<string, string> {
    if (!existsSync(this.vaultPath)) {
      return {};
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.vaultPath, "utf8"));
    } catch {
      throw new SecretVaultError("VAULT_CORRUPT", "Secret vault file is corrupted or unreadable JSON");
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new SecretVaultError("VAULT_CORRUPT", "Secret vault envelope is invalid");
    }
    const envelope = parsed as Partial<VaultEnvelope>;
    if (envelope.version !== 1 && envelope.version !== 2) {
      throw new SecretVaultError("UNSUPPORTED_VAULT_VERSION", "Unsupported secret vault version");
    }

    if (envelope.mode === "safeStorage") {
      const canUseRealSafeStorage = this.canUseSafeStorage();
      const canMigrateLegacyV1 =
        !canUseRealSafeStorage &&
        envelope.version === 1 &&
        Boolean(this.safeStorage?.isEncryptionAvailable());

      if ((!canUseRealSafeStorage && !canMigrateLegacyV1) || !this.safeStorage) {
        throw new SecretVaultError("SAFE_STORAGE_UNAVAILABLE", "safeStorage encryption is unavailable to decrypt vault");
      }
      if (typeof envelope.payload !== "string" || !envelope.payload) {
        throw new SecretVaultError("VAULT_CORRUPT", "Missing safeStorage payload");
      }
      let obj: Record<string, string>;
      try {
        const encryptedBuf = Buffer.from(envelope.payload, "base64");
        if (encryptedBuf.length === 0) throw new Error("Empty buffer");
        const plain = this.safeStorage.decryptString(encryptedBuf);
        const parsedObj = JSON.parse(plain) as unknown;
        if (!isPlainStringRecord(parsedObj)) throw new Error("Invalid decrypted secret map");
        obj = parsedObj;
      } catch (err) {
        if (err instanceof SecretVaultError) throw err;
        throw new SecretVaultError("VAULT_TAMPERED_OR_CORRUPT", "Failed to decrypt safeStorage vault payload");
      }
      if (canMigrateLegacyV1) {
        this.saveSecrets(obj);
      }
      return obj;
    }

    if (envelope.version === 1 && envelope.mode === "aes-256-gcm") {
      if (
        typeof envelope.salt !== "string" ||
        typeof envelope.iv !== "string" ||
        typeof envelope.authTag !== "string" ||
        typeof envelope.ciphertext !== "string"
      ) {
        throw new SecretVaultError("VAULT_CORRUPT", "Incomplete AES-GCM v1 vault envelope");
      }
      let decrypted: Record<string, string>;
      try {
        const salt = Buffer.from(envelope.salt, "base64");
        if (salt.length !== 16) throw new Error("Invalid salt length");
        const key = scryptSync(this.legacySeedForV1, salt, 32);
        decrypted = this.decryptAesGcm(key, envelope.iv, envelope.authTag, envelope.ciphertext);
      } catch {
        throw new SecretVaultError(
          "VAULT_TAMPERED_OR_CORRUPT",
          "Secret vault authentication failed: data may be tampered or corrupted"
        );
      }
      // Transparently migrate legacy v1 vault to v2 on successful read
      this.saveSecrets(decrypted);
      return decrypted;
    }

    if (envelope.version === 2 && envelope.mode === "aes-256-gcm-keyfile") {
      if (
        typeof envelope.iv !== "string" ||
        typeof envelope.authTag !== "string" ||
        typeof envelope.ciphertext !== "string"
      ) {
        throw new SecretVaultError("VAULT_CORRUPT", "Incomplete keyfile AES-GCM v2 vault envelope");
      }
      const key = this.readKeyfileKey(false);
      try {
        return this.decryptAesGcm(key, envelope.iv, envelope.authTag, envelope.ciphertext);
      } catch {
        throw new SecretVaultError(
          "VAULT_TAMPERED_OR_CORRUPT",
          "Secret vault authentication failed: data may be tampered or corrupted"
        );
      }
    }

    if (envelope.version === 2 && envelope.mode === "aes-256-gcm-passphrase") {
      if (
        typeof envelope.salt !== "string" ||
        typeof envelope.iv !== "string" ||
        typeof envelope.authTag !== "string" ||
        typeof envelope.ciphertext !== "string"
      ) {
        throw new SecretVaultError("VAULT_CORRUPT", "Incomplete passphrase AES-GCM v2 vault envelope");
      }
      if (this.explicitPassphrase === null) {
        throw new SecretVaultError(
          "PASSPHRASE_REQUIRED",
          "Passphrase-encrypted vault requires explicit fallbackPassphrase"
        );
      }
      try {
        const salt = Buffer.from(envelope.salt, "base64");
        if (salt.length !== 16) throw new Error("Invalid salt length");
        const key = scryptSync(this.explicitPassphrase, salt, 32);
        return this.decryptAesGcm(key, envelope.iv, envelope.authTag, envelope.ciphertext);
      } catch {
        throw new SecretVaultError(
          "VAULT_TAMPERED_OR_CORRUPT",
          "Secret vault authentication failed: data may be tampered or corrupted"
        );
      }
    }

    throw new SecretVaultError("VAULT_CORRUPT", "Unknown secret vault encryption mode");
  }

  private saveSecrets(secrets: Record<string, string>): void {
    const plainJson = JSON.stringify(secrets);
    let envelope: VaultEnvelope;
    const mode = this.getBackendMode();

    if (mode === "safeStorage" && this.safeStorage) {
      const encrypted = this.safeStorage.encryptString(plainJson);
      envelope = {
        version: 2,
        mode: "safeStorage",
        payload: encrypted.toString("base64")
      };
    } else if (mode === "passphrase" && this.explicitPassphrase !== null) {
      const salt = randomBytes(16);
      const iv = randomBytes(12);
      const key = scryptSync(this.explicitPassphrase, salt, 32);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const ciphertext = Buffer.concat([cipher.update(plainJson, "utf8"), cipher.final()]);
      envelope = {
        version: 2,
        mode: "aes-256-gcm-passphrase",
        salt: salt.toString("base64"),
        iv: iv.toString("base64"),
        authTag: cipher.getAuthTag().toString("base64"),
        ciphertext: ciphertext.toString("base64")
      };
    } else {
      const key = this.readKeyfileKey(true);
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const ciphertext = Buffer.concat([cipher.update(plainJson, "utf8"), cipher.final()]);
      envelope = {
        version: 2,
        mode: "aes-256-gcm-keyfile",
        iv: iv.toString("base64"),
        authTag: cipher.getAuthTag().toString("base64"),
        ciphertext: ciphertext.toString("base64")
      };
    }

    atomicWriteFile0600(this.vaultPath, `${JSON.stringify(envelope, null, 2)}\n`);
  }
}

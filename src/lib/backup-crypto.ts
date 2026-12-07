import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { openSync, readSync, closeSync } from "node:fs";
import { chmod, open, readFile } from "node:fs/promises";
import { parseKeyBase64, previousMasterKeys, primaryMasterKey } from "@/lib/crypto";

export const BACKUP_MAGIC = Buffer.from("AIWBKP01", "ascii");
const SALT_LENGTH = 16;
const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;
const HEADER_LENGTH = BACKUP_MAGIC.length + SALT_LENGTH + NONCE_LENGTH;
const MIN_ENCRYPTED_LENGTH = HEADER_LENGTH + TAG_LENGTH;
const FILE_KEY_INFO = Buffer.from("ai-workbench-backup-file-v1", "ascii");
const DERIVED_MASTER_INFO = Buffer.from("ai-workbench-backup-master-v1", "ascii");

function deriveFromMaster(master: Buffer): Buffer {
  return Buffer.from(hkdfSync("sha256", master, Buffer.alloc(0), DERIVED_MASTER_INFO, 32));
}

function parseOptionalKeyList(raw: string | undefined, envName: string): Buffer[] {
  if (!raw?.trim()) return [];
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => parseKeyBase64(item, envName));
}

function resolvePrimaryBackupKey(): Buffer {
  const explicit = process.env.AIW_BACKUP_KEY?.trim();
  if (explicit) return parseKeyBase64(explicit, "AIW_BACKUP_KEY");
  return deriveFromMaster(primaryMasterKey());
}

function resolveBackupKeyCandidates(): Buffer[] {
  const candidates: Buffer[] = [];
  const seen = new Set<string>();
  const add = (key: Buffer) => {
    const id = key.toString("hex");
    if (!seen.has(id)) {
      seen.add(id);
      candidates.push(key);
    }
  };

  const explicit = process.env.AIW_BACKUP_KEY?.trim();
  if (explicit) add(parseKeyBase64(explicit, "AIW_BACKUP_KEY"));
  for (const prev of parseOptionalKeyList(process.env.AIW_BACKUP_KEY_PREVIOUS, "AIW_BACKUP_KEY_PREVIOUS")) {
    add(prev);
  }
  if (process.env.AIW_MASTER_KEY?.trim()) {
    add(deriveFromMaster(primaryMasterKey()));
  }
  for (const prevMaster of previousMasterKeys()) {
    add(deriveFromMaster(prevMaster));
  }
  if (candidates.length === 0) {
    throw new Error("缺少 AIW_BACKUP_KEY 或 AIW_MASTER_KEY，无法加密/解密备份");
  }
  return candidates;
}

function deriveFileKey(baseKey: Buffer, salt: Buffer): Buffer {
  return Buffer.from(hkdfSync("sha256", baseKey, salt, FILE_KEY_INFO, 32));
}

export function isEncryptedBackupBuffer(bytes: Buffer): boolean {
  return bytes.length >= MIN_ENCRYPTED_LENGTH && bytes.subarray(0, BACKUP_MAGIC.length).equals(BACKUP_MAGIC);
}

export function isEncryptedBackupFile(path: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const prefix = Buffer.alloc(BACKUP_MAGIC.length);
    const read = readSync(fd, prefix, 0, BACKUP_MAGIC.length, 0);
    return read === BACKUP_MAGIC.length && prefix.equals(BACKUP_MAGIC);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function encryptBackupBuffer(plaintext: Buffer): Buffer {
  const baseKey = resolvePrimaryBackupKey();
  const salt = randomBytes(SALT_LENGTH);
  const nonce = randomBytes(NONCE_LENGTH);
  const header = Buffer.concat([BACKUP_MAGIC, salt, nonce]);
  const fileKey = deriveFileKey(baseKey, salt);

  const cipher = createCipheriv("aes-256-gcm", fileKey, nonce);
  cipher.setAAD(header);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([header, tag, encrypted]);
}

export function decryptBackupBuffer(payload: Buffer): Buffer {
  if (!isEncryptedBackupBuffer(payload)) {
    throw new Error("备份文件不是有效的加密格式");
  }
  const header = payload.subarray(0, HEADER_LENGTH);
  const salt = payload.subarray(BACKUP_MAGIC.length, BACKUP_MAGIC.length + SALT_LENGTH);
  const nonce = payload.subarray(BACKUP_MAGIC.length + SALT_LENGTH, HEADER_LENGTH);
  const tag = payload.subarray(HEADER_LENGTH, HEADER_LENGTH + TAG_LENGTH);
  const ciphertext = payload.subarray(HEADER_LENGTH + TAG_LENGTH);

  let lastError: unknown;
  for (const baseKey of resolveBackupKeyCandidates()) {
    try {
      const fileKey = deriveFileKey(baseKey, salt);
      const decipher = createDecipheriv("aes-256-gcm", fileKey, nonce);
      decipher.setAAD(header);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error
    ? new Error("备份解密失败，请检查 AIW_BACKUP_KEY / AIW_MASTER_KEY 是否匹配")
    : new Error("备份解密失败");
}

async function writePrivateFile(targetPath: string, content: Buffer): Promise<void> {
  const handle = await open(targetPath, "wx", 0o600);
  try {
    await handle.writeFile(content);
  } finally {
    await handle.close();
  }
  if (process.platform !== "win32") {
    try {
      await chmod(targetPath, 0o600);
    } catch {
      // Ignore filesystems that do not support POSIX chmod.
    }
  }
}

export async function encryptBackupFile(sourcePath: string, targetPath: string): Promise<void> {
  const plain = await readFile(sourcePath);
  const encrypted = encryptBackupBuffer(plain);
  await writePrivateFile(targetPath, encrypted);
}

export async function decryptBackupFile(sourcePath: string, targetPath: string): Promise<void> {
  const encrypted = await readFile(sourcePath);
  const plain = decryptBackupBuffer(encrypted);
  await writePrivateFile(targetPath, plain);
}

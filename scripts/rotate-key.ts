import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { closeDb, getDb, hasWorkspaceDb } from "@/db/client";
import { closeIdentity, getIdentityDb, workspaceIds } from "@/db/identity";
import { decryptSecretWithMeta, encryptSecret, primaryMasterKey } from "@/lib/crypto";
import { dataRoot } from "@/lib/paths";
import { inWorkspace } from "@/lib/workspace";

const dryRun = process.argv.includes("--dry-run");

function rotateIdentitySecrets(): { scanned: number; rotated: number } {
  const db = getIdentityDb();
  const row = db
    .prepare("SELECT api_key_enc FROM site_ai_config WHERE id = 1")
    .get() as { api_key_enc?: string | null } | undefined;

  if (!row?.api_key_enc) return { scanned: 0, rotated: 0 };
  const { plaintext, usedPreviousKey } = decryptSecretWithMeta(row.api_key_enc);
  if (!usedPreviousKey) return { scanned: 1, rotated: 0 };

  if (!dryRun) {
    const reencrypted = encryptSecret(plaintext);
    if (decryptSecretWithMeta(reencrypted).plaintext !== plaintext) {
      throw new Error("site_ai_config 密钥轮换自检失败");
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("UPDATE site_ai_config SET api_key_enc = ? WHERE id = 1").run(reencrypted);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  return { scanned: 1, rotated: 1 };
}

function rotateWorkspaceSecrets(id: number): { scanned: number; rotated: number } {
  return inWorkspace(id, () => {
    if (!hasWorkspaceDb()) return { scanned: 0, rotated: 0 };
    const db = getDb();
    const rows = db
      .prepare("SELECT id, ciphertext, key_version FROM credentials ORDER BY id ASC")
      .all() as Array<{ id: number; ciphertext: string; key_version: number }>;
    let rotated = 0;
    const updates: Array<{ id: number; ciphertext: string; nextVersion: number }> = [];

    for (const row of rows) {
      const { plaintext, usedPreviousKey } = decryptSecretWithMeta(row.ciphertext);
      if (!usedPreviousKey) continue;
      const reencrypted = encryptSecret(plaintext);
      if (decryptSecretWithMeta(reencrypted).plaintext !== plaintext) {
        throw new Error(`工作区 ${id} 凭据 #${row.id} 轮换自检失败`);
      }
      updates.push({ id: Number(row.id), ciphertext: reencrypted, nextVersion: Number(row.key_version || 1) + 1 });
      rotated++;
    }

    if (!dryRun && updates.length > 0) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const stmt = db.prepare("UPDATE credentials SET ciphertext = ?, key_version = ? WHERE id = ?");
        for (const item of updates) {
          stmt.run(item.ciphertext, item.nextVersion, item.id);
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }
    return { scanned: rows.length, rotated };
  });
}

try {
  primaryMasterKey();
  const identityResult = rotateIdentitySecrets();
  const ids = new Set<number>([1, ...workspaceIds({ includeDisabled: true })]);
  const workspacesDir = join(dataRoot(), "workspaces");
  if (existsSync(workspacesDir)) {
    for (const entry of readdirSync(workspacesDir, { withFileTypes: true })) {
      if (entry.isDirectory() && /^[1-9]\d*$/.test(entry.name)) {
        ids.add(Number(entry.name));
      }
    }
  }

  let totalScanned = identityResult.scanned;
  let totalRotated = identityResult.rotated;
  for (const id of [...ids].sort((a, b) => a - b)) {
    const res = rotateWorkspaceSecrets(id);
    totalScanned += res.scanned;
    totalRotated += res.rotated;
  }

  console.log(
    dryRun
      ? `[dry-run] 扫描 ${totalScanned} 条加密凭据，其中 ${totalRotated} 条需使用当前 AIW_MASTER_KEY 重加密。`
      : `密钥轮换完成：共扫描 ${totalScanned} 条凭据，已重加密 ${totalRotated} 条。确认无误后可移除 AIW_MASTER_KEY_PREVIOUS。`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  closeDb();
  closeIdentity();
}

import { decryptBackupFile, encryptBackupFile, isEncryptedBackupFile } from "@/lib/backup-crypto";
import { stampBackup, validateRestore } from "@/lib/backup-metadata";

const [command, firstPath, secondPath, target] = process.argv.slice(2);

async function main() {
  if (command === "stamp" && firstPath && secondPath) {
    stampBackup(firstPath, secondPath);
    return;
  }
  if (command === "validate" && firstPath && secondPath) {
    console.log(validateRestore(firstPath, secondPath, target === "explicit"));
    return;
  }
  if (command === "is-encrypted" && firstPath) {
    process.exitCode = isEncryptedBackupFile(firstPath) ? 0 : 1;
    return;
  }
  if (command === "encrypt" && firstPath && secondPath) {
    if (target) stampBackup(firstPath, target);
    await encryptBackupFile(firstPath, secondPath);
    return;
  }
  if (command === "decrypt" && firstPath && secondPath) {
    await decryptBackupFile(firstPath, secondPath);
    return;
  }
  console.error("usage: backup-crypto.ts <encrypt|decrypt|is-encrypted|stamp|validate> <source> [destination] [target]");
  process.exitCode = 2;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

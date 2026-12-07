import { decryptBackupFile, encryptBackupFile, isEncryptedBackupFile } from "@/lib/backup-crypto";

const [command, firstPath, secondPath] = process.argv.slice(2);

async function main() {
  if (command === "is-encrypted" && firstPath) {
    process.exitCode = isEncryptedBackupFile(firstPath) ? 0 : 1;
    return;
  }
  if (command === "encrypt" && firstPath && secondPath) {
    await encryptBackupFile(firstPath, secondPath);
    return;
  }
  if (command === "decrypt" && firstPath && secondPath) {
    await decryptBackupFile(firstPath, secondPath);
    return;
  }
  console.error("usage: backup-crypto.ts <encrypt|decrypt|is-encrypted> <source> [target]");
  process.exitCode = 2;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

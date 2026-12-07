import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { workspaceId } from "@/lib/workspace";

function privateDirectory(path: string): string {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    try {
      chmodSync(path, 0o700);
    } catch {
      // Ignore filesystems that do not support POSIX chmod.
    }
  }
  return path;
}

export function hardenSqlitePermissions(dbPath: string): void {
  if (process.platform === "win32") return;
  for (const candidate of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try {
      chmodSync(candidate, 0o600);
    } catch {
      // File may not exist yet or filesystem may ignore POSIX mode.
    }
  }
}

export function dataRoot(): string {
  return privateDirectory(process.env.AIW_DATA_DIR || join(process.cwd(), "data"));
}

export function backupRoot(): string {
  return privateDirectory(process.env.AIW_BACKUP_DIR || join(process.cwd(), "backups"));
}

export function dataDirectory(): string {
  const id = workspaceId();
  return id === 1 ? dataRoot() : privateDirectory(join(dataRoot(), "workspaces", String(id)));
}

export function backupDirectory(): string {
  const root = backupRoot();
  const id = workspaceId();
  return privateDirectory(id === 1 ? root : join(root, "workspaces", String(id)));
}

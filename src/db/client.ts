import { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { dataDirectory, hardenSqlitePermissions } from "@/lib/paths";
import { workspaceId } from "@/lib/workspace";

const databases = new Map<string, DatabaseSync>();

export function hasWorkspaceDb(): boolean {
  const id = workspaceId();
  const root = process.env.AIW_DATA_DIR || join(process.cwd(), "data");
  const path = id === 1 ? join(root, "workbench.db") : join(root, "workspaces", String(id), "workbench.db");
  return databases.has(path) || existsSync(path);
}

export function getDb(): DatabaseSync {
  const path = join(dataDirectory(), "workbench.db");
  const database = databases.get(path);
  if (database) return database;
  const db = new DatabaseSync(path);
  db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  hardenSqlitePermissions(path);
  db.exec("CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL);");
  const migrationPath = join(process.cwd(), "src/db/migrations");
  const migrations = readdirSync(migrationPath).filter((name) => name.endsWith(".sql")).sort();
  for (const name of migrations) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const alreadyApplied = db.prepare("SELECT 1 FROM _migrations WHERE name = ?").get(name);
      if (!alreadyApplied) {
        db.exec(readFileSync(join(migrationPath, name), "utf8"));
        db.prepare("INSERT INTO _migrations(name, applied_at) VALUES (?, ?)").run(name, new Date().toISOString());
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      db.close();
      throw error;
    }
  }
  databases.set(path, db);
  return db;
}

export function closeWorkspaceDb(id: number): void {
  if (id <= 1) return;
  const root = process.env.AIW_DATA_DIR || join(process.cwd(), "data");
  const path = join(root, "workspaces", String(id), "workbench.db");
  const existing = databases.get(path);
  if (existing) {
    existing.close();
    databases.delete(path);
  }
}

export function closeDb(): void {
  for (const db of databases.values()) db.close();
  databases.clear();
}

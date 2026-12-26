import { DatabaseSync } from "node:sqlite";

// This table belongs to the copy only. It travels inside the encrypted snapshot.
export function stampBackup(path: string, target: string) {
  const copy = new DatabaseSync(path);
  try {
    checkSchema(copy, target);
    copy.exec("PRAGMA journal_mode = DELETE; CREATE TABLE _aiw_backup (target TEXT NOT NULL, created_at TEXT NOT NULL)");
    copy.prepare("INSERT INTO _aiw_backup VALUES (?, ?)").run(target, new Date().toISOString());
  } finally {
    copy.close();
  }
}

function checkSchema(copy: DatabaseSync, target: string) {
  const identity = target === "identity";
  if (!identity && !/^workspace:[1-9]\d*$/.test(target)) throw new Error("备份目标编号无效");
  const tables = new Set(copy.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(row => row.name));
  const required = identity ? ["users", "sessions", "_identity_migrations"] : ["accounts", "subscriptions", "usage_daily", "_migrations"];
  if (tables.has(identity ? "accounts" : "users") || required.some(name => !tables.has(name))) {
    throw new Error("备份库类型与目标不匹配或缺少必要的表");
  }
  const initial = identity
    ? copy.prepare("SELECT 1 FROM _identity_migrations WHERE name = '001_team_alias.sql'").get()
    : copy.prepare("SELECT 1 FROM _migrations WHERE name = '001_init.sql'").get();
  if (!initial) throw new Error("备份缺少初始迁移记录");
  return tables;
}

// Only run on the isolated restore candidate, never on the user's original file.
export function validateRestore(path: string, target: string, explicit: boolean) {
  const copy = new DatabaseSync(path);
  try {
    const tables = checkSchema(copy, target);
    if (copy.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok" || copy.prepare("PRAGMA foreign_key_check").get()) {
      throw new Error("备份完整性或外键检查失败");
    }
    let created = "旧版备份，来源编号不可核实";
    if (tables.has("_aiw_backup")) {
      const rows = copy.prepare("SELECT target, created_at FROM _aiw_backup").all();
      if (rows.length !== 1 || rows[0].target !== target) throw new Error("备份来源与恢复目标不一致");
      created = String(rows[0].created_at);
      copy.exec("PRAGMA journal_mode = DELETE; DROP TABLE _aiw_backup");
    } else if (!explicit) {
      throw new Error("旧备份未标记来源，请明确指定 workbench、identity 或 workspace:<编号>");
    }
    const count = copy.prepare(target === "identity" ? "SELECT COUNT(*) AS n FROM users" : "SELECT COUNT(*) AS n FROM accounts").get();
    return { target, created, records: count?.n };
  } finally {
    copy.close();
  }
}

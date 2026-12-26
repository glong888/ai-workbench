import { createUsageCache } from "./usage-cache";
import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { dataRoot, hardenSqlitePermissions } from "@/lib/paths";
import type { ChampionQuote } from "@/lib/champion";
import { shiftUsageDate } from "@/lib/usage-analytics";
import { isNewPasswordLengthValid, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "@/lib/password-policy";
import { codexMockEnabled, quotaReportSchema, type ConnectorMode, type ConnectorState, type QuotaReport } from "@/lib/codex-connector";
import {
  workbuddyMockEnabled,
  workbuddyReportSchema,
  type WorkbuddyConnectorMode,
  type WorkbuddyConnectorState,
  type WorkbuddyReport,
} from "@/lib/workbuddy-connector";
import {
  dshMockEnabled,
  dshReportSchema,
  type DshConnectorMode,
  type DshConnectorState,
  type DshReport,
} from "@/lib/dsh-connector";
import {
  piMockEnabled,
  piReportSchema,
  type PiConnectorMode,
  type PiConnectorState,
  type PiReport,
} from "@/lib/pi-connector";
import { upsertCodexUsageRows } from "@/db/codex-usage";
import { readWorkbuddySnapshotRows, upsertWorkbuddyUsageRows } from "@/db/workbuddy-usage";
import { readDshSnapshotRows, upsertDshUsageRows } from "@/db/dsh-usage";
import { readPiSnapshotRows, upsertPiUsageRows } from "@/db/pi-usage";
import { formatRetryWait, USERNAME_PATTERN, validateUsernameInput } from "@/lib/username-policy";

const dummySalt = randomBytes(16);
const dummyHash = randomBytes(64);
const usernamePattern = USERNAME_PATTERN;
const passwordOptions = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
export const sessionSeconds = 7 * 24 * 60 * 60;

function passwordDigest(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, passwordOptions, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

let identityDb: DatabaseSync | undefined;

function identity() {
  if (identityDb) return identityDb;
  const dbPath = join(dataRoot(), "identity.db");
  const db = new DatabaseSync(dbPath);
  db.exec(`PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      salt TEXT NOT NULL,
      password_hash TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires_at);
    CREATE TABLE IF NOT EXISTS login_limits (bucket TEXT PRIMARY KEY, count INTEGER NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS _identity_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL);
  `);
  const migrationPath = join(process.cwd(), "src/db/identity-migrations");
  for (const name of readdirSync(migrationPath).filter((item) => item.endsWith(".sql")).sort()) {
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!db.prepare("SELECT 1 FROM _identity_migrations WHERE name = ?").get(name)) {
        db.exec(readFileSync(join(migrationPath, name), "utf8"));
        db.prepare("INSERT INTO _identity_migrations(name, applied_at) VALUES (?, ?)").run(name, new Date().toISOString());
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      db.close();
      throw error;
    }
  }
  const ensureColumn = (table: string, column: string, definition: string): boolean => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
      return true;
    }
    return false;
  };
  ensureColumn("users", "disabled_at", "TEXT");
  ensureColumn("users", "created_at", "TEXT");
  ensureColumn("users", "avatar_data", "TEXT");
  ensureColumn("users", "current_quote", "TEXT");
  ensureColumn("users", "email_verified_at", "TEXT");
  ensureColumn("users", "hide_team_spend", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn("news_items", "content_json", "TEXT NOT NULL DEFAULT ''");
  db.exec("BEGIN IMMEDIATE");
  try {
    ensureColumn("shared_quota_members", "last_collection", "TEXT");
    ensureColumn("shared_quota_cycles", "reset_estimated", "INTEGER NOT NULL DEFAULT 0");
    if (ensureColumn("shared_quota_cycles", "observation_source", "TEXT NOT NULL DEFAULT 'legacy'")) {
      db.exec("UPDATE shared_quota_cycles SET observation_source = 'manual' WHERE source_device_id = 'manual-web'");
    }
    if (ensureColumn("shared_quota_cycles", "superseded", "INTEGER NOT NULL DEFAULT 0")) {
      // Retain displaced deadlines for audit, but don't revive them after a corrected reset expires.
      db.exec(`UPDATE shared_quota_cycles AS old SET superseded = 1 WHERE EXISTS (
        SELECT 1 FROM shared_quota_cycles AS newer
        WHERE newer.pool_id = old.pool_id AND newer.model_pool = old.model_pool
          AND newer.window_kind = old.window_kind AND newer.sampled_at_ms > old.sampled_at_ms
          AND newer.reset_at_ms < old.reset_at_ms AND newer.reset_at_ms > newer.sampled_at_ms
      )`);
    }
    ensureColumn("ai_model_releases", "canonical_slug", "TEXT NOT NULL DEFAULT ''");
    const addedChampionNotifiedAt = ensureColumn("daily_champions", "notified_at", "TEXT");
    ensureColumn("daily_champions", "notify_lease_until", "INTEGER");
    ensureColumn("daily_champions", "notify_claim_token", "TEXT");
    const addedChampionNotifyState = ensureColumn("daily_champions", "notify_state", "TEXT NOT NULL DEFAULT 'pending'");
    if (addedChampionNotifiedAt) {
      db.exec("UPDATE daily_champions SET notified_at = created_at, notify_state = 'sent' WHERE notified_at IS NULL");
    } else if (addedChampionNotifyState) {
      db.exec("UPDATE daily_champions SET notify_state = 'sent' WHERE notified_at IS NOT NULL");
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    db.close();
    throw error;
  }
  hardenSqlitePermissions(dbPath);
  identityDb = db;
  return db;
}

export function getIdentityDb() {
  return identity();
}

export function closeIdentity() {
  identityDb?.close();
  identityDb = undefined;
}

export function checkIdentityHealth() {
  identity().prepare("SELECT 1").get();
}

export function normalizeUsername(username: string) {
  return username.trim().toLowerCase();
}

export function workspaceIds(options?: { includeDisabled?: boolean }): number[] {
  const sql = options?.includeDisabled
    ? "SELECT id FROM users ORDER BY id"
    : "SELECT id FROM users WHERE disabled_at IS NULL ORDER BY id";
  return identity().prepare(sql).all().map(({ id }) => Number(id));
}

export function findWorkspaceUser(userId: number): { id: number; teamAlias: string } | null {
  const row = identity().prepare("SELECT id, team_alias FROM users WHERE id = ? AND disabled_at IS NULL").get(userId);
  return row ? { id: Number(row.id), teamAlias: String(row.team_alias) } : null;
}

export function indexPublishedShare(entryId: string, userId: number): void {
  identity().prepare("INSERT INTO published_shares(entry_id, user_id) VALUES (?, ?) ON CONFLICT(entry_id) DO UPDATE SET user_id = excluded.user_id").run(entryId, userId);
}

export function removePublishedShare(entryId: string): void {
  identity().prepare("DELETE FROM published_shares WHERE entry_id = ?").run(entryId);
}

export function findPublishedShareOwner(entryId: string): number | null {
  const row = identity().prepare("SELECT user_id FROM published_shares WHERE entry_id = ?").get(entryId);
  return row ? Number(row.user_id) : null;
}

export function isSharesBackfilled(): boolean {
  return Boolean(identity().prepare("SELECT 1 FROM identity_meta WHERE key = 'published_shares_backfilled'").get());
}

export function markSharesBackfilled(): void {
  identity().prepare("INSERT OR REPLACE INTO identity_meta(key, value) VALUES ('published_shares_backfilled', '1')").run();
}

export function updateTeamAlias(userId: number, alias: string): string {
  return updateMemberProfile(userId, { teamAlias: alias }).teamAlias;
}

export function updateMemberProfile(
  userId: number,
  { teamAlias, notificationEmail, hideTeamSpend }: { teamAlias?: string; notificationEmail?: string; hideTeamSpend?: boolean },
) {
  const clean = teamAlias?.trim();
  if (clean !== undefined && (clean.length > 32 || /[\p{Cc}\p{Bidi_Control}]/u.test(clean))) {
    throw new Error("团队代号不能超过 32 个字符，也不能包含控制字符");
  }
  if (clean !== undefined && /^成员\s*\d+$/u.test(clean.normalize("NFKC"))) throw new Error("这个格式保留给匿名成员，请换一个代号");
  try {
    const trimmedEmail = notificationEmail === undefined ? undefined : notificationEmail.trim();
    const normalizedEmail = trimmedEmail === undefined ? undefined : trimmedEmail.toLowerCase();
    if (normalizedEmail) {
      const verifiedOwner = identity().prepare(
        "SELECT id FROM users WHERE lower(trim(notification_email)) = ? AND email_verified_at IS NOT NULL AND disabled_at IS NULL AND id != ?",
      ).get(normalizedEmail, userId);
      if (verifiedOwner) {
        throw new Error("该邮箱已被其他成员验证绑定，请换用其他邮箱");
      }
    }
    const updated = identity().prepare(`UPDATE users SET
      team_alias = COALESCE(?, team_alias),
      email_verified_at = CASE
        WHEN ? AND lower(trim(COALESCE(notification_email, ''))) != ? THEN NULL
        ELSE email_verified_at
      END,
      notification_email = CASE WHEN ? THEN ? ELSE notification_email END,
      hide_team_spend = CASE WHEN ? THEN ? ELSE hide_team_spend END
      WHERE id = ? RETURNING team_alias, notification_email, email_verified_at, hide_team_spend`).get(
      clean ?? null,
      Number(normalizedEmail !== undefined),
      normalizedEmail ?? "",
      Number(trimmedEmail !== undefined),
      trimmedEmail || null,
      Number(hideTeamSpend !== undefined),
      hideTeamSpend ? 1 : 0,
      userId,
    ) as
      { team_alias: string; notification_email: string | null; email_verified_at: string | null; hide_team_spend: number | null } | undefined;
    if (!updated) throw new Error("找不到用户");
    return {
      teamAlias: updated.team_alias,
      notificationEmail: updated.notification_email ?? "",
      emailVerifiedAt: updated.email_verified_at ?? null,
      hideTeamSpend: Boolean(updated.hide_team_spend),
    };
  } catch (error) {
    if (error instanceof Error && error.message.includes("UNIQUE constraint failed: users.team_alias")) {
      throw new Error("这个团队代号已经被使用");
    }
    throw error;
  }
}

export function listWorkspaceUsers(): { id: number; teamAlias: string; hideTeamSpend: boolean }[] {
  return identity().prepare("SELECT id, team_alias, hide_team_spend FROM users WHERE disabled_at IS NULL ORDER BY id").all()
    .map(({ id, team_alias, hide_team_spend }) => ({
      id: Number(id),
      teamAlias: String(team_alias),
      hideTeamSpend: Boolean(hide_team_spend),
    }));
}

export function findWorkspaceId(username: string): number | null {
  const user = identity().prepare("SELECT id FROM users WHERE username = ?").get(normalizeUsername(username));
  return user ? Number(user.id) : null;
}

export async function setLogin(username: string, password: string, reset = false) {
  const checked = validateUsernameInput(username);
  username = checked.normalized;
  if (!checked.valid) throw new Error(checked.error);
  if (!isNewPasswordLengthValid(password)) throw new Error(`密码须为 ${MIN_PASSWORD_LENGTH}–${MAX_PASSWORD_LENGTH} 个字符`);
  const salt = randomBytes(16);
  const hash = await passwordDigest(password, salt);
  const db = identity();
  db.exec("BEGIN IMMEDIATE");
  try {
    if (reset) {
      const result = db.prepare("UPDATE users SET salt = ?, password_hash = ? WHERE username = ?").run(salt.toString("hex"), hash.toString("hex"), username);
      if (!result.changes) throw new Error("找不到用户");
      db.prepare("DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE username = ?)").run(username);
      db.prepare("UPDATE codex_connectors SET token_hash = NULL, expires_at = NULL WHERE user_id = (SELECT id FROM users WHERE username = ?)").run(username);
      db.prepare("UPDATE workbuddy_connectors SET token_hash = NULL, expires_at = NULL WHERE user_id = (SELECT id FROM users WHERE username = ?)").run(username);
      db.prepare("UPDATE dsh_connectors SET token_hash = NULL, expires_at = NULL WHERE user_id = (SELECT id FROM users WHERE username = ?)").run(username);
      db.prepare("UPDATE pi_connectors SET token_hash = NULL, expires_at = NULL WHERE user_id = (SELECT id FROM users WHERE username = ?)").run(username);
      db.prepare("UPDATE shared_quota_members SET token_hash = NULL, token_expires_at = NULL WHERE user_id = (SELECT id FROM users WHERE username = ?)").run(username);
      db.prepare("DELETE FROM login_limits WHERE bucket = ?").run(`user:${username}`);
    } else {
      if (db.prepare("SELECT 1 FROM users WHERE username = ?").get(username)) throw new Error("用户名已存在");
      db.prepare("INSERT INTO users(username, salt, password_hash, created_at) VALUES (?, ?, ?, ?)").run(username, salt.toString("hex"), hash.toString("hex"), new Date().toISOString());
    }
    const id = Number(db.prepare("SELECT id FROM users WHERE username = ?").get(username)?.id);
    db.exec("COMMIT");
    return id;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function readCodexConnectors(userId: number): ConnectorState[] {
  const rows = identity().prepare("SELECT mode, expires_at, report_json FROM codex_connectors WHERE user_id = ?").all(userId);
  const modes: ConnectorMode[] = codexMockEnabled() ? ["local", "mock"] : ["local"];
  return modes.map((mode) => {
    const row = rows.find((item) => item.mode === mode);
    return {
      mode,
      expiresAt: typeof row?.expires_at === "number" ? new Date(row.expires_at).toISOString() : null,
      report: typeof row?.report_json === "string" ? quotaReportSchema.parse(JSON.parse(row.report_json)) : null,
    };
  });
}

export function issueCodexConnector(userId: number, mode: ConnectorMode) {
  const token = `aiw_quota_${randomBytes(32).toString("base64url")}`;
  const expiresAt = Date.now() + 30 * 24 * 60 * 60 * 1000;
  identity().prepare(`INSERT INTO codex_connectors (user_id, mode, token_hash, expires_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id, mode) DO UPDATE SET token_hash = excluded.token_hash, expires_at = excluded.expires_at`)
    .run(userId, mode, hashToken(token), expiresAt);
  return { token, expiresAt: new Date(expiresAt).toISOString() };
}

export function revokeCodexConnector(userId: number, mode: ConnectorMode) {
  identity().prepare("UPDATE codex_connectors SET token_hash = NULL, expires_at = NULL WHERE user_id = ? AND mode = ?").run(userId, mode);
}

export function hasActiveCodexToken(token: string, now: number): boolean {
  return Boolean(
    identity()
      .prepare(`SELECT 1 FROM codex_connectors c JOIN users u ON u.id = c.user_id
        WHERE c.token_hash = ? AND c.expires_at > ? AND u.disabled_at IS NULL`)
      .get(hashToken(token), now),
  );
}

export function takeSnapshotInvalidAttempt(bucket = "codex-snapshot-invalid"): boolean {
  const db = identity();
  const now = Date.now();
  const take = db.prepare(`INSERT INTO login_limits(bucket, count, expires_at) VALUES (?, 1, ?)
    ON CONFLICT(bucket) DO UPDATE SET count = login_limits.count + 1
    WHERE login_limits.count < ? RETURNING count`);
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("DELETE FROM login_limits WHERE expires_at <= ?").run(now);
    const allowed = Boolean(take.get(bucket, now + 60_000, 60));
    if (allowed) db.exec("COMMIT");
    else db.exec("ROLLBACK");
    return allowed;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function recordCodexReport(token: string, report: QuotaReport, now: number) {
  const db = identity();
  const hash = hashToken(token);
  const { usage, deviceId, ...snapshotOnly } = report;
  const serializedSnapshot = JSON.stringify(snapshotOnly);
  db.exec("BEGIN IMMEDIATE");
  try {
    const active = db.prepare(`SELECT c.user_id FROM codex_connectors c JOIN users u ON u.id = c.user_id
      WHERE c.token_hash = ? AND c.expires_at > ? AND c.mode = ? AND u.disabled_at IS NULL`)
      .get(hash, now, report.mode);
    if (!active) {
      db.exec("ROLLBACK");
      return "unauthorized";
    }
    const userId = Number(active.user_id);
    const updated = db.prepare(`UPDATE codex_connectors SET event_id = ?, sampled_at = ?, report_json = ?
      WHERE token_hash = ? AND expires_at > ? AND mode = ?
      AND (sampled_at IS NULL OR (sampled_at < ? AND event_id <> ?))`)
      .run(report.eventId, report.sampledAt, serializedSnapshot, hash, now, report.mode, report.sampledAt, report.eventId);

    let usageStored = 0;
    if (report.mode === "local" && usage && usage.length > 0) {
      usageStored = upsertCodexUsageRows(db, userId, deviceId || "default", usage, report.sampledAt, now);
    }
    db.exec("COMMIT");
    return updated.changes || usageStored > 0 ? "stored" : "ignored";
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function readWorkbuddyConnectors(userId: number): WorkbuddyConnectorState[] {
  const rows = identity().prepare("SELECT mode, expires_at, report_json FROM workbuddy_connectors WHERE user_id = ?").all(userId);
  const modes: WorkbuddyConnectorMode[] = workbuddyMockEnabled() ? ["local", "mock"] : ["local"];
  const localUsage = readWorkbuddySnapshotRows(userId);
  return modes.map((mode) => {
    const row = rows.find((item) => item.mode === mode);
    let report: WorkbuddyReport | null = null;
    if (typeof row?.report_json === "string") {
      try {
        const parsed = workbuddyReportSchema.parse(JSON.parse(row.report_json));
        report = mode === "local" ? { ...parsed, usage: localUsage } : parsed;
      } catch {
        report = null;
      }
    }
    return {
      mode,
      expiresAt: typeof row?.expires_at === "number" ? new Date(row.expires_at).toISOString() : null,
      report,
    };
  });
}

export function issueWorkbuddyConnector(userId: number, mode: WorkbuddyConnectorMode) {
  const token = `aiw_wb_${randomBytes(32).toString("base64url")}`;
  const expiresAt = Date.now() + 30 * 24 * 60 * 60 * 1000;
  identity().prepare(`INSERT INTO workbuddy_connectors (user_id, mode, token_hash, expires_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id, mode) DO UPDATE SET token_hash = excluded.token_hash, expires_at = excluded.expires_at`)
    .run(userId, mode, hashToken(token), expiresAt);
  return { token, expiresAt: new Date(expiresAt).toISOString() };
}

export function revokeWorkbuddyConnector(userId: number, mode: WorkbuddyConnectorMode) {
  identity().prepare("UPDATE workbuddy_connectors SET token_hash = NULL, expires_at = NULL WHERE user_id = ? AND mode = ?").run(userId, mode);
}

export function hasActiveWorkbuddyToken(token: string, now: number): boolean {
  return Boolean(
    identity()
      .prepare(`SELECT 1 FROM workbuddy_connectors c JOIN users u ON u.id = c.user_id
        WHERE c.token_hash = ? AND c.expires_at > ? AND u.disabled_at IS NULL`)
      .get(hashToken(token), now),
  );
}

export function recordWorkbuddyReport(token: string, report: WorkbuddyReport, now: number) {
  const db = identity();
  const hash = hashToken(token);
  const { usage, ...snapshotOnly } = report;
  const serializedSnapshot = JSON.stringify(report.mode === "mock" ? report : snapshotOnly);
  db.exec("BEGIN IMMEDIATE");
  try {
    const active = db.prepare(`SELECT c.user_id FROM workbuddy_connectors c JOIN users u ON u.id = c.user_id
      WHERE c.token_hash = ? AND c.expires_at > ? AND c.mode = ? AND u.disabled_at IS NULL`)
      .get(hash, now, report.mode);
    if (!active) {
      db.exec("ROLLBACK");
      return "unauthorized";
    }
    const userId = Number(active.user_id);
    const updated = db.prepare(`UPDATE workbuddy_connectors SET event_id = ?, sampled_at = ?, report_json = ?
      WHERE token_hash = ? AND expires_at > ? AND mode = ?
      AND (sampled_at IS NULL OR (sampled_at < ? AND event_id <> ?))`)
      .run(report.eventId, report.sampledAt, serializedSnapshot, hash, now, report.mode, report.sampledAt, report.eventId);

    let usageStored = 0;
    if (report.mode === "local" && usage && usage.length > 0) {
      usageStored = upsertWorkbuddyUsageRows(db, userId, report.deviceId, usage, report.sampledAt, now);
    }
    db.exec("COMMIT");
    return updated.changes || usageStored > 0 ? "stored" : "ignored";
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function readDshConnectors(userId: number): DshConnectorState[] {
  const rows = identity().prepare("SELECT mode, expires_at, report_json FROM dsh_connectors WHERE user_id = ?").all(userId);
  const modes: DshConnectorMode[] = dshMockEnabled() ? ["local", "mock"] : ["local"];
  const localUsage = readDshSnapshotRows(userId);
  return modes.map((mode) => {
    const row = rows.find((item) => item.mode === mode);
    let report: DshReport | null = null;
    if (typeof row?.report_json === "string") {
      try {
        const parsed = dshReportSchema.parse(JSON.parse(row.report_json));
        report = mode === "local" ? { ...parsed, usage: localUsage } : parsed;
      } catch {
        report = null;
      }
    }
    return {
      mode,
      expiresAt: typeof row?.expires_at === "number" ? new Date(row.expires_at).toISOString() : null,
      report,
    };
  });
}

export function issueDshConnector(userId: number, mode: DshConnectorMode) {
  const token = `aiw_dsh_${randomBytes(32).toString("base64url")}`;
  const expiresAt = Date.now() + 30 * 24 * 60 * 60 * 1000;
  identity().prepare(`INSERT INTO dsh_connectors (user_id, mode, token_hash, expires_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id, mode) DO UPDATE SET token_hash = excluded.token_hash, expires_at = excluded.expires_at`)
    .run(userId, mode, hashToken(token), expiresAt);
  return { token, expiresAt: new Date(expiresAt).toISOString() };
}

export function revokeDshConnector(userId: number, mode: DshConnectorMode) {
  identity().prepare("UPDATE dsh_connectors SET token_hash = NULL, expires_at = NULL WHERE user_id = ? AND mode = ?").run(userId, mode);
}

export function hasActiveDshToken(token: string, now: number): boolean {
  return Boolean(
    identity()
      .prepare(`SELECT 1 FROM dsh_connectors c JOIN users u ON u.id = c.user_id
        WHERE c.token_hash = ? AND c.expires_at > ? AND u.disabled_at IS NULL`)
      .get(hashToken(token), now),
  );
}

export function recordDshReport(token: string, report: DshReport, now: number) {
  const db = identity();
  const hash = hashToken(token);
  const { usage, ...snapshotOnly } = report;
  const serializedSnapshot = JSON.stringify(report.mode === "mock" ? report : snapshotOnly);
  db.exec("BEGIN IMMEDIATE");
  try {
    const active = db.prepare(`SELECT c.user_id FROM dsh_connectors c JOIN users u ON u.id = c.user_id
      WHERE c.token_hash = ? AND c.expires_at > ? AND c.mode = ? AND u.disabled_at IS NULL`)
      .get(hash, now, report.mode);
    if (!active) {
      db.exec("ROLLBACK");
      return "unauthorized";
    }
    const userId = Number(active.user_id);
    const updated = db.prepare(`UPDATE dsh_connectors SET event_id = ?, sampled_at = ?, report_json = ?
      WHERE token_hash = ? AND expires_at > ? AND mode = ?
      AND (sampled_at IS NULL OR (sampled_at < ? AND event_id <> ?))`)
      .run(report.eventId, report.sampledAt, serializedSnapshot, hash, now, report.mode, report.sampledAt, report.eventId);

    let usageStored = 0;
    if (report.mode === "local" && usage && usage.length > 0) {
      usageStored = upsertDshUsageRows(db, userId, report.deviceId, usage, report.sampledAt, now);
    }
    db.exec("COMMIT");
    return updated.changes || usageStored > 0 ? "stored" : "ignored";
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function readPiConnectors(userId: number): PiConnectorState[] {
  const rows = identity().prepare("SELECT mode, expires_at, report_json FROM pi_connectors WHERE user_id = ?").all(userId);
  const modes: PiConnectorMode[] = piMockEnabled() ? ["local", "mock"] : ["local"];
  const localUsage = readPiSnapshotRows(userId);
  return modes.map((mode) => {
    const row = rows.find((item) => item.mode === mode);
    let report: PiReport | null = null;
    if (typeof row?.report_json === "string") {
      try {
        const parsed = piReportSchema.parse(JSON.parse(row.report_json));
        report = mode === "local" ? { ...parsed, usage: localUsage } : parsed;
      } catch {
        report = null;
      }
    }
    return {
      mode,
      expiresAt: typeof row?.expires_at === "number" ? new Date(row.expires_at).toISOString() : null,
      report,
    };
  });
}

export function issuePiConnector(userId: number, mode: PiConnectorMode) {
  const token = `aiw_pi_${randomBytes(32).toString("base64url")}`;
  const expiresAt = Date.now() + 30 * 24 * 60 * 60 * 1000;
  identity().prepare(`INSERT INTO pi_connectors (user_id, mode, token_hash, expires_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id, mode) DO UPDATE SET token_hash = excluded.token_hash, expires_at = excluded.expires_at`)
    .run(userId, mode, hashToken(token), expiresAt);
  return { token, expiresAt: new Date(expiresAt).toISOString() };
}

export function revokePiConnector(userId: number, mode: PiConnectorMode) {
  identity().prepare("UPDATE pi_connectors SET token_hash = NULL, expires_at = NULL WHERE user_id = ? AND mode = ?").run(userId, mode);
}

export function hasActivePiToken(token: string, now: number): boolean {
  return Boolean(
    identity()
      .prepare(`SELECT 1 FROM pi_connectors c JOIN users u ON u.id = c.user_id
        WHERE c.token_hash = ? AND c.expires_at > ? AND u.disabled_at IS NULL`)
      .get(hashToken(token), now),
  );
}

export function recordPiReport(token: string, report: PiReport, now: number) {
  const db = identity();
  const hash = hashToken(token);
  const { usage, replaceWindow, ...snapshotOnly } = report;
  const serializedSnapshot = JSON.stringify(report.mode === "mock" ? report : snapshotOnly);
  db.exec("BEGIN IMMEDIATE");
  try {
    const active = db.prepare(`SELECT c.user_id FROM pi_connectors c JOIN users u ON u.id = c.user_id
      WHERE c.token_hash = ? AND c.expires_at > ? AND c.mode = ? AND u.disabled_at IS NULL`)
      .get(hash, now, report.mode);
    if (!active) {
      db.exec("ROLLBACK");
      return "unauthorized";
    }
    const userId = Number(active.user_id);
    const updated = db.prepare(`UPDATE pi_connectors SET event_id = ?, sampled_at = ?, report_json = ?
      WHERE token_hash = ? AND expires_at > ? AND mode = ?
      AND (sampled_at IS NULL OR (sampled_at < ? AND event_id <> ?))`)
      .run(report.eventId, report.sampledAt, serializedSnapshot, hash, now, report.mode, report.sampledAt, report.eventId);

    let usageStored = 0;
    if (report.mode === "local" && Array.isArray(usage) && (usage.length > 0 || Boolean(replaceWindow))) {
      usageStored = upsertPiUsageRows(db, userId, report.deviceId, usage, report.sampledAt, now, replaceWindow);
    }
    db.exec("COMMIT");
    return updated.changes || usageStored > 0 ? "stored" : "ignored";
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

const validToken = (token: string | undefined): token is string => typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token);

export function sessionUser(token: string | undefined) {
  if (!validToken(token)) return null;
  const row = identity().prepare(`SELECT u.id, u.username, u.team_alias FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled_at IS NULL`).get(hashToken(token), Date.now());
  return row ? { id: Number(row.id), username: String(row.username), teamAlias: String(row.team_alias) } : null;
}

export function revokeSession(token: string | undefined) {
  if (validToken(token)) identity().prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
}

function takeAuthAttempt(
  db: DatabaseSync,
  bucket: string,
  options?: { maxAttempts?: number; windowMs?: number; nowMs?: number; clientIp?: string },
): { allowed: boolean; retryAfterSeconds: number } {
  const now = options?.nowMs ?? Date.now();
  const maxAttempts = options?.maxAttempts ?? 8;
  const windowMs = options?.windowMs ?? 15 * 60_000;
  const ipBucket = options?.clientIp ? `ip:${options.clientIp.slice(0, 64)}` : null;
  const globalMax = ipBucket ? 300 : 60;
  const take = db.prepare(`INSERT INTO login_limits(bucket, count, expires_at) VALUES (?, 1, ?)
    ON CONFLICT(bucket) DO UPDATE SET count = login_limits.count + 1
    WHERE login_limits.count < ? RETURNING count`);
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("DELETE FROM login_limits WHERE expires_at <= ?").run(now);
    // Check per-account bucket first, then per-IP bucket, then global circuit breaker.
    // Rolling back on any limit prevents a locked account or throttled IP from draining the global bucket.
    const bucketOk = Boolean(take.get(bucket, now + windowMs, maxAttempts));
    const ipOk = bucketOk && (!ipBucket || Boolean(take.get(ipBucket, now + 60_000, 20)));
    const globalOk = ipOk && Boolean(take.get("global", now + 60_000, globalMax));
    if (bucketOk && ipOk && globalOk) {
      db.exec("COMMIT");
      return { allowed: true, retryAfterSeconds: 0 };
    }
    const blockedBucket = !bucketOk ? bucket : !ipOk && ipBucket ? ipBucket : "global";
    const row = db.prepare("SELECT expires_at FROM login_limits WHERE bucket = ?").get(blockedBucket) as { expires_at?: number } | undefined;
    db.exec("ROLLBACK");
    const defaultWait = !bucketOk ? windowMs : 60_000;
    const expiresAt = typeof row?.expires_at === "number" ? row.expires_at : now + defaultWait;
    const retryAfterSeconds = Math.max(1, Math.ceil((expiresAt - now) / 1000));
    return { allowed: false, retryAfterSeconds };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export async function changeCredentials(
  token: string | undefined,
  input: { username: string; currentPassword: string; newPassword?: string; clientIp?: string },
) {
  const username = normalizeUsername(input.username);
  const { currentPassword, newPassword } = input;
  if (!usernamePattern.test(username)) return "username";
  if (!currentPassword.length || currentPassword.length > MAX_PASSWORD_LENGTH || (newPassword !== undefined && !isNewPasswordLengthValid(newPassword))) return "password";
  const session = sessionUser(token);
  if (!session) return "session";
  if (username === session.username && newPassword === undefined) return "unchanged";

  const db = identity();
  const user = db.prepare("SELECT salt, password_hash FROM users WHERE id = ? AND username = ?").get(session.id, session.username);
  if (!user) return "session";
  if (!takeAuthAttempt(db, `user:${session.username}`, { clientIp: input.clientIp }).allowed) return "limited";
  const actual = await passwordDigest(currentPassword, Buffer.from(String(user.salt), "hex"));
  if (!timingSafeEqual(actual, Buffer.from(String(user.password_hash), "hex"))) return "invalid";

  // A fresh hash also invalidates any in-flight sign-in using the previous credentials.
  const salt = randomBytes(16);
  const digest = await passwordDigest(newPassword ?? currentPassword, salt);
  db.exec("BEGIN IMMEDIATE");
  try {
    const active = sessionUser(token);
    const latest = db.prepare("SELECT password_hash FROM users WHERE id = ?").get(session.id);
    if (active?.id !== session.id || active.username !== session.username || latest?.password_hash !== user.password_hash) {
      db.exec("ROLLBACK");
      return "session";
    }
    if (db.prepare("SELECT 1 FROM users WHERE username = ? AND id != ?").get(username, session.id)) {
      db.prepare("DELETE FROM login_limits WHERE bucket = ?").run(`user:${session.username}`);
      db.exec("COMMIT");
      return "duplicate";
    }
    db.prepare("UPDATE users SET username = ?, salt = ?, password_hash = ? WHERE id = ?").run(username, salt.toString("hex"), digest.toString("hex"), session.id);
    db.prepare("DELETE FROM sessions WHERE user_id = ?").run(session.id);
    db.prepare("UPDATE codex_connectors SET token_hash = NULL, expires_at = NULL WHERE user_id = ?").run(session.id);
    db.prepare("UPDATE workbuddy_connectors SET token_hash = NULL, expires_at = NULL WHERE user_id = ?").run(session.id);
    db.prepare("UPDATE dsh_connectors SET token_hash = NULL, expires_at = NULL WHERE user_id = ?").run(session.id);
    db.prepare("UPDATE pi_connectors SET token_hash = NULL, expires_at = NULL WHERE user_id = ?").run(session.id);
    db.prepare("UPDATE shared_quota_members SET token_hash = NULL, token_expires_at = NULL WHERE user_id = ?").run(session.id);
    db.prepare("DELETE FROM login_limits WHERE bucket IN (?, ?)").run(`user:${session.username}`, `user:${username}`);
    db.exec("COMMIT");
    return "ok";
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export async function login(username: string, password: string, options?: { clientIp?: string }) {
  username = normalizeUsername(username);
  if (!usernamePattern.test(username) || !password.length || password.length > MAX_PASSWORD_LENGTH) return { status: "invalid" } as const;
  const db = identity();
  const now = Date.now();
  const user = db.prepare("SELECT id, salt, password_hash, disabled_at FROM users WHERE username = ?").get(username);
  // Always key by normalized username so existing and non-existing accounts share identical limit behavior.
  const bucket = `user:${username}`;
  const limit = takeAuthAttempt(db, bucket, { clientIp: options?.clientIp });
  if (!limit.allowed) {
    return {
      status: "limited",
      retryAfterSeconds: limit.retryAfterSeconds,
      message: `登录尝试次数过多，请等待 ${formatRetryWait(limit.retryAfterSeconds)} 后再试`,
    } as const;
  }

  const salt = user ? Buffer.from(String(user.salt), "hex") : dummySalt;
  const expected = user ? Buffer.from(String(user.password_hash), "hex") : dummyHash;
  const actual = await passwordDigest(password, salt);
  if (!timingSafeEqual(actual, expected) || !user || user.disabled_at != null) return { status: "invalid" } as const;
  const token = randomBytes(32).toString("base64url");
  // Insert only if the password hasn't changed while the hash was checked.
  const created = db.prepare(`INSERT INTO sessions(token_hash, user_id, expires_at)
    SELECT ?, id, ? FROM users WHERE id = ? AND password_hash = ? AND disabled_at IS NULL`).run(hashToken(token), now + sessionSeconds * 1000, user.id, user.password_hash);
  if (!created.changes) return { status: "invalid" } as const;
  db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now);
  db.prepare("DELETE FROM login_limits WHERE bucket = ?").run(bucket);
  return { status: "ok", token, userId: Number(user.id) } as const;
}

export interface AdminUserRecord {
  id: number;
  username: string;
  teamAlias: string;
  disabledAt: string | null;
  createdAt: string | null;
  activeSessions: number;
}

export interface InviteRecord {
  id: number;
  note: string;
  maxUses: number;
  usedCount: number;
  expiresAt: string;
  revokedAt: string | null;
  createdBy: number;
  createdByName: string;
  createdAt: string;
  status: "active" | "expired" | "exhausted" | "revoked";
}

export function generateReadablePassword(length = 12): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  const bytes = randomBytes(length * 2);
  let out = "";
  for (let i = 0; i < bytes.length && out.length < length; i += 1) {
    const value = bytes[i];
    if (value < 220) out += alphabet[value % alphabet.length];
  }
  while (out.length < length) {
    out += alphabet[randomBytes(1)[0] % alphabet.length];
  }
  return out;
}

export function listAdminUsers(nowMs = Date.now()): AdminUserRecord[] {
  const rows = identity().prepare(`
    SELECT u.id, u.username, u.team_alias, u.disabled_at, u.created_at,
           (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?) AS active_sessions
    FROM users u
    ORDER BY u.id ASC
  `).all(nowMs) as Record<string, unknown>[];
  return rows.map((row) => ({
    id: Number(row.id),
    username: String(row.username),
    teamAlias: String(row.team_alias ?? ""),
    disabledAt: row.disabled_at == null ? null : String(row.disabled_at),
    createdAt: row.created_at == null ? null : String(row.created_at),
    activeSessions: Number(row.active_sessions ?? 0),
  }));
}

export async function createUserByAdmin(input: { username: string; password: string; teamAlias?: string }): Promise<{ id: number; username: string }> {
  const username = normalizeUsername(input.username);
  const alias = (input.teamAlias ?? "").trim();
  if (alias) {
    if (alias.length > 32 || /[\p{Cc}\p{Bidi_Control}]/u.test(alias)) {
      throw new Error("团队代号不能超过 32 个字符，也不能包含控制字符");
    }
    if (/^成员\s*\d+$/u.test(alias.normalize("NFKC"))) {
      throw new Error("这个格式保留给匿名成员，请换一个代号");
    }
  }
  const id = await setLogin(username, input.password, false);
  if (alias) {
    try {
      updateTeamAlias(id, alias);
    } catch (error) {
      identity().prepare("DELETE FROM users WHERE id = ?").run(id);
      throw error;
    }
  }
  return { id, username };
}

export function setUserDisabled(userId: number, disabled: boolean): void {
  if (userId === 1 && disabled) throw new Error("不能停用默认站长账号");
  const db = identity();
  db.exec("BEGIN IMMEDIATE");
  try {
    const existing = db.prepare("SELECT id FROM users WHERE id = ?").get(userId);
    if (!existing) throw new Error("找不到该用户");
    if (disabled) {
      const now = new Date().toISOString();
      db.prepare("UPDATE users SET disabled_at = ? WHERE id = ?").run(now, userId);
      db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
      db.prepare("UPDATE codex_connectors SET token_hash = NULL, expires_at = NULL WHERE user_id = ?").run(userId);
      db.prepare("UPDATE workbuddy_connectors SET token_hash = NULL, expires_at = NULL WHERE user_id = ?").run(userId);
      db.prepare("UPDATE dsh_connectors SET token_hash = NULL, expires_at = NULL WHERE user_id = ?").run(userId);
      db.prepare("UPDATE pi_connectors SET token_hash = NULL, expires_at = NULL WHERE user_id = ?").run(userId);
      db.prepare("UPDATE shared_quota_members SET token_hash = NULL, token_expires_at = NULL WHERE user_id = ?").run(userId);
    } else {
      db.prepare("UPDATE users SET disabled_at = NULL WHERE id = ?").run(userId);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function revokeUserSessions(userId: number): number {
  const res = identity().prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
  return Number(res.changes ?? 0);
}

export function deleteUserByAdmin(userId: number, expectedUsername: string): void {
  if (userId === 1) throw new Error("不能删除默认站长账号");
  const normalized = normalizeUsername(expectedUsername);
  const db = identity();
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db.prepare("SELECT id, username FROM users WHERE id = ?").get(userId) as { id: number; username: string } | undefined;
    if (!row) throw new Error("找不到该用户");
    if (row.username !== normalized) throw new Error("确认用户名与目标账号不一致");
    db.prepare("DELETE FROM published_shares WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM site_ai_usage WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM users WHERE id = ?").run(userId);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function mapInviteRow(row: Record<string, unknown>, nowMs: number): InviteRecord {
  const expiresMs = Number(row.expires_at);
  const maxUses = Number(row.max_uses);
  const usedCount = Number(row.used_count);
  const revokedAt = row.revoked_at == null ? null : String(row.revoked_at);
  let status: InviteRecord["status"] = "active";
  if (revokedAt) status = "revoked";
  else if (expiresMs <= nowMs) status = "expired";
  else if (usedCount >= maxUses) status = "exhausted";
  return {
    id: Number(row.id),
    note: String(row.note ?? ""),
    maxUses,
    usedCount,
    expiresAt: new Date(expiresMs).toISOString(),
    revokedAt,
    createdBy: Number(row.created_by),
    createdByName: String(row.created_by_name ?? ""),
    createdAt: String(row.created_at),
    status,
  };
}

export function createInviteToken(
  createdBy: number,
  input: { note?: string; maxUses?: number; ttlHours?: number },
  nowMs = Date.now(),
): { token: string; invite: InviteRecord } {
  const note = (input.note ?? "").trim().slice(0, 80);
  const maxUses = Math.max(1, Math.min(50, Math.round(input.maxUses ?? 1)));
  const ttlHours = Math.max(1, Math.min(24 * 30, Math.round(input.ttlHours ?? 24)));
  const token = randomBytes(24).toString("base64url");
  const expiresAt = nowMs + ttlHours * 3_600_000;
  const createdAt = new Date(nowMs).toISOString();

  const db = identity();
  const info = db.prepare(`
    INSERT INTO user_invites(token_hash, note, max_uses, used_count, expires_at, created_by, created_at)
    VALUES (?, ?, ?, 0, ?, ?, ?)
  `).run(hashToken(token), note, maxUses, expiresAt, createdBy, createdAt);

  const row = db.prepare(`
    SELECT i.*, u.username AS created_by_name
    FROM user_invites i
    JOIN users u ON u.id = i.created_by
    WHERE i.id = ?
  `).get(Number(info.lastInsertRowid)) as Record<string, unknown>;

  return { token, invite: mapInviteRow(row, nowMs) };
}

export function listInviteTokens(nowMs = Date.now()): InviteRecord[] {
  const rows = identity().prepare(`
    SELECT i.*, u.username AS created_by_name
    FROM user_invites i
    JOIN users u ON u.id = i.created_by
    ORDER BY i.id DESC
    LIMIT 40
  `).all() as Record<string, unknown>[];
  return rows.map((row) => mapInviteRow(row, nowMs));
}

export function revokeInviteToken(id: number): boolean {
  const res = identity()
    .prepare("UPDATE user_invites SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?")
    .run(new Date().toISOString(), id);
  return Boolean(res.changes);
}

const validInviteToken = (token: string | undefined): token is string =>
  typeof token === "string" && /^[A-Za-z0-9_-]{20,64}$/.test(token);

export function inspectInviteToken(
  token: string,
  nowMs = Date.now(),
): { valid: boolean; status: InviteRecord["status"] | "not_found"; note?: string; remainingUses?: number; expiresAt?: string } {
  if (!validInviteToken(token)) return { valid: false, status: "not_found" };
  const row = identity().prepare(`
    SELECT i.*, u.username AS created_by_name
    FROM user_invites i
    JOIN users u ON u.id = i.created_by
    WHERE i.token_hash = ?
  `).get(hashToken(token)) as Record<string, unknown> | undefined;
  if (!row) return { valid: false, status: "not_found" };
  const invite = mapInviteRow(row, nowMs);
  return {
    valid: invite.status === "active",
    status: invite.status,
    note: invite.note,
    remainingUses: Math.max(0, invite.maxUses - invite.usedCount),
    expiresAt: invite.expiresAt,
  };
}

export async function redeemInviteToken(
  token: string,
  input: { username: string; password: string; teamAlias?: string; clientIp?: string },
  nowMs = Date.now(),
): Promise<
  | { status: "ok"; userId: number; username: string; sessionToken: string }
  | { status: "limited"; message: string; retryAfterSeconds: number }
  | { status: "invalid_invite" | "username" | "password" | "duplicate" | "alias_error"; message: string }
> {
  // Validate pure input format before consuming any rate-limit quota so typos (e.g. spaces) never lock out users.
  const usernameCheck = validateUsernameInput(input.username);
  if (!usernameCheck.valid) {
    return { status: "username", message: usernameCheck.error };
  }
  const username = usernameCheck.normalized;
  if (!isNewPasswordLengthValid(input.password)) {
    return { status: "password", message: `密码须为 ${MIN_PASSWORD_LENGTH}–${MAX_PASSWORD_LENGTH} 个字符` };
  }
  const alias = (input.teamAlias ?? "").trim();
  if (alias) {
    if (alias.length > 32 || /[\p{Cc}\p{Bidi_Control}]/u.test(alias)) {
      return { status: "alias_error", message: "团队代号不能超过 32 个字符，也不能包含控制字符" };
    }
    if (/^成员\s*\d+$/u.test(alias.normalize("NFKC"))) {
      return { status: "alias_error", message: "这个格式保留给匿名成员，请换一个代号" };
    }
  }

  const db = identity();
  const isValidFormat = validInviteToken(token);
  const tokenHash = isValidFormat ? hashToken(token) : "";
  const inviteBucket = isValidFormat ? `invite:${tokenHash.slice(0, 16)}` : "invite:invalid";
  const limit = takeAuthAttempt(db, inviteBucket, { maxAttempts: 15, windowMs: 5 * 60_000, nowMs, clientIp: input.clientIp });
  if (!limit.allowed) {
    return {
      status: "limited",
      retryAfterSeconds: limit.retryAfterSeconds,
      message: `尝试次数过多，请等待 ${formatRetryWait(limit.retryAfterSeconds)} 后再试`,
    };
  }
  if (!isValidFormat) {
    return { status: "invalid_invite", message: "邀请链接无效或已过期" };
  }

  const salt = randomBytes(16);
  const hash = await passwordDigest(input.password, salt);
  const sessionToken = randomBytes(32).toString("base64url");
  const createdAt = new Date(nowMs).toISOString();

  db.exec("BEGIN IMMEDIATE");
  try {
    const invite = db.prepare(`
      SELECT id, max_uses, used_count, expires_at, revoked_at
      FROM user_invites
      WHERE token_hash = ?
    `).get(tokenHash) as { id: number; max_uses: number; used_count: number; expires_at: number; revoked_at: string | null } | undefined;

    if (!invite || invite.revoked_at || invite.expires_at <= nowMs || invite.used_count >= invite.max_uses) {
      db.exec("ROLLBACK");
      return { status: "invalid_invite", message: "邀请链接无效、已过期或名额已用完" };
    }
    if (db.prepare("SELECT 1 FROM users WHERE username = ?").get(username)) {
      db.exec("ROLLBACK");
      return { status: "duplicate", message: "这个登录名已被使用，请换一个" };
    }
    if (alias && db.prepare("SELECT 1 FROM users WHERE team_alias = ?").get(alias)) {
      db.exec("ROLLBACK");
      return { status: "alias_error", message: "这个团队代号已被使用，请换一个" };
    }

    const updatedInvite = db.prepare(`
      UPDATE user_invites
      SET used_count = used_count + 1
      WHERE id = ? AND revoked_at IS NULL AND expires_at > ? AND used_count < max_uses
    `).run(invite.id, nowMs);
    if (!updatedInvite.changes) {
      db.exec("ROLLBACK");
      return { status: "invalid_invite", message: "邀请名额已用完" };
    }

    const userRes = db.prepare(`
      INSERT INTO users(username, salt, password_hash, team_alias, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(username, salt.toString("hex"), hash.toString("hex"), alias, createdAt);
    const userId = Number(userRes.lastInsertRowid);

    db.prepare("INSERT INTO sessions(token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(
      hashToken(sessionToken),
      userId,
      nowMs + sessionSeconds * 1000,
    );
    db.prepare("DELETE FROM login_limits WHERE bucket = ?").run(inviteBucket);
    db.exec("COMMIT");
    return { status: "ok", userId, username, sessionToken };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export interface UserProfile {
  avatarData?: string;
  currentQuote?: string;
}

export interface DailyChampion {
  date: string;
  userId: number;
  userName: string;
  quote: string | null;
  createdAt: string;
}

export function getUserProfile(userId: number): UserProfile {
  const row = identity().prepare("SELECT avatar_data, current_quote FROM users WHERE id = ?").get(userId) as
    { avatar_data: string | null; current_quote: string | null } | undefined;
  if (!row) return {};
  return {
    avatarData: row.avatar_data ?? undefined,
    currentQuote: row.current_quote ?? undefined,
  };
}

export function boardAvatarUrl(userId: number, avatarData: string) {
  const version = createHash("sha256").update(avatarData).digest("hex").slice(0, 24);
  return `/api/users/${userId}/avatar?v=${version}`;
}

type BoardProfile = { avatarUrl?: string; currentQuote?: string };
const cachedProfiles = createUsageCache<Map<number, BoardProfile>>(300_000);

export function getBoardProfiles(asOf?: string) {
  const db = identity();
  const profiles = cachedProfiles(db, "profiles", () => {
    const result = new Map<number, BoardProfile>();
    for (const row of db.prepare("SELECT id, avatar_data, current_quote FROM users WHERE disabled_at IS NULL").iterate()) {
      const id = Number(row.id);
      result.set(id, {
        avatarUrl: row.avatar_data ? boardAvatarUrl(id, String(row.avatar_data)) : undefined,
        currentQuote: row.current_quote == null ? undefined : String(row.current_quote),
      });
    }
    return result;
  });
  if (!asOf) return profiles;
  return cachedProfiles(db, asOf, () => new Map(Array.from(profiles, ([id, profile]) =>
    [id, { avatarUrl: profile.avatarUrl, currentQuote: getChampionQuoteThrough(id, asOf) ?? undefined }])));
}

export function setUserAvatar(userId: number, avatarData: string | null): void {
  const result = identity().prepare("UPDATE users SET avatar_data = ? WHERE id = ?").run(avatarData, userId);
  if (!result.changes) throw new Error("找不到用户");
}

export function getTodayChampion(date: string): DailyChampion | null {
  const row = identity().prepare(`
    SELECT dc.date, dc.user_id, dc.quote, dc.created_at, u.team_alias, u.username
    FROM daily_champions dc
    JOIN users u ON u.id = dc.user_id
    WHERE dc.date = ?
  `).get(date) as {
    date: string;
    user_id: number;
    quote: string | null;
    created_at: string;
    team_alias: string | null;
    username: string;
  } | undefined;
  
  if (!row) return null;
  
  return {
    date: row.date,
    userId: Number(row.user_id),
    userName: row.team_alias || `成员 ${String(row.user_id).padStart(2, "0")}`,
    quote: row.quote,
    createdAt: row.created_at,
  };
}

export function setTodayChampion(date: string, userId: number, quote?: string): void {
  const db = identity();
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO daily_champions (date, user_id, quote, created_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(date) DO UPDATE SET
      user_id = excluded.user_id,
      quote = CASE
        WHEN daily_champions.user_id = excluded.user_id AND excluded.quote IS NULL THEN daily_champions.quote
        ELSE excluded.quote
      END,
      created_at = excluded.created_at
  `).run(date, userId, quote ?? null, now);
}

export type ChampionNotificationClaim =
  | { status: "claimed"; userId: number; claimToken: string }
  | { status: "already_notified"; userId: number }
  | { status: "in_flight"; userId: number }
  | { status: "uncertain"; userId: number };

export function claimDailyChampionNotification(
  date: string,
  candidateUserId: number,
  nowMs = Date.now(),
  leaseMs = 120_000,
  allowExpiredLeaseRetry = false,
): ChampionNotificationClaim {
  const db = identity();
  const nowIso = new Date(nowMs).toISOString();
  const leaseUntil = nowMs + leaseMs;
  const claimToken = randomBytes(16).toString("hex");

  db.exec("BEGIN IMMEDIATE");
  try {
    const existing = db.prepare(`
      SELECT user_id, created_at, notified_at, notify_lease_until, notify_state
      FROM daily_champions
      WHERE date = ?
    `).get(date) as {
      user_id: number;
      created_at: string;
      notified_at: string | null;
      notify_lease_until: number | null;
      notify_state: string | null;
    } | undefined;

    if (!existing) {
      db.prepare(`
        INSERT INTO daily_champions (date, user_id, quote, created_at, notified_at, notify_lease_until, notify_claim_token, notify_state)
        VALUES (?, ?, NULL, ?, NULL, ?, ?, 'pending')
      `).run(date, candidateUserId, nowIso, leaseUntil, claimToken);
      db.exec("COMMIT");
      return { status: "claimed", userId: candidateUserId, claimToken };
    }

    // 当日冠军落库后锁定人选，避免并发或迟到用量覆盖已评选冠军与名言
    const championUserId = Number(existing.user_id);

    if (existing.notified_at || existing.notify_state === "sent") {
      db.exec("COMMIT");
      return { status: "already_notified", userId: championUserId };
    }

    if (existing.notify_state === "uncertain") {
      db.exec("COMMIT");
      return { status: "uncertain", userId: championUserId };
    }

    if (existing.notify_lease_until !== null && Number(existing.notify_lease_until) > nowMs) {
      db.exec("COMMIT");
      return { status: "in_flight", userId: championUserId };
    }

    const createdAtMs = Date.parse(existing.created_at);
    const withinIdempotencyWindow =
      allowExpiredLeaseRetry && Number.isFinite(createdAtMs) && nowMs - createdAtMs < 23 * 60 * 60_000;
    if (existing.notify_lease_until !== null && !withinIdempotencyWindow) {
      // 上次发信租约过期且无有效服务商幂等窗口（SMTP 或超过 24h 幂等期），保留原 claim_token 以便迟到确认仍可落库
      db.prepare(`
        UPDATE daily_champions
        SET notify_state = 'uncertain', notify_lease_until = NULL
        WHERE date = ? AND user_id = ? AND notified_at IS NULL
      `).run(date, championUserId);
      db.exec("COMMIT");
      return { status: "uncertain", userId: championUserId };
    }

    db.prepare(`
      UPDATE daily_champions
      SET notify_lease_until = ?, notify_claim_token = ?, notify_state = 'pending'
      WHERE date = ? AND user_id = ? AND notified_at IS NULL
    `).run(leaseUntil, claimToken, date, championUserId);
    db.exec("COMMIT");
    return { status: "claimed", userId: championUserId, claimToken };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function markDailyChampionNotified(
  date: string,
  userId: number,
  claimToken: string,
  notifiedAt = new Date().toISOString(),
): boolean {
  const result = identity().prepare(`
    UPDATE daily_champions
    SET notified_at = ?, notify_state = 'sent', notify_lease_until = NULL, notify_claim_token = NULL
    WHERE date = ? AND user_id = ? AND notify_claim_token = ?
  `).run(notifiedAt, date, userId, claimToken);
  return Boolean(result.changes);
}

export function releaseDailyChampionClaim(date: string, userId: number, claimToken: string): boolean {
  const result = identity().prepare(`
    UPDATE daily_champions
    SET notify_lease_until = NULL, notify_claim_token = NULL
    WHERE date = ? AND user_id = ? AND notify_claim_token = ? AND notified_at IS NULL
  `).run(date, userId, claimToken);
  return Boolean(result.changes);
}

export function markDailyChampionUncertain(date: string, userId: number, claimToken: string): boolean {
  const result = identity().prepare(`
    UPDATE daily_champions
    SET notify_state = 'uncertain', notify_lease_until = NULL, notify_claim_token = NULL
    WHERE date = ? AND user_id = ? AND notify_claim_token = ? AND notified_at IS NULL
  `).run(date, userId, claimToken);
  return Boolean(result.changes);
}

export function findPendingChampionNotificationDate(minDate: string, excludeDates: readonly string[] = []): string | null {
  const rows = identity().prepare(`
    SELECT date
    FROM daily_champions
    WHERE notified_at IS NULL AND COALESCE(notify_state, 'pending') = 'pending' AND date >= ?
    ORDER BY date ASC
  `).all(minDate) as Array<{ date: string }>;
  const excluded = new Set(excludeDates);
  return rows.find((row) => !excluded.has(row.date))?.date ?? null;
}

export function latestChampionDate(userId: number, today: string): string | null {
  const row = identity().prepare(`
    SELECT date FROM daily_champions WHERE user_id = ? AND date <= ? ORDER BY date DESC LIMIT 1
  `).get(userId, today);
  return row ? String(row.date) : null;
}

export function listChampionQuotes(userId: number, today: string): ChampionQuote[] {
  const rows = identity().prepare(`
    SELECT date, quote FROM daily_champions WHERE user_id = ? AND date <= ? ORDER BY date
  `).all(userId, today) as { date: string; quote: string | null }[];
  // Only fall back to the legacy profile when no dated quote exists.
  let previous = rows.length && !rows.some(row => row.quote?.trim())
    ? getPreviousChampionQuote(userId, rows[0].date) : null;
  return rows.map(row => {
    const quote = row.quote?.trim() || null;
    const inheritedQuote = quote ? null : previous;
    if (quote) previous = quote;
    return { date: row.date, quote, inheritedQuote };
  }).reverse();
}

export function updateChampionQuote(userId: number, date: string, quote: string, mode: "edit" | "first" = "edit"): boolean {
  const db = identity();
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = db.prepare(`
      UPDATE daily_champions SET quote = ? WHERE user_id = ? AND date = ?
        AND (? = 'edit' OR quote IS NULL)
    `).run(quote, userId, date, mode);
    if (result.changes) {
      // The podium uses the most recent award with a quote, not the last edit.
      db.prepare(`
        UPDATE users SET current_quote = (
          SELECT quote FROM daily_champions
          WHERE user_id = ? AND quote IS NOT NULL AND trim(quote) != ''
          ORDER BY date DESC LIMIT 1
        ) WHERE id = ?
      `).run(userId, userId);
    }
    db.exec("COMMIT");
    return Boolean(result.changes);
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function getChampionQuoteThrough(userId: number, date: string): string | null {
  const db = identity();
  const earlier = db.prepare(`
    SELECT quote
    FROM daily_champions
    WHERE user_id = ? AND date <= ? AND quote IS NOT NULL AND trim(quote) != ''
    ORDER BY date DESC
    LIMIT 1
  `).get(userId, date) as { quote: string } | undefined;
  if (earlier?.quote) return earlier.quote.trim();

  const legacy = db.prepare(`
    SELECT current_quote FROM users WHERE id = ? AND NOT EXISTS (
      SELECT 1 FROM daily_champions WHERE user_id = ? AND date > ? AND quote IS NOT NULL AND trim(quote) != ''
    )
  `).get(userId, userId, date) as { current_quote: string | null } | undefined;
  return legacy?.current_quote?.trim() || null;
}

export function getPreviousChampionQuote(userId: number, beforeDate: string): string | null {
  return getChampionQuoteThrough(userId, shiftUsageDate(beforeDate, -1));
}

export function getNotificationEmail(userId: number): string | null {
  const row = identity().prepare("SELECT notification_email FROM users WHERE id = ?").get(userId) as
    { notification_email: string | null } | undefined;
  return row?.notification_email ?? null;
}

export interface LoginAccountSummary {
  userId: number;
  username: string;
  teamAlias: string;
  avatarData: string | null;
  notificationEmail: string;
  emailVerifiedAt: string | null;
  hideTeamSpend: boolean;
}

export function getLoginAccountSummary(userId: number): LoginAccountSummary | null {
  const row = identity().prepare(
    "SELECT id, username, team_alias, avatar_data, notification_email, email_verified_at, hide_team_spend FROM users WHERE id = ?",
  ).get(userId) as {
    id: number;
    username: string;
    team_alias: string | null;
    avatar_data: string | null;
    notification_email: string | null;
    email_verified_at: string | null;
    hide_team_spend: number | null;
  } | undefined;
  if (!row) return null;
  return {
    userId: Number(row.id),
    username: String(row.username),
    teamAlias: String(row.team_alias ?? ""),
    avatarData: row.avatar_data ?? null,
    notificationEmail: row.notification_email ?? "",
    emailVerifiedAt: row.email_verified_at ?? null,
    hideTeamSpend: Boolean(row.hide_team_spend),
  };
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export const EMAIL_CODE_TTL_MS = 10 * 60_000;
export const EMAIL_CODE_COOLDOWN_MS = 60_000;

function hashEmailCode(purpose: "login" | "verify", email: string, code: string): string {
  return hashToken(`email-code:${purpose}:${email}:${code}`);
}

export function issueEmailVerificationCode(input: {
  email: string;
  purpose: "login" | "verify";
  userId?: number;
  nowMs?: number;
  clientIp?: string;
}):
  | { status: "ok"; code: string; expiresMinutes: number; cooldownSeconds: number; shouldDeliver: boolean }
  | { status: "limited"; retryAfterSeconds: number; message: string }
  | { status: "conflict"; message: string } {
  const email = normalizeEmail(input.email);
  const now = input.nowMs ?? Date.now();
  const db = identity();

  // 1. 检查 60 秒冷却期（按 purpose + email）
  const latest = db.prepare(
    "SELECT created_at FROM email_verification_codes WHERE email = ? AND purpose = ? ORDER BY created_at DESC LIMIT 1",
  ).get(email, input.purpose) as { created_at?: number } | undefined;
  if (latest?.created_at && now - latest.created_at < EMAIL_CODE_COOLDOWN_MS) {
    const retryAfterSeconds = Math.max(1, Math.ceil((EMAIL_CODE_COOLDOWN_MS - (now - latest.created_at)) / 1000));
    return {
      status: "limited",
      retryAfterSeconds,
      message: `验证码发送过于频繁，请等待 ${retryAfterSeconds} 秒后再试`,
    };
  }

  // 2. 15 分钟窗口限流
  const limit = takeAuthAttempt(db, `email-send:${input.purpose}:${email}`, {
    maxAttempts: 6,
    windowMs: 15 * 60_000,
    nowMs: now,
    clientIp: input.clientIp,
  });
  if (!limit.allowed) {
    return {
      status: "limited",
      retryAfterSeconds: limit.retryAfterSeconds,
      message: `发送次数过多，请等待 ${formatRetryWait(limit.retryAfterSeconds)} 后再试`,
    };
  }

  let targetUserId: number | null = input.userId ?? null;
  let shouldDeliver = true;

  if (input.purpose === "verify") {
    if (!targetUserId) throw new Error("缺少用户身份");
    const otherOwner = db.prepare(
      "SELECT id FROM users WHERE lower(trim(notification_email)) = ? AND email_verified_at IS NOT NULL AND disabled_at IS NULL AND id != ?",
    ).get(email, targetUserId);
    if (otherOwner) {
      return { status: "conflict", message: "该邮箱已被其他成员验证绑定，请换用其他邮箱" };
    }
  } else {
    const matched = db.prepare(
      "SELECT id FROM users WHERE lower(trim(notification_email)) = ? AND email_verified_at IS NOT NULL AND disabled_at IS NULL",
    ).all(email) as Array<{ id: number }>;
    if (matched.length === 1) {
      targetUserId = Number(matched[0].id);
      shouldDeliver = true;
    } else {
      // 未绑定、未验证或存在异常碰撞时不真实发信，对外返回一致提示以防邮箱枚举与未验证邮箱接管
      targetUserId = null;
      shouldDeliver = false;
    }
  }

  const code = randomInt(0, 1_000_000).toString().padStart(6, "0");
  const codeHash = hashEmailCode(input.purpose, email, code);

  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("DELETE FROM email_verification_codes WHERE expires_at <= ?").run(now);
    db.prepare(
      "UPDATE email_verification_codes SET consumed_at = ? WHERE email = ? AND purpose = ? AND consumed_at IS NULL",
    ).run(now, email, input.purpose);
    db.prepare(
      `INSERT INTO email_verification_codes(purpose, email, user_id, code_hash, attempts, max_attempts, expires_at, created_at)
       VALUES (?, ?, ?, ?, 0, 5, ?, ?)`,
    ).run(input.purpose, email, targetUserId, codeHash, now + EMAIL_CODE_TTL_MS, now);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  return {
    status: "ok",
    code,
    expiresMinutes: Math.round(EMAIL_CODE_TTL_MS / 60_000),
    cooldownSeconds: Math.round(EMAIL_CODE_COOLDOWN_MS / 1000),
    shouldDeliver,
  };
}

function checkStoredEmailCode(
  db: DatabaseSync,
  purpose: "login" | "verify",
  email: string,
  code: string,
  now: number,
  expectedUserId?: number,
): { ok: true; recordId: number; userId: number | null } | { ok: false } {
  const cleanCode = code.trim();
  if (!/^\d{6}$/.test(cleanCode)) return { ok: false };
  const row = db.prepare(
    `SELECT id, user_id, code_hash, attempts, max_attempts, expires_at
     FROM email_verification_codes
     WHERE email = ? AND purpose = ? AND consumed_at IS NULL
     ORDER BY created_at DESC LIMIT 1`,
  ).get(email, purpose) as {
    id: number;
    user_id: number | null;
    code_hash: string;
    attempts: number;
    max_attempts: number;
    expires_at: number;
  } | undefined;
  if (!row || row.expires_at <= now || row.attempts >= row.max_attempts) return { ok: false };
  if (expectedUserId !== undefined && row.user_id !== expectedUserId) return { ok: false };

  const expected = Buffer.from(row.code_hash, "hex");
  const actual = Buffer.from(hashEmailCode(purpose, email, cleanCode), "hex");
  if (expected.length !== actual.length || !timingSafeEqual(actual, expected)) {
    const nextAttempts = row.attempts + 1;
    db.prepare(
      "UPDATE email_verification_codes SET attempts = ?, consumed_at = CASE WHEN ? >= max_attempts THEN ? ELSE consumed_at END WHERE id = ?",
    ).run(nextAttempts, nextAttempts, now, row.id);
    return { ok: false };
  }

  return { ok: true, recordId: Number(row.id), userId: row.user_id == null ? null : Number(row.user_id) };
}

export function verifyEmailLoginCode(
  rawEmail: string,
  code: string,
  nowMs?: number,
  clientIp?: string,
):
  | { status: "ok"; token: string; userId: number }
  | { status: "limited"; retryAfterSeconds: number; message: string }
  | { status: "invalid" } {
  const email = normalizeEmail(rawEmail);
  const now = nowMs ?? Date.now();
  const db = identity();
  const bucket = `email-login:${email}`;
  const limit = takeAuthAttempt(db, bucket, { maxAttempts: 8, windowMs: 15 * 60_000, nowMs: now, clientIp });
  if (!limit.allowed) {
    return {
      status: "limited",
      retryAfterSeconds: limit.retryAfterSeconds,
      message: `验证尝试次数过多，请等待 ${formatRetryWait(limit.retryAfterSeconds)} 后再试`,
    };
  }

  const matched = checkStoredEmailCode(db, "login", email, code, now);
  if (!matched.ok || matched.userId === null) {
    return { status: "invalid" };
  }

  const user = db.prepare(
    "SELECT id FROM users WHERE id = ? AND lower(trim(notification_email)) = ? AND email_verified_at IS NOT NULL AND disabled_at IS NULL",
  ).get(matched.userId, email) as { id?: number } | undefined;
  if (!user?.id) {
    return { status: "invalid" };
  }

  const token = randomBytes(32).toString("base64url");
  const verifiedIso = new Date(now).toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    const consumed = db.prepare(
      "UPDATE email_verification_codes SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL",
    ).run(now, matched.recordId);
    if (!consumed.changes) {
      db.exec("ROLLBACK");
      return { status: "invalid" };
    }
    db.prepare("INSERT INTO sessions(token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(
      hashToken(token),
      matched.userId,
      now + sessionSeconds * 1000,
    );
    db.prepare(
      "UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?",
    ).run(verifiedIso, matched.userId);
    db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now);
    db.prepare("DELETE FROM login_limits WHERE bucket = ?").run(bucket);
    db.exec("COMMIT");
    return { status: "ok", token, userId: matched.userId };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function verifyUserEmailCode(
  userId: number,
  rawEmail: string,
  code: string,
  nowMs?: number,
):
  | { status: "ok"; email: string; verifiedAt: string }
  | { status: "limited"; retryAfterSeconds: number; message: string }
  | { status: "conflict"; message: string }
  | { status: "invalid" } {
  const email = normalizeEmail(rawEmail);
  const now = nowMs ?? Date.now();
  const db = identity();
  const bucket = `email-verify:${userId}:${email}`;
  const limit = takeAuthAttempt(db, bucket, { maxAttempts: 8, windowMs: 15 * 60_000, nowMs: now });
  if (!limit.allowed) {
    return {
      status: "limited",
      retryAfterSeconds: limit.retryAfterSeconds,
      message: `验证尝试次数过多，请等待 ${formatRetryWait(limit.retryAfterSeconds)} 后再试`,
    };
  }

  const matched = checkStoredEmailCode(db, "verify", email, code, now, userId);
  if (!matched.ok) return { status: "invalid" };

  const otherOwner = db.prepare(
    "SELECT id FROM users WHERE lower(trim(notification_email)) = ? AND email_verified_at IS NOT NULL AND disabled_at IS NULL AND id != ?",
  ).get(email, userId);
  if (otherOwner) {
    return { status: "conflict", message: "该邮箱已被其他成员验证绑定，请换用其他邮箱" };
  }

  const verifiedAt = new Date(now).toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    const consumed = db.prepare(
      "UPDATE email_verification_codes SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL",
    ).run(now, matched.recordId);
    if (!consumed.changes) {
      db.exec("ROLLBACK");
      return { status: "invalid" };
    }
    db.prepare("UPDATE users SET notification_email = ?, email_verified_at = ? WHERE id = ?").run(
      email,
      verifiedAt,
      userId,
    );
    db.prepare("DELETE FROM login_limits WHERE bucket = ?").run(bucket);
    db.exec("COMMIT");
    return { status: "ok", email, verifiedAt };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

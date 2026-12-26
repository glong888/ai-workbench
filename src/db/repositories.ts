import type { DatabaseSync } from "node:sqlite";
import type { SubscriptionCatalog } from "@/lib/finance";
import { getDb } from "@/db/client";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { shiftUsageDate } from "@/lib/usage-analytics";
import { localDayStartUnix, nowIso, todayInTimezone } from "@/lib/time";
import type { Account, CodexSnapshot, CodexUsage, DailyUsage, GlmCodingSnapshot, GlmCodingUsage, Sub2ApiSnapshot, Sub2ApiUsage, Subscription, SyncRun } from "@/lib/types";

type SqlValue = string | number | bigint | Uint8Array | null;
type Row = Record<string, SqlValue>;

function db(): DatabaseSync {
  return getDb();
}

function jsonObject(value: unknown): Record<string, boolean> {
  if (!value || typeof value !== "string") return {};
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(parsed).map(([key, item]) => [key, Boolean(item)]));
  } catch {
    return {};
  }
}

function mapUsage(row: Row | undefined): DailyUsage | null {
  if (!row) return null;
  return {
    accountId: Number(row.usage_account_id ?? row.account_id),
    usageDate: String(row.usage_date),
    consumedQuota: row.consumed_quota == null ? null : Number(row.consumed_quota),
    balanceQuota: row.balance_quota == null ? null : Number(row.balance_quota),
    planRemainingQuota: row.plan_remaining_quota == null ? null : Number(row.plan_remaining_quota),
    planResetAt: row.plan_reset_at == null ? null : String(row.plan_reset_at),
    rollingPercent: row.rolling_percent == null ? null : Number(row.rolling_percent),
    rollingResetAt: row.rolling_reset_at == null ? null : String(row.rolling_reset_at),
    weeklyPercent: row.weekly_percent == null ? null : Number(row.weekly_percent),
    weeklyResetAt: row.weekly_reset_at == null ? null : String(row.weekly_reset_at),
    planTier: row.plan_tier == null ? null : String(row.plan_tier),
    source: String(row.source),
    status: String(row.status),
    updatedAt: String(row.updated_at),
  };
}

function mapAccount(row: Row): Account {
  return {
    id: Number(row.id),
    name: String(row.name),
    kind: row.kind as Account["kind"],
    adapter: row.adapter as Account["adapter"],
    baseUrl: row.base_url == null ? null : String(row.base_url),
    currency: String(row.currency),
    quotaPerUnit: row.quota_per_unit == null ? null : Number(row.quota_per_unit),
    siteTimezone: String(row.site_timezone),
    archivedAt: row.archived_at == null ? null : String(row.archived_at),
    createdAt: String(row.created_at),
    credentialKind: row.credential_kind == null ? null : row.credential_kind as Account["credentialKind"],
    credentialHint: row.credential_hint == null ? null : String(row.credential_hint),
    capabilities: jsonObject(row.capabilities_json),
    lastOkAt: row.last_ok_at == null ? null : String(row.last_ok_at),
    usage: mapUsage(row.usage_account_id == null ? undefined : row),
    sub2apiUsage: row.sub2api_status == null ? null : {
      snapshot: typeof row.sub2api_snapshot === "string" ? JSON.parse(row.sub2api_snapshot) as Sub2ApiSnapshot : null,
      status: row.sub2api_status as Sub2ApiUsage["status"],
      sampledAt: row.sub2api_sampled_at == null ? null : String(row.sub2api_sampled_at),
    },
    glmCodingUsage: row.glm_status == null ? null : {
      snapshot: typeof row.glm_snapshot === "string" ? JSON.parse(row.glm_snapshot) as GlmCodingSnapshot : null,
      status: row.glm_status as GlmCodingUsage["status"],
      sampledAt: row.glm_sampled_at == null ? null : String(row.glm_sampled_at),
    },
    codexUsage: row.codex_status == null ? null : {
      snapshot: typeof row.codex_snapshot === "string" ? JSON.parse(row.codex_snapshot) as CodexSnapshot : null,
      status: row.codex_status as CodexUsage["status"],
      sampledAt: row.codex_sampled_at == null ? null : String(row.codex_sampled_at),
    },
  };
}

function readAccounts(id?: number): Account[] {
  const today = todayInTimezone();
  const rows = db().prepare(`
    SELECT a.*, c.kind AS credential_kind, c.hint AS credential_hint,
           c.capabilities_json, c.last_ok_at,
           u.account_id AS usage_account_id, u.usage_date, u.consumed_quota,
           u.balance_quota, u.plan_remaining_quota, u.plan_reset_at,
           u.rolling_percent, u.rolling_reset_at, u.weekly_percent, u.weekly_reset_at, u.plan_tier,
           u.source, u.status, u.updated_at,
           s.status AS sub2api_status, s.snapshot_json AS sub2api_snapshot, s.sampled_at AS sub2api_sampled_at,
           g.status AS glm_status, g.snapshot_json AS glm_snapshot, g.sampled_at AS glm_sampled_at,
           x.status AS codex_status, x.snapshot_json AS codex_snapshot, x.sampled_at AS codex_sampled_at
    FROM accounts a
    LEFT JOIN credentials c ON c.id = (SELECT id FROM credentials WHERE account_id = a.id ORDER BY id DESC LIMIT 1)
    LEFT JOIN usage_daily u ON u.account_id = a.id AND u.usage_date = CASE WHEN a.adapter = 'manual'
      THEN (SELECT MAX(usage_date) FROM usage_daily WHERE account_id = a.id AND source = 'manual' AND usage_date <= ?)
      ELSE ? END AND a.adapter NOT IN ('sub2api', 'glmcoding', 'codex')
    LEFT JOIN sub2api_usage s ON s.account_id = a.id AND a.adapter = 'sub2api'
    LEFT JOIN glm_coding_usage g ON g.account_id = a.id AND a.adapter = 'glmcoding'
    LEFT JOIN codex_usage x ON x.account_id = a.id AND a.adapter = 'codex'
    WHERE a.archived_at IS NULL ${id === undefined ? "" : "AND a.id = ?"}
    ORDER BY a.kind, a.id
  `).all(today, today, ...(id === undefined ? [] : [id])) as Row[];
  return rows.map((row) => {
    const account = mapAccount(row);
    if (account.adapter === "manual" && account.usage && account.usage.usageDate !== today) {
      account.usage.consumedQuota = null;
      account.usage.status = "stale";
    }
    return account;
  });
}

export function listAccounts(): Account[] {
  return readAccounts();
}

export function getAccount(id: number): Account | null {
  return Number.isSafeInteger(id) && id > 0 ? readAccounts(id)[0] ?? null : null;
}

export function accountChangeImpact(id: number) {
  return db().prepare(`
    SELECT COUNT(*) AS days, MIN(usage_date) AS firstDate, MAX(usage_date) AS lastDate,
      (SELECT COUNT(*) FROM subscriptions WHERE archived_at IS NULL AND (account_id = ? OR included_account_id = ?)) AS subscriptions
    FROM (
      SELECT usage_date FROM usage_daily WHERE account_id = ?
      UNION SELECT usage_date FROM usage_daily_sub2api WHERE account_id = ?
      UNION SELECT usage_date FROM usage_daily_glm WHERE account_id = ?
    )
  `).get(id, id, id, id, id);
}

export interface AccountInput {
  name: string;
  kind: Account["kind"];
  adapter: Account["adapter"];
  baseUrl?: string | null;
  currency?: string;
  siteTimezone?: string;
  credential?: string;
  credentialKind?: "account_token" | "model_key";
}

export function createAccount(input: AccountInput, options: {
  subscription?: SubscriptionInput;
  sync?: boolean;
  requestId?: string;
  replaceId?: number;
} = {}): Account {
  const createdAt = nowIso();
  const encrypted = input.credential ? encryptSecret(input.credential) : null;
  const connection = db();
  connection.exec("BEGIN IMMEDIATE");
  let id: number;
  try {
    const previous = options.requestId && connection.prepare("SELECT id FROM accounts WHERE creation_request = ?").get(options.requestId);
    if (previous) {
      const existing = getAccount(Number(previous.id));
      if (!existing) throw new Error("本次登记的账户已归档");
      connection.exec("COMMIT");
      return existing;
    }
    if (options.replaceId !== undefined) {
      const oldId = options.replaceId;
      const archived = connection.prepare("UPDATE accounts SET archived_at = ? WHERE id = ? AND archived_at IS NULL").run(createdAt, oldId);
      if (!archived.changes) throw new Error("原账户已变更，请重新读取账户列表");
      connection.prepare("DELETE FROM credentials WHERE account_id = ?").run(oldId);
      connection.prepare("UPDATE sync_requests SET status = 'done', finished_at = ?, result_message = '原账户已归档' WHERE account_id = ? AND status = 'queued'").run(createdAt, oldId);
    }
    const result = connection.prepare(`
      INSERT INTO accounts(name, kind, adapter, base_url, currency, site_timezone, created_at, creation_request)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(input.name.trim(), input.kind, input.adapter, input.baseUrl || null, input.currency || "USD", input.siteTimezone || "Asia/Shanghai", createdAt, options.requestId ?? null);
    id = Number(result.lastInsertRowid);
    if (encrypted && input.credential) insertCredential(connection, id, input.credential, encrypted, input.credentialKind || "account_token");
    if (options.subscription) {
      const sub = options.subscription;
      createSubscription({ ...sub, accountId: id, renewDate: sub.renewDate ?? null });
    }
    if (options.sync) {
      connection.prepare("INSERT INTO sync_requests(account_id, requested_at) VALUES (?, ?)").run(id, createdAt);
    }
    connection.exec("COMMIT");
  } catch (error) {
    connection.exec("ROLLBACK");
    throw error;
  }
  return getAccount(id)!;
}

export function updateAccount(
  id: number,
  input: Partial<AccountInput>,
  options: { clearCredentials?: boolean } = {},
): Account | null {
  const current = getAccount(id);
  if (!current) return null;
  const nextAdapter = input.adapter || current.adapter;
  const nextBaseUrl = input.baseUrl === undefined ? current.baseUrl : input.baseUrl;
  const targetChanged = nextAdapter !== current.adapter || nextBaseUrl !== current.baseUrl;
  const clearCredentials = Boolean(options.clearCredentials || nextAdapter === "manual");
  const encrypted = !clearCredentials && input.credential ? encryptSecret(input.credential) : null;
  const credentialChanged = Boolean(encrypted && input.credential);
  const connection = db();
  connection.exec("BEGIN IMMEDIATE");
  try {
    connection.prepare(`
      UPDATE accounts SET name = ?, kind = ?, adapter = ?, base_url = ?, currency = ?, site_timezone = ? WHERE id = ?
    `).run(input.name?.trim() || current.name, input.kind || current.kind, nextAdapter, nextBaseUrl, input.currency || current.currency, input.siteTimezone || current.siteTimezone, id);
    if (clearCredentials) {
      connection.prepare("DELETE FROM credentials WHERE account_id = ?").run(id);
      connection.prepare("UPDATE accounts SET quota_per_unit = NULL WHERE id = ?").run(id);
      connection.prepare("UPDATE sync_requests SET status = 'done', finished_at = ?, result_message = '账户已切换为手动模式' WHERE account_id = ? AND status = 'queued'").run(nowIso(), id);
    } else if (encrypted && input.credential) {
      connection.prepare("DELETE FROM credentials WHERE account_id = ?").run(id);
      insertCredential(connection, id, input.credential, encrypted, input.credentialKind || current.credentialKind || "account_token");
    } else if (input.credentialKind && input.credentialKind !== current.credentialKind) {
      connection.prepare("UPDATE credentials SET kind = ? WHERE account_id = ?").run(input.credentialKind, id);
    }
    if (targetChanged || credentialChanged || clearCredentials) {
      if (current.adapter === "sub2api" || nextAdapter === "sub2api") {
        connection.prepare("DELETE FROM sub2api_usage WHERE account_id = ?").run(id);
        connection.prepare("DELETE FROM usage_analytics_sync WHERE account_id = ?").run(id);
      }
      if (current.adapter === "glmcoding" || nextAdapter === "glmcoding") {
        connection.prepare("DELETE FROM glm_coding_usage WHERE account_id = ?").run(id);
      }
      if (["newapi", "oneapi", "opencodego", "deepseek"].includes(current.adapter) || ["newapi", "oneapi", "opencodego", "deepseek"].includes(nextAdapter)) {
        connection.prepare("DELETE FROM usage_samples WHERE account_id = ?").run(id);
        // Credential rotation invalidates the estimation baseline, not recorded daily history.
        if (targetChanged) connection.prepare("UPDATE accounts SET quota_per_unit = NULL WHERE id = ?").run(id);
      }
    }
    connection.exec("COMMIT");
  } catch (error) {
    connection.exec("ROLLBACK");
    throw error;
  }
  return getAccount(id);
}

export function archiveAccount(id: number): void {
  db().prepare("UPDATE accounts SET archived_at = ? WHERE id = ? AND archived_at IS NULL").run(nowIso(), id);
}

export function setCredential(accountId: number, secret: string, kind: "account_token" | "model_key"): void {
  const encrypted = encryptSecret(secret);
  const connection = db();
  connection.exec("BEGIN IMMEDIATE");
  try {
    connection.prepare("DELETE FROM credentials WHERE account_id = ?").run(accountId);
    insertCredential(connection, accountId, secret, encrypted, kind);
    connection.exec("COMMIT");
  } catch (error) {
    connection.exec("ROLLBACK");
    throw error;
  }
}

function insertCredential(connection: DatabaseSync, accountId: number, secret: string, encrypted: string, kind: "account_token" | "model_key"): void {
  const hint = secret.length > 4 ? secret.slice(-4) : "****";
  connection.prepare(`
    INSERT INTO credentials(account_id, kind, ciphertext, key_version, hint, created_at)
    VALUES (?, ?, ?, 1, ?, ?)
  `).run(accountId, kind, encrypted, hint, nowIso());
}

export function getCredential(accountId: number): { secret: string; kind: "account_token" | "model_key" } | null {
  const row = db().prepare("SELECT ciphertext, kind FROM credentials WHERE account_id = ? ORDER BY id DESC LIMIT 1").get(accountId) as Row | undefined;
  if (!row) return null;
  return { secret: decryptSecret(String(row.ciphertext)), kind: row.kind as "account_token" | "model_key" };
}

export function updateCapabilities(accountId: number, capabilities: object, quotaPerUnit: number | null, lastOkAt: string | null, currency?: string): void {
  if (currency) {
    db().prepare("UPDATE accounts SET quota_per_unit = COALESCE(?, quota_per_unit), currency = ? WHERE id = ?").run(quotaPerUnit, currency, accountId);
  } else {
    db().prepare("UPDATE accounts SET quota_per_unit = COALESCE(?, quota_per_unit) WHERE id = ?").run(quotaPerUnit, accountId);
  }
  db().prepare("UPDATE credentials SET capabilities_json = ?, last_ok_at = COALESCE(?, last_ok_at) WHERE account_id = ?").run(JSON.stringify(capabilities), lastOkAt, accountId);
}

export function upsertDailyUsage(usage: Omit<DailyUsage, "updatedAt">): void {
  db().prepare(`
    INSERT INTO usage_daily(account_id, usage_date, consumed_quota, balance_quota, plan_remaining_quota, plan_reset_at,
                            rolling_percent, rolling_reset_at, weekly_percent, weekly_reset_at, plan_tier,
                            source, status, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, usage_date) DO UPDATE SET
      consumed_quota = excluded.consumed_quota,
      balance_quota = excluded.balance_quota,
      plan_remaining_quota = excluded.plan_remaining_quota,
      plan_reset_at = excluded.plan_reset_at,
      rolling_percent = excluded.rolling_percent,
      rolling_reset_at = excluded.rolling_reset_at,
      weekly_percent = excluded.weekly_percent,
      weekly_reset_at = excluded.weekly_reset_at,
      plan_tier = excluded.plan_tier,
      source = excluded.source,
      status = excluded.status,
      updated_at = excluded.updated_at
  `).run(usage.accountId, usage.usageDate, usage.consumedQuota, usage.balanceQuota, usage.planRemainingQuota, usage.planResetAt,
         usage.rollingPercent, usage.rollingResetAt, usage.weeklyPercent, usage.weeklyResetAt, usage.planTier,
         usage.source, usage.status, nowIso());
}

export function addUsageSample(accountId: number, balanceQuota: number | null, usedQuota: number | null): void {
  db().prepare("INSERT INTO usage_samples(account_id, sampled_at, balance_quota, used_quota) VALUES (?, ?, ?, ?)").run(accountId, nowIso(), balanceQuota, usedQuota);
}

export function saveSub2ApiUsage(accountId: number, snapshot: Sub2ApiSnapshot, status: "ok" | "partial", sampledAt: string): void {
  db().prepare(`
    INSERT INTO sub2api_usage(account_id, snapshot_json, status, sampled_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(account_id) DO UPDATE SET snapshot_json = excluded.snapshot_json, status = excluded.status, sampled_at = excluded.sampled_at
  `).run(accountId, JSON.stringify(snapshot), status, sampledAt);
}

export function markSub2ApiUsageError(accountId: number): void {
  db().prepare(`
    INSERT INTO sub2api_usage(account_id, status) VALUES (?, 'error')
    ON CONFLICT(account_id) DO UPDATE SET status = 'error'
  `).run(accountId);
}

export function saveGlmCodingUsage(accountId: number, snapshot: GlmCodingSnapshot, status: "ok" | "partial", sampledAt: string): void {
  db().prepare(`
    INSERT INTO glm_coding_usage(account_id, snapshot_json, status, sampled_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(account_id) DO UPDATE SET snapshot_json = excluded.snapshot_json, status = excluded.status, sampled_at = excluded.sampled_at
  `).run(accountId, JSON.stringify(snapshot), status, sampledAt);
}

export function markGlmCodingUsageError(accountId: number): void {
  db().prepare(`
    INSERT INTO glm_coding_usage(account_id, status) VALUES (?, 'error')
    ON CONFLICT(account_id) DO UPDATE SET status = 'error'
  `).run(accountId);
}

export function saveCodexUsage(accountId: number, snapshot: CodexSnapshot, status: "ok" | "partial", sampledAt: string): void {
  db().prepare(`
    INSERT INTO codex_usage(account_id, snapshot_json, status, sampled_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(account_id) DO UPDATE SET snapshot_json = excluded.snapshot_json, status = excluded.status, sampled_at = excluded.sampled_at
  `).run(accountId, JSON.stringify(snapshot), status, sampledAt);
}

export function markCodexUsageError(accountId: number): void {
  db().prepare(`
    INSERT INTO codex_usage(account_id, status) VALUES (?, 'error')
    ON CONFLICT(account_id) DO UPDATE SET status = 'error'
  `).run(accountId);
}

export function clearCodexUsage(accountId: number): void {
  db().prepare("DELETE FROM codex_usage WHERE account_id = ?").run(accountId);
}

// A sample from before a long sync gap would charge several days of usage to today.
const BASELINE_GRACE_MS = 6 * 60 * 60_000;

export function dailyUsageBaseline(accountId: number, date: string): { balanceQuota: number | null; usedQuota: number | null } | null {
  const startMs = localDayStartUnix(date) * 1000;
  const start = new Date(startMs).toISOString();
  const oldest = new Date(startMs - getSyncIntervalMinutes() * 60_000 - BASELINE_GRACE_MS).toISOString();
  const row = (db().prepare("SELECT balance_quota, used_quota FROM usage_samples WHERE account_id = ? AND sampled_at < ? AND sampled_at >= ? ORDER BY sampled_at DESC, id DESC LIMIT 1").get(accountId, start, oldest)
    // After a gap, count from today's first sample instead.
    ?? db().prepare("SELECT balance_quota, used_quota FROM usage_samples WHERE account_id = ? AND sampled_at >= ? ORDER BY sampled_at, id LIMIT 1").get(accountId, start)) as Row | undefined;
  return row ? {
    balanceQuota: row.balance_quota == null ? null : Number(row.balance_quota),
    usedQuota: row.used_quota == null ? null : Number(row.used_quota),
  } : null;
}

export function setSyncCapability(accountId: number, capabilities: object, quotaPerUnit: number | null): void {
  updateCapabilities(accountId, capabilities, quotaPerUnit, nowIso());
}

export function beginSyncRun(accountId: number, trigger: string): number {
  const result = db().prepare("INSERT INTO sync_runs(account_id, trigger, started_at, status) VALUES (?, ?, ?, 'running')").run(accountId, trigger, nowIso());
  return Number(result.lastInsertRowid);
}

export function finishSyncRun(id: number, status: string, errorMessage: string | null, capabilities: object): void {
  db().prepare("UPDATE sync_runs SET finished_at = ?, status = ?, error_message = ?, capabilities_json = ? WHERE id = ?").run(nowIso(), status, errorMessage, JSON.stringify(capabilities), id);
}

export function recentSyncRuns(accountId: number, limit = 10): SyncRun[] {
  const rows = db().prepare("SELECT * FROM sync_runs WHERE account_id = ? ORDER BY id DESC LIMIT ?").all(accountId, limit) as Row[];
  return rows.map((row) => ({
    id: Number(row.id), accountId: Number(row.account_id), trigger: String(row.trigger), startedAt: String(row.started_at), finishedAt: row.finished_at == null ? null : String(row.finished_at), status: String(row.status), errorMessage: row.error_message == null ? null : String(row.error_message),
  }));
}

export function acquireSyncLock(accountId: number, seconds = 60, owner?: string): boolean {
  const now = Date.now();
  const expires = new Date(now + seconds * 1000).toISOString();
  const connection = db();
  connection.exec("BEGIN IMMEDIATE");
  try {
    connection.prepare("DELETE FROM sync_locks WHERE expires_at < ?").run(new Date(now).toISOString());
    const result = connection.prepare("INSERT OR IGNORE INTO sync_locks(account_id, expires_at, owner) VALUES (?, ?, ?)").run(accountId, expires, owner ?? null);
    connection.exec("COMMIT");
    return Number(result.changes) === 1;
  } catch (error) {
    connection.exec("ROLLBACK");
    throw error;
  }
}

export function releaseSyncLock(accountId: number, owner?: string): void {
  if (owner !== undefined) {
    db().prepare("DELETE FROM sync_locks WHERE account_id = ? AND owner = ?").run(accountId, owner);
  } else {
    db().prepare("DELETE FROM sync_locks WHERE account_id = ?").run(accountId);
  }
}

export function queueSyncRequest(accountId: number): number {
  const connection = db();
  connection.exec("BEGIN IMMEDIATE");
  try {
    const existing = connection.prepare("SELECT id FROM sync_requests WHERE account_id = ? AND status = 'queued' ORDER BY id DESC LIMIT 1").get(accountId) as Row | undefined;
    if (existing) {
      connection.exec("COMMIT");
      return Number(existing.id);
    }
    const result = connection.prepare("INSERT INTO sync_requests(account_id, requested_at) VALUES (?, ?)").run(accountId, nowIso());
    connection.exec("COMMIT");
    return Number(result.lastInsertRowid);
  } catch (error) {
    connection.exec("ROLLBACK");
    throw error;
  }
}

export function queueOrReuseSyncRequest(accountId: number): { requestId: number; status: "queued" | "running" } {
  const connection = db();
  connection.exec("BEGIN IMMEDIATE");
  try {
    const existing = connection.prepare("SELECT id, status FROM sync_requests WHERE account_id = ? AND status IN ('queued', 'running') ORDER BY id DESC LIMIT 1").get(accountId) as Row | undefined;
    if (existing) {
      connection.exec("COMMIT");
      return { requestId: Number(existing.id), status: existing.status === "running" ? "running" : "queued" };
    }
    const result = connection.prepare("INSERT INTO sync_requests(account_id, requested_at) VALUES (?, ?)").run(accountId, nowIso());
    connection.exec("COMMIT");
    return { requestId: Number(result.lastInsertRowid), status: "queued" };
  } catch (error) {
    connection.exec("ROLLBACK");
    throw error;
  }
}

export function latestSyncRequest(id: number): Row | undefined {
  return db().prepare("SELECT * FROM sync_requests WHERE id = ?").get(id) as Row | undefined;
}

export function pendingSyncRequests(limit = 5): Row[] {
  return db().prepare(`
    SELECT r.*, a.base_url, a.adapter FROM sync_requests r
    JOIN accounts a ON a.id = r.account_id
    WHERE r.status = 'queued' ORDER BY r.requested_at, r.id LIMIT ?
  `).all(limit) as Row[];
}

export function finishSyncRequest(id: number, status: string, resultMessage: string | null): void {
  db().prepare("UPDATE sync_requests SET status = ?, finished_at = ?, result_message = ? WHERE id = ?").run(status, nowIso(), resultMessage, id);
}

export function claimSyncRequest(id: number): boolean {
  const result = db().prepare("UPDATE sync_requests SET status = 'running' WHERE id = ? AND status = 'queued'").run(id);
  return Number(result.changes) === 1;
}

export function requeueSyncRequest(id: number): void {
  db().prepare("UPDATE sync_requests SET status = 'queued' WHERE id = ? AND status = 'running'").run(id);
}

export function requeueInterruptedSyncRequests(): void {
  db().prepare("UPDATE sync_requests SET status = 'queued', result_message = '上次同步进程中断，已重新排队' WHERE status = 'running'").run();
}

export function failInterruptedSyncRuns(): void {
  db().prepare("UPDATE sync_runs SET status = 'error', finished_at = ?, error_message = '上次同步进程中断' WHERE status = 'running'").run(nowIso());
}

export function pruneSyncHistory(nowMs = Date.now()): void {
  const thirtyDaysAgo = new Date(nowMs - 30 * 86_400_000).toISOString();
  const fourteenDaysAgo = new Date(nowMs - 14 * 86_400_000).toISOString();
  const connection = db();
  connection.exec("BEGIN IMMEDIATE");
  try {
    connection.prepare("DELETE FROM sync_requests WHERE status IN ('done', 'error') AND COALESCE(finished_at, requested_at) < ?").run(thirtyDaysAgo);
    connection.prepare(`
      DELETE FROM sync_runs
      WHERE status != 'running' AND started_at < ?
        AND id NOT IN (
          SELECT id FROM (
            SELECT id, ROW_NUMBER() OVER (PARTITION BY account_id ORDER BY id DESC) AS rn
            FROM sync_runs
          ) WHERE rn <= 20
        )
    `).run(thirtyDaysAgo);
    connection.prepare(`
      DELETE FROM usage_samples
      WHERE sampled_at < ?
        AND id NOT IN (
          SELECT MAX(id) FROM usage_samples GROUP BY account_id
        )
    `).run(fourteenDaysAgo);
    connection.exec("COMMIT");
  } catch (error) {
    connection.exec("ROLLBACK");
    throw error;
  }
}

export function markDailyUsageStatus(accountId: number, status: string): void {
  const date = todayInTimezone();
  const current = db().prepare("SELECT * FROM usage_daily WHERE account_id = ? AND usage_date = ?").get(accountId, date) as Row | undefined;
  if (current) {
    db().prepare("UPDATE usage_daily SET status = ?, updated_at = ? WHERE account_id = ? AND usage_date = ?").run(status, nowIso(), accountId, date);
  } else {
    db().prepare("INSERT INTO usage_daily(account_id, usage_date, source, status, updated_at) VALUES (?, ?, 'unknown', ?, ?)").run(accountId, date, status, nowIso());
  }
}

function mapSubscription(row: Row): Subscription {
  return {
    includedAccountId: row.included_account_id == null ? null : Number(row.included_account_id),
    id: Number(row.id), accountId: row.account_id == null ? null : Number(row.account_id), name: String(row.name), priceMinor: row.price_minor == null ? null : Number(row.price_minor), pricingUpdatedAt: row.pricing_updated_at == null ? null : String(row.pricing_updated_at), currency: String(row.currency), billingCycle: String(row.billing_cycle), renewDate: row.renew_date == null ? null : String(row.renew_date), autoRenew: Boolean(row.auto_renew), manualUsed: String(row.manual_used), manualUpdatedAt: row.manual_updated_at == null ? null : String(row.manual_updated_at), notes: String(row.notes), archivedAt: row.archived_at == null ? null : String(row.archived_at), createdAt: String(row.created_at),
  };
}

export function listSubscriptions(includeArchived = false): Subscription[] {
  return (db().prepare("SELECT * FROM subscriptions WHERE archived_at IS NULL OR ? ORDER BY renew_date IS NULL, renew_date, id")
    .all(Number(includeArchived)) as Row[]).map(mapSubscription);
}

export function subscriptionCatalog(): SubscriptionCatalog {
  const accounts = db().prepare("SELECT id, name, adapter FROM accounts WHERE archived_at IS NULL ORDER BY kind, id").all() as unknown as SubscriptionCatalog["accounts"];
  return { accounts, subscriptions: listSubscriptions(true) };
}

export function createSubscription(input: Omit<Subscription, "id" | "createdAt" | "archivedAt" | "manualUpdatedAt" | "pricingUpdatedAt"> & { billingStart?: string }, requestId?: string): Subscription {
  if (requestId) {
    const previous = db().prepare("SELECT * FROM subscriptions WHERE creation_request = ?").get(requestId);
    if (previous) return mapSubscription(previous);
  }
  if (input.billingStart && input.billingStart > todayInTimezone("Asia/Shanghai")) throw new Error("分摊起始日不能晚于今天");
  checkLinkedAccount(input.accountId);
  checkSubscriptionAccount(input.includedAccountId);
  const result = db().prepare(`INSERT INTO subscriptions(account_id, name, price_minor, currency, billing_cycle, renew_date, auto_renew, manual_used, notes, created_at, included_account_id, creation_request, billing_start) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(input.accountId, input.name.trim(), input.priceMinor, input.currency, input.billingCycle, input.renewDate, input.autoRenew ? 1 : 0, input.manualUsed, input.notes, nowIso(), input.includedAccountId ?? null, requestId ?? null, input.billingStart ?? null);
  if (input.manualUsed.trim()) db().prepare("UPDATE subscriptions SET manual_updated_at = ? WHERE id = ?").run(nowIso(), Number(result.lastInsertRowid));
  return mapSubscription(db().prepare("SELECT * FROM subscriptions WHERE id = ?").get(Number(result.lastInsertRowid)) as Row);
}

export interface SubscriptionInput {
  accountId?: number | null;
  includedAccountId?: number | null;
  name: string;
  priceMinor: number | null;
  currency: string;
  billingCycle: string;
  renewDate?: string | null;
  autoRenew: boolean;
  manualUsed: string;
  notes: string;
}

function checkLinkedAccount(id: number | null | undefined) {
  if (id != null && !db().prepare("SELECT 1 FROM accounts WHERE id = ? AND archived_at IS NULL").get(id)) {
    throw new Error("关联额度账户不存在或已归档");
  }
}

function checkSubscriptionAccount(id: number | null | undefined) {
  if (id != null && !db().prepare("SELECT 1 FROM accounts WHERE id = ? AND adapter = 'sub2api' AND archived_at IS NULL").get(id)) {
    throw new Error("套餐内额度只能关联当前工作区的有效 Sub2API 账户");
  }
}

export function updateSubscription(id: number, input: Partial<SubscriptionInput>, touchManualUsage = true): Subscription | null {
  const current = db().prepare("SELECT * FROM subscriptions WHERE id = ? AND archived_at IS NULL").get(id) as Row | undefined;
  if (!current) return null;
  if (input.accountId !== undefined && input.accountId !== current.account_id) checkLinkedAccount(input.accountId);
  if (input.includedAccountId !== undefined && input.includedAccountId !== current.included_account_id) checkSubscriptionAccount(input.includedAccountId);
  const manualChanged = input.manualUsed !== undefined && input.manualUsed !== String(current.manual_used);
  const price = input.priceMinor === undefined ? current.price_minor : input.priceMinor;
  const currency = input.currency ?? current.currency;
  const cycle = input.billingCycle ?? current.billing_cycle;
  const pricingChanged = price !== current.price_minor || currency !== current.currency || cycle !== current.billing_cycle;
  db().prepare(`UPDATE subscriptions SET account_id = ?, name = ?, price_minor = ?, currency = ?, billing_cycle = ?, renew_date = ?, auto_renew = ?, manual_used = ?, manual_updated_at = ?, notes = ?, pricing_updated_at = ?, included_account_id = ?, terms_updated_at = ? WHERE id = ?`)
    .run(input.accountId === undefined ? current.account_id : input.accountId, input.name ?? current.name, price, currency, cycle, input.renewDate === undefined ? current.renew_date : input.renewDate, input.autoRenew === undefined ? current.auto_renew : Number(input.autoRenew), input.manualUsed ?? current.manual_used, manualChanged && touchManualUsage ? nowIso() : current.manual_updated_at, input.notes ?? current.notes, pricingChanged ? nowIso() : current.pricing_updated_at, input.includedAccountId === undefined ? current.included_account_id : input.includedAccountId, nowIso(), id);
  return mapSubscription(db().prepare("SELECT * FROM subscriptions WHERE id = ?").get(id) as Row);
}

export function archiveSubscription(id: number): void {
  db().prepare("UPDATE subscriptions SET archived_at = ? WHERE id = ? AND archived_at IS NULL").run(nowIso(), id);
}

export function restoreSubscription(id: number, undoArchive = false): Subscription | null {
  const connection = db();
  connection.exec("BEGIN IMMEDIATE");
  try {
    const today = todayInTimezone("Asia/Shanghai");
    if (!undoArchive) {
      connection.prepare(`INSERT INTO subscription_pauses(subscription_id, paused_on, resumed_on)
        SELECT id, date(archived_at, '+8 hours'), ? FROM subscriptions
        WHERE id = ? AND date(archived_at, '+8 hours') < ?`).run(today, id, today);
    }
    const row = connection.prepare("UPDATE subscriptions SET archived_at = NULL WHERE id = ? AND archived_at IS NOT NULL RETURNING *").get(id);
    connection.exec("COMMIT");
    return row ? mapSubscription(row) : null;
  } catch (error) {
    connection.exec("ROLLBACK");
    throw error;
  }
}

export function deleteSubscriptionPermanently(id: number): boolean {
  return Boolean(db().prepare("DELETE FROM subscriptions WHERE id = ? AND archived_at IS NOT NULL").run(id).changes);
}

export function saveManualAccountUsage(accountId: number, input: { consumedQuota: number | null; balanceQuota: number | null; remainingQuota: number | null }): void {
  const account = db().prepare("SELECT adapter FROM accounts WHERE id = ? AND archived_at IS NULL").get(accountId);
  if (!account) throw new Error("账户不存在");
  if (account.adapter === "sub2api") throw new Error("Sub2API 用量由站点同步，不支持手填 quota");
  if (account.adapter === "glmcoding") throw new Error("GLM 套餐额度由智谱同步，不支持手填 quota");
  if (account.adapter === "codex") throw new Error("ChatGPT · Codex 额度由 OpenAI 同步");
  const date = todayInTimezone();
  upsertDailyUsage({
    accountId,
    usageDate: date,
    consumedQuota: input.consumedQuota,
    balanceQuota: input.balanceQuota,
    planRemainingQuota: input.remainingQuota,
    planResetAt: null,
    rollingPercent: null,
    rollingResetAt: null,
    weeklyPercent: null,
    weeklyResetAt: null,
    planTier: null,
    source: "manual",
    status: "ok",
  });
}

export function recentUsageDays(accountId: number, limit = 7): DailyUsage[] {
  const today = todayInTimezone();
  const rows = db().prepare("SELECT * FROM usage_daily WHERE account_id = ? AND usage_date BETWEEN ? AND ? ORDER BY usage_date DESC")
    .all(accountId, shiftUsageDate(today, 1 - limit), today) as Row[];
  return rows.map((row) => mapUsage(row)!);
}

export function getSettings(): Record<string, string> {
  const rows = db().prepare("SELECT key, value FROM settings").all() as Row[];
  return Object.fromEntries(rows.map((row) => [String(row.key), String(row.value)]));
}

export function getSyncIntervalMinutes(): number {
  const value = getSettings().syncIntervalMinutes;
  const interval = Number(value || process.env.AIW_SYNC_INTERVAL_MINUTES || 10);
  return Number.isFinite(interval) ? Math.min(1440, Math.max(1, Math.trunc(interval))) : 10;
}

export function updateSettings(values: Record<string, string>): Record<string, string> {
  const statement = db().prepare("INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  for (const [key, value] of Object.entries(values)) statement.run(key, value);
  return getSettings();
}

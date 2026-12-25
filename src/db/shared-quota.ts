import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { getIdentityDb } from "@/db/identity";
import { geminiBuckets } from "@/db/gemini-buckets";
import { SUB2API_MONEY_SCALE } from "@/lib/sub2api";
import type { TeamGeminiSummary } from "@/lib/team-spend";
import type { AnalyticsDay } from "@/lib/usage-analytics";
import {
  activeSharedModelPools,
  BUCKET_MS,
  collectionSchema,
  computeCanonicalBucketCostUsd,
  computeCycleAttribution,
  computeCycleStartMs,
  DEFAULT_CNY_RATE,
  FUTURE_SKEW_MS,
  isTrackedSharedPool,
  MAX_BUCKET_AGE_MS,
  RESET_JITTER_TOLERANCE_MS,
  roundPct,
  roundUsd,
  SHARED_QUOTA_TOKEN_TTL_MS,
  WINDOW_DURATION_MS,
  type CycleAttribution,
  type HomeSharedQuotaSummary,
  type ModelPool,
  type ModelPoolView,
  type PoolMemberMeta,
  type QuotaSnapshotInput,
  type QuotaSource,
  type SharedQuotaPoolReport,
  type SharedQuotaReport,
  type StoredBucket,
  type StoredCycle,
  type WindowKind,
} from "@/lib/shared-quota";

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function memberLabel(userId: number, teamAlias: string | null | undefined) {
  const clean = String(teamAlias ?? "").trim();
  return clean || `成员 ${String(userId).padStart(2, "0")}`;
}

function cleanPoolName(name: string) {
  const clean = name.trim();
  if (!clean || clean.length > 48 || /[\p{Cc}\p{Bidi_Control}]/u.test(clean)) {
    throw new Error("共享池名称须为 1–48 个有效字符");
  }
  return clean;
}

function cleanCnyRate(rate: number | undefined): number {
  if (rate === undefined) return DEFAULT_CNY_RATE;
  if (!Number.isFinite(rate) || rate < 3 || rate > 15) {
    throw new Error("参考汇率须在 3–15 之间");
  }
  return Math.round(rate * 1000) / 1000;
}

function requireActiveMembership(db: DatabaseSync, poolId: number, userId: number, requireOwner = false) {
  const row = db.prepare(`
    SELECT m.role
    FROM shared_quota_members m
    JOIN shared_quota_pools p ON p.id = m.pool_id
    WHERE m.pool_id = ? AND m.user_id = ? AND p.archived_at IS NULL
  `).get(poolId, userId);
  if (!row) throw new Error("找不到共享额度池或无访问权限");
  if (requireOwner && row.role !== "owner") throw new Error("只有共享池管理员可以执行此操作");
  return String(row.role) as "owner" | "member";
}

export function createSharedQuotaPool(
  ownerUserId: number,
  input: { name: string; memberUserIds?: number[]; cnyRate?: number },
): number {
  const name = cleanPoolName(input.name);
  const cnyRate = cleanCnyRate(input.cnyRate);
  const db = getIdentityDb();
  const nowIso = new Date().toISOString();
  const extras = [...new Set((input.memberUserIds ?? []).filter((id) => Number.isInteger(id) && id > 0 && id !== ownerUserId))];

  db.exec("BEGIN IMMEDIATE");
  try {
    if (!db.prepare("SELECT 1 FROM users WHERE id = ?").get(ownerUserId)) {
      throw new Error("当前用户不存在");
    }
    for (const memberId of extras) {
      if (!db.prepare("SELECT 1 FROM users WHERE id = ?").get(memberId)) {
        throw new Error(`找不到成员 #${memberId}`);
      }
    }
    const created = db.prepare(`
      INSERT INTO shared_quota_pools (name, provider, currency, cny_rate, created_by, created_at)
      VALUES (?, 'antigravity', 'USD', ?, ?, ?)
    `).run(name, cnyRate, ownerUserId, nowIso);
    const poolId = Number(created.lastInsertRowid);
    const addMember = db.prepare(`
      INSERT INTO shared_quota_members (pool_id, user_id, role, joined_at)
      VALUES (?, ?, ?, ?)
    `);
    addMember.run(poolId, ownerUserId, "owner", nowIso);
    for (const memberId of extras) {
      addMember.run(poolId, memberId, "member", nowIso);
    }
    db.exec("COMMIT");
    return poolId;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function updateSharedQuotaPool(
  actorUserId: number,
  poolId: number,
  input: { name?: string; cnyRate?: number },
) {
  const db = getIdentityDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    requireActiveMembership(db, poolId, actorUserId, true);
    const current = db.prepare("SELECT name, cny_rate FROM shared_quota_pools WHERE id = ?").get(poolId);
    if (!current) throw new Error("找不到共享额度池");
    const nextName = input.name !== undefined ? cleanPoolName(input.name) : String(current.name);
    const nextRate = input.cnyRate !== undefined ? cleanCnyRate(input.cnyRate) : Number(current.cny_rate);
    db.prepare("UPDATE shared_quota_pools SET name = ?, cny_rate = ? WHERE id = ?").run(nextName, nextRate, poolId);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function archiveSharedQuotaPool(actorUserId: number, poolId: number) {
  const db = getIdentityDb();
  const nowIso = new Date().toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    requireActiveMembership(db, poolId, actorUserId, true);
    db.prepare("UPDATE shared_quota_pools SET archived_at = ? WHERE id = ?").run(nowIso, poolId);
    db.prepare("UPDATE shared_quota_members SET token_hash = NULL, token_expires_at = NULL WHERE pool_id = ?").run(poolId);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function addSharedQuotaMember(actorUserId: number, poolId: number, targetUserId: number) {
  const db = getIdentityDb();
  const nowIso = new Date().toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    requireActiveMembership(db, poolId, actorUserId, true);
    if (!db.prepare("SELECT 1 FROM users WHERE id = ?").get(targetUserId)) {
      throw new Error("找不到该工作台成员");
    }
    const exists = db.prepare("SELECT 1 FROM shared_quota_members WHERE pool_id = ? AND user_id = ?").get(poolId, targetUserId);
    if (exists) throw new Error("该成员已在共享池中");
    db.prepare("INSERT INTO shared_quota_members (pool_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").run(poolId, targetUserId, nowIso);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function removeSharedQuotaMember(actorUserId: number, poolId: number, targetUserId: number) {
  const db = getIdentityDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    requireActiveMembership(db, poolId, actorUserId, true);
    const target = db.prepare("SELECT role FROM shared_quota_members WHERE pool_id = ? AND user_id = ?").get(poolId, targetUserId);
    if (!target) throw new Error("该成员不在共享池中");
    if (target.role === "owner") {
      const owners = db.prepare("SELECT COUNT(*) AS count FROM shared_quota_members WHERE pool_id = ? AND role = 'owner'").get(poolId);
      if (Number(owners?.count ?? 0) <= 1) {
        throw new Error("不能移除最后一位共享池管理员");
      }
    }
    db.prepare("DELETE FROM shared_quota_members WHERE pool_id = ? AND user_id = ?").run(poolId, targetUserId);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

// Removing the membership also revokes its upload token. Usage history is retained.
export function leaveSharedQuotaPool(userId: number, poolId: number) {
  const result = getIdentityDb().prepare(`DELETE FROM shared_quota_members
    WHERE pool_id = ? AND user_id = ? AND role = 'member'
      AND EXISTS (SELECT 1 FROM shared_quota_pools WHERE id = ? AND archived_at IS NULL)`)
    .run(poolId, userId, poolId);
  if (!result.changes) throw new Error("仅当前共享池的普通成员可以自行退出");
}

export function issueSharedQuotaToken(userId: number, poolId: number, now = Date.now()) {
  const db = getIdentityDb();
  const token = `aiw_sq_${randomBytes(32).toString("base64url")}`;
  const expiresAt = now + SHARED_QUOTA_TOKEN_TTL_MS;
  db.exec("BEGIN IMMEDIATE");
  try {
    requireActiveMembership(db, poolId, userId, false);
    db.prepare("UPDATE shared_quota_members SET token_hash = ?, token_expires_at = ? WHERE pool_id = ? AND user_id = ?")
      .run(hashToken(token), expiresAt, poolId, userId);
    db.exec("COMMIT");
    return { token, expiresAt: new Date(expiresAt).toISOString() };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function revokeSharedQuotaToken(userId: number, poolId: number) {
  const db = getIdentityDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    requireActiveMembership(db, poolId, userId, false);
    db.prepare("UPDATE shared_quota_members SET token_hash = NULL, token_expires_at = NULL WHERE pool_id = ? AND user_id = ?")
      .run(poolId, userId);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function hasActiveSharedQuotaToken(token: string, now: number): boolean {
  const db = getIdentityDb();
  return Boolean(db.prepare(`
    SELECT 1
    FROM shared_quota_members m
    JOIN shared_quota_pools p ON p.id = m.pool_id
    JOIN users u ON u.id = m.user_id
    WHERE m.token_hash = ? AND m.token_expires_at > ? AND p.archived_at IS NULL AND u.disabled_at IS NULL
  `).get(hashToken(token), now));
}

export function takeSharedQuotaInvalidAttempt(): boolean {
  const db = getIdentityDb();
  const now = Date.now();
  const take = db.prepare(`INSERT INTO login_limits(bucket, count, expires_at) VALUES (?, 1, ?)
    ON CONFLICT(bucket) DO UPDATE SET count = login_limits.count + 1
    WHERE login_limits.count < ? RETURNING count`);
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("DELETE FROM login_limits WHERE expires_at <= ?").run(now);
    const allowed = Boolean(take.get("shared-quota-invalid", now + 60_000, 60));
    if (allowed) db.exec("COMMIT");
    else db.exec("ROLLBACK");
    return allowed;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

type WindowResult = { modelPool: ModelPool; windowKind: WindowKind; status: "active" | "unchanged" | "archived" | "ignored" };

function upsertQuotaCycleSnapshot(
  db: DatabaseSync,
  poolId: number,
  userId: number,
  deviceId: string,
  snap: QuotaSnapshotInput,
  reportMs: number,
  now: number,
  manual = false,
): WindowResult["status"] {
  const sampledAtMs = snap.observedAt ? Date.parse(snap.observedAt) : reportMs;
  const source: QuotaSource = manual ? "manual" : snap.observedAt ? (snap.source ?? "legacy") : "legacy";
  const sampledAtIso = new Date(sampledAtMs).toISOString();
  const resetAtMs = Date.parse(snap.resetAt);
  if (!Number.isFinite(resetAtMs) || resetAtMs <= sampledAtMs ||
      sampledAtMs > Math.min(reportMs, now) + FUTURE_SKEW_MS ||
      (snap.observedAt && now - sampledAtMs > 2 * 3600_000)) return "ignored";
  const active = resetAtMs > now;
  const remainingPct = roundPct(snap.remainingPercent);
  const usedPct = roundPct(100 - remainingPct);
  const cycleStartMs = computeCycleStartMs(snap.windowKind, remainingPct, resetAtMs, sampledAtMs);
  const tolerance = RESET_JITTER_TOLERANCE_MS[snap.windowKind];

  const recent = db.prepare(`
    SELECT id, cycle_start_ms, reset_at_ms, remaining_pct, sampled_at_ms, observation_source, reset_estimated
    FROM shared_quota_cycles
    WHERE pool_id = ? AND model_pool = ? AND window_kind = ? AND superseded = 0
    ORDER BY (reset_at_ms > ?) DESC, sampled_at_ms DESC, id DESC
    LIMIT 6
  `).all(poolId, snap.modelPool, snap.windowKind, now);

  const latest = recent[0];
  if (active && latest && !manual) {
    // A heartbeat from an older reporter does not prove a newer observation.
    if (sampledAtMs < Number(latest.sampled_at_ms) ||
        (!snap.observedAt && latest.observation_source !== "legacy" && Number(latest.reset_at_ms) > now &&
         now - Number(latest.sampled_at_ms) < 2 * 3600_000)) return "ignored";
    if (sampledAtMs === Number(latest.sampled_at_ms)) {
      return Number(latest.remaining_pct) === remainingPct && Number(latest.reset_at_ms) === resetAtMs
        ? "unchanged" : "ignored";
    }
  }
  // Match only the current cycle. An archive must never displace a live window,
  // including when its deadline is just inside the jitter tolerance.
  const current = latest && Number(latest.reset_at_ms) > now ? latest : null;
  const sameCycle = current && (resetAtMs <= Number(current.reset_at_ms) + tolerance ||
    Boolean(current.reset_estimated) || (remainingPct >= 99.95 && Number(current.remaining_pct) >= 99.95));
  const matched = active
    ? (sameCycle ? current : null)
    : recent.find(row => Number(row.reset_at_ms) <= now && Math.abs(Number(row.reset_at_ms) - resetAtMs) <= tolerance);
  if (matched) {
    if (!manual && sampledAtMs < Number(matched.sampled_at_ms)) return "ignored";
    const keepMatchedReset =
      snap.resetEstimated &&
      remainingPct >= 99.95 &&
      Number(matched.remaining_pct) >= 99.95 &&
      Number(matched.reset_at_ms) > Math.max(now, sampledAtMs);
    const nextResetMs = keepMatchedReset ? Number(matched.reset_at_ms) : resetAtMs;
    const nextStartMs = keepMatchedReset
      ? Number(matched.cycle_start_ms)
      : computeCycleStartMs(snap.windowKind, remainingPct, nextResetMs, sampledAtMs);
    db.prepare(`
      UPDATE shared_quota_cycles
      SET cycle_start_ms = ?, reset_at_ms = ?, remaining_pct = ?, used_pct = ?,
          source_user_id = ?, source_device_id = ?, sampled_at = ?, sampled_at_ms = ?,
          observation_source = ?, reset_estimated = ?
      WHERE id = ?
    `).run(nextStartMs, nextResetMs, remainingPct, usedPct, userId, deviceId, sampledAtIso, sampledAtMs,
      source, keepMatchedReset ? Number(matched.reset_estimated) : Number(Boolean(snap.resetEstimated)), Number(matched.id));
    return active ? "active" : "archived";
  }

  if (active && current) {
    // Close a still-open cycle at an early reset before recording its successor.
    db.prepare("UPDATE shared_quota_cycles SET reset_at_ms = ? WHERE id = ?")
      .run(Math.min(sampledAtMs, Math.max(Number(current.cycle_start_ms), cycleStartMs)), Number(current.id));
  }

  db.prepare(`
    INSERT INTO shared_quota_cycles (
      pool_id, model_pool, window_kind, cycle_start_ms, reset_at_ms,
      remaining_pct, used_pct, source_user_id, source_device_id, sampled_at, sampled_at_ms,
      observation_source, reset_estimated
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    poolId,
    snap.modelPool,
    snap.windowKind,
    cycleStartMs,
    resetAtMs,
    remainingPct,
    usedPct,
    userId,
    deviceId,
    sampledAtIso,
    sampledAtMs,
    source,
    Number(Boolean(snap.resetEstimated)),
  );
  return active ? "active" : "archived";
}

export function recordManualQuotaSnapshot(
  userId: number,
  poolId: number,
  input: QuotaSnapshotInput,
  now = Date.now(),
) {
  if (!isTrackedSharedPool(input.modelPool)) {
    throw new Error("当前共享套餐仅统计 Gemini 额度池，不统计 Claude 池");
  }
  const db = getIdentityDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    requireActiveMembership(db, poolId, userId, false);
    upsertQuotaCycleSnapshot(db, poolId, userId, "manual-web", input, now, now, true);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function recordSharedQuotaReport(
  token: string,
  report: SharedQuotaReport,
  now = Date.now(),
): { status: "unauthorized" } | { status: "stored"; poolId: number; userId: number; bucketsStored: number; quotaUpdated: number; quotaResults: WindowResult[] } {
  const db = getIdentityDb();
  const hash = hashToken(token);
  const sampledAtMs = Date.parse(report.sampledAt);
  const sampledAtIso = new Date(sampledAtMs).toISOString();
  const minBucketMs = now - MAX_BUCKET_AGE_MS;
  const maxBucketMs = now + BUCKET_MS;

  db.exec("BEGIN IMMEDIATE");
  try {
    const member = db.prepare(`
      SELECT m.pool_id, m.user_id
      FROM shared_quota_members m
      JOIN shared_quota_pools p ON p.id = m.pool_id
      JOIN users u ON u.id = m.user_id
      WHERE m.token_hash = ? AND m.token_expires_at > ? AND p.archived_at IS NULL AND u.disabled_at IS NULL
    `).get(hash, now);
    if (!member) {
      db.exec("ROLLBACK");
      return { status: "unauthorized" };
    }
    const poolId = Number(member.pool_id);
    const userId = Number(member.user_id);

    const sampleBucketMs = Math.floor(sampledAtMs / BUCKET_MS) * BUCKET_MS;
    const oldestBucketMs = Math.min(...report.buckets.map((bucket) => bucket.bucketStartMs));
    // Older clients start at an exact number of days before sampling. Their first
    // bucket can contain only the tail, so it must not shrink an existing count.
    const partialEdge = sampledAtMs > sampleBucketMs && oldestBucketMs < sampleBucketMs
      && (sampleBucketMs - oldestBucketMs) % 86_400_000 === 0;
    const upsertBucket = db.prepare(`
      INSERT INTO shared_quota_buckets (
        pool_id, user_id, device_id, bucket_start_ms, model_pool, model,
        requests, input_tokens, cache_read_tokens, output_tokens,
        cost_usd, client_cost_usd, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(pool_id, user_id, device_id, bucket_start_ms, model_pool, model)
      DO UPDATE SET
        requests = excluded.requests,
        input_tokens = excluded.input_tokens,
        cache_read_tokens = excluded.cache_read_tokens,
        output_tokens = excluded.output_tokens,
        cost_usd = excluded.cost_usd,
        client_cost_usd = excluded.client_cost_usd,
        updated_at = excluded.updated_at
       WHERE excluded.updated_at >= shared_quota_buckets.updated_at
         AND (? = 0 OR excluded.requests >= shared_quota_buckets.requests)
    `);

    const priorArgon = db.prepare(`SELECT model_pool, updated_at, requests FROM shared_quota_buckets
      WHERE pool_id = ? AND user_id = ? AND device_id = ? AND bucket_start_ms = ? AND model = ?`);
    const moveArgon = db.prepare(`UPDATE shared_quota_buckets SET model_pool = 'argon'
      WHERE pool_id = ? AND user_id = ? AND device_id = ? AND bucket_start_ms = ? AND model = ?`);
    let bucketsStored = 0;
    for (const bucket of report.collection?.usage === "partial" ? [] : report.buckets) {
      if (!isTrackedSharedPool(bucket.modelPool)) continue;
      if (bucket.bucketStartMs < minBucketMs || bucket.bucketStartMs > maxBucketMs) continue;
      const canonicalUsd = computeCanonicalBucketCostUsd(bucket);
      let modelPool = bucket.modelPool;
      if (/argon/i.test(bucket.model)) {
        const identity = [poolId, userId, report.deviceId, bucket.bucketStartMs, bucket.model];
        const prior = priorArgon.get(...identity);
        if (prior?.model_pool === "argon") modelPool = "argon";
        else if (prior && modelPool === "argon" && String(prior.updated_at) <= sampledAtIso &&
          bucket.requests >= Number(prior.requests)) moveArgon.run(...identity);
        else if (prior && modelPool === "argon") continue;
      }
      const result = upsertBucket.run(
        poolId,
        userId,
        report.deviceId,
        bucket.bucketStartMs,
        modelPool,
        bucket.model,
        bucket.requests,
        bucket.inputTokens,
        bucket.cacheReadTokens,
        bucket.outputTokens,
        canonicalUsd,
        roundUsd(bucket.costUsd),
        sampledAtIso,
        Number(partialEdge && bucket.bucketStartMs === oldestBucketMs),
      );
      if (result.changes) bucketsStored++;
    }

    const quotaResults: WindowResult[] = [];
    for (const snap of report.quota) {
      if (!isTrackedSharedPool(snap.modelPool)) continue;
      const status = upsertQuotaCycleSnapshot(db, poolId, userId, report.deviceId, snap, sampledAtMs, now);
      quotaResults.push({ modelPool: snap.modelPool, windowKind: snap.windowKind, status });
    }
    const quotaUpdated = quotaResults.filter(q => q.status === "active").length;

    db.prepare(`
      UPDATE shared_quota_members
      SET last_synced_at = CASE WHEN last_synced_at IS NULL OR last_synced_at < ? THEN ? ELSE last_synced_at END,
           last_device_id = CASE WHEN last_synced_at IS NULL OR last_synced_at <= ? THEN ? ELSE last_device_id END,
           last_collection = CASE WHEN last_synced_at IS NULL OR last_synced_at <= ? THEN ? ELSE last_collection END
      WHERE pool_id = ? AND user_id = ?
    `).run(sampledAtIso, sampledAtIso, sampledAtIso, report.deviceId, sampledAtIso,
      report.collection ? JSON.stringify(report.collection) : null, poolId, userId);

    db.exec("COMMIT");
    return { status: "stored", poolId, userId, bucketsStored, quotaUpdated, quotaResults };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function buildModelPoolView(
  modelPool: ModelPool,
  cycles: StoredCycle[],
  members: PoolMemberMeta[],
  buckets: StoredBucket[],
  nowMs: number,
  includeHistory: boolean,
): ModelPoolView {
  const byWindow = (kind: WindowKind) =>
    cycles
      .filter((item) => item.modelPool === modelPool && item.windowKind === kind)
      .sort((a, b) => b.sampledAtMs - a.sampledAtMs || b.id - a.id);

  const buildActiveAndHistory = (kind: WindowKind, historyLimit: number): { active: CycleAttribution; archived: CycleAttribution[] } => {
    const list = byWindow(kind);
    const activeCycle = list.find((item) => item.resetAtMs > nowMs) ?? null;
    const active = computeCycleAttribution({
      cycle: activeCycle,
      modelPool,
      windowKind: kind,
      isActive: true,
      members,
      buckets,
      nowMs,
    });
    if (!includeHistory) return { active, archived: [] };
    const archived = list
      .filter((item) => item.id !== activeCycle?.id)
      .slice(0, historyLimit)
      .map((item) => computeCycleAttribution({
        cycle: item,
        modelPool,
        windowKind: kind,
        isActive: false,
        members,
        buckets,
        nowMs,
      }));
    return { active, archived };
  };

  const w5h = buildActiveAndHistory("5h", 12);
  const wWeek = buildActiveAndHistory("weekly", 8);
  const history = [...wWeek.archived, ...w5h.archived]
    .sort((a, b) => Date.parse(b.resetAt ?? b.cycleStartAt) - Date.parse(a.resetAt ?? a.cycleStartAt));

  return {
    modelPool,
    active5h: w5h.active,
    activeWeekly: wWeek.active,
    history,
  };
}

export function readSharedQuotaPoolsForUser(userId: number, nowMs = Date.now()): SharedQuotaPoolReport[] {
  return readPools(userId, nowMs, "detail");
}

function readPools(userId: number, nowMs: number, view: "summary" | "detail"): SharedQuotaPoolReport[] {
  const summary = view === "summary";
  const db = getIdentityDb();
  const poolRows = db.prepare(`
    SELECT p.id, p.name, p.provider, p.currency, p.cny_rate, p.created_at,
           m.role, m.token_hash, m.token_expires_at, m.last_synced_at, m.last_collection
    FROM shared_quota_pools p
    JOIN shared_quota_members m ON m.pool_id = p.id
    WHERE m.user_id = ? AND p.archived_at IS NULL
    ORDER BY p.id ASC
  `).all(userId);

  if (!poolRows.length) return [];

  // Include the first overlapping 15-minute bucket even if the window starts mid-bucket.
  const minBucketLookbackMs = summary ? nowMs - WINDOW_DURATION_MS.weekly - BUCKET_MS : nowMs - 65 * 24 * 60 * 60 * 1000;
  const modelFilter = summary ? "model_pool = 'gemini'" : "model_pool <> 'claude'";

  return poolRows.map((poolRow) => {
    const poolId = Number(poolRow.id);
    const memberRows = db.prepare(`
      SELECT m.user_id, m.role, m.last_synced_at, m.last_device_id, u.team_alias,
             json_extract(m.last_collection, '$.usage') = 'partial' AS usage_incomplete
      FROM shared_quota_members m
      JOIN users u ON u.id = m.user_id
      WHERE m.pool_id = ?
      ORDER BY CASE m.role WHEN 'owner' THEN 0 ELSE 1 END, m.user_id ASC
    `).all(poolId);

    const deviceRows = summary ? [] : db.prepare(`
      SELECT user_id, device_id, MAX(updated_at) AS last_updated_at
      FROM shared_quota_buckets
      WHERE pool_id = ? AND model_pool <> 'claude'
      GROUP BY user_id, device_id
      ORDER BY last_updated_at DESC
    `).all(poolId);

    const deviceCountByUser = new Map<number, number>();
    const myDevices: { deviceId: string; lastUpdatedAt: string }[] = [];
    for (const d of deviceRows) {
      const uid = Number(d.user_id);
      deviceCountByUser.set(uid, (deviceCountByUser.get(uid) ?? 0) + 1);
      if (uid === userId) {
        myDevices.push({ deviceId: String(d.device_id), lastUpdatedAt: String(d.last_updated_at) });
      }
    }

    const members: PoolMemberMeta[] = memberRows.map((row) => {
      const uid = Number(row.user_id);
      return {
        userId: uid,
        label: memberLabel(uid, row.team_alias as string | null),
        role: String(row.role) as "owner" | "member",
        lastSyncedAt: row.last_synced_at ? String(row.last_synced_at) : null,
        usageIncomplete: Boolean(row.usage_incomplete),
        lastDeviceId: row.last_device_id ? String(row.last_device_id) : null,
        devicesCount: deviceCountByUser.get(uid) ?? 0,
      };
    });

    const cycleRows = db.prepare(`
      SELECT id, pool_id, model_pool, window_kind, cycle_start_ms, reset_at_ms,
             remaining_pct, used_pct, source_user_id, source_device_id, sampled_at, sampled_at_ms,
             observation_source, reset_estimated
      FROM shared_quota_cycles
      WHERE pool_id = ? AND ${modelFilter} AND superseded = 0 AND reset_at_ms > ?
      ORDER BY reset_at_ms DESC, sampled_at_ms DESC, id DESC
      LIMIT 200
    `).all(poolId, summary ? nowMs : 0);

    const cycles: StoredCycle[] = cycleRows.map((row) => ({
      id: Number(row.id),
      poolId: Number(row.pool_id),
      modelPool: String(row.model_pool) as ModelPool,
      windowKind: String(row.window_kind) as WindowKind,
      cycleStartMs: Number(row.cycle_start_ms),
      resetAtMs: Number(row.reset_at_ms),
      remainingPct: Number(row.remaining_pct),
      usedPct: Number(row.used_pct),
      sourceUserId: row.source_user_id == null ? null : Number(row.source_user_id),
      sourceDeviceId: row.source_device_id == null ? null : String(row.source_device_id),
      sampledAt: String(row.sampled_at),
      sampledAtMs: Number(row.sampled_at_ms),
      source: String(row.observation_source) as QuotaSource,
      resetEstimated: Boolean(row.reset_estimated),
    }));

    const bucketRows = db.prepare(`
      SELECT user_id, device_id, bucket_start_ms, model_pool, model,
             requests, input_tokens, cache_read_tokens, output_tokens, cost_usd, updated_at
      FROM shared_quota_buckets
      WHERE pool_id = ? AND ${modelFilter} AND bucket_start_ms >= ?
    `).all(poolId, minBucketLookbackMs);

    const buckets: StoredBucket[] = bucketRows.map((row) => ({
      userId: Number(row.user_id),
      deviceId: String(row.device_id),
      bucketStartMs: Number(row.bucket_start_ms),
      modelPool: String(row.model_pool) as ModelPool,
      model: String(row.model),
      requests: Number(row.requests),
      inputTokens: Number(row.input_tokens),
      cacheReadTokens: Number(row.cache_read_tokens),
      outputTokens: Number(row.output_tokens),
      costUsd: Number(row.cost_usd),
      updatedAt: String(row.updated_at),
    }));

    const presentPools = new Set<ModelPool>(["gemini"]);
    for (const c of cycles) if (isTrackedSharedPool(c.modelPool)) presentPools.add(c.modelPool);
    for (const b of buckets) if (isTrackedSharedPool(b.modelPool)) presentPools.add(b.modelPool);
    const orderedPools = activeSharedModelPools.filter((p) => presentPools.has(p));

    const expiresAtMs = typeof poolRow.token_expires_at === "number" ? poolRow.token_expires_at : null;
    const tokenActive = Boolean(poolRow.token_hash && expiresAtMs !== null && expiresAtMs > nowMs);

    return {
      id: poolId,
      name: String(poolRow.name),
      provider: String(poolRow.provider),
      currency: String(poolRow.currency),
      cnyRate: Number(poolRow.cny_rate),
      role: String(poolRow.role) as "owner" | "member",
      createdAt: String(poolRow.created_at),
      members,
      myToken: {
        active: tokenActive,
        collection: poolRow.last_collection ? collectionSchema.safeParse(JSON.parse(String(poolRow.last_collection))).data : undefined,
        expiresAt: expiresAtMs !== null ? new Date(expiresAtMs).toISOString() : null,
        lastSyncedAt: poolRow.last_synced_at ? String(poolRow.last_synced_at) : null,
        devices: myDevices,
      },
      modelPools: orderedPools.map((mp) => buildModelPoolView(mp, cycles, members, buckets, nowMs, !summary)),
    };
  });
}

const SHARED_QUOTA_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

export function pruneSharedQuotaHistory(nowMs = Date.now()): { bucketsDeleted: number; cyclesDeleted: number } {
  const db = getIdentityDb();
  const cutoffMs = nowMs - SHARED_QUOTA_RETENTION_MS;
  db.exec("BEGIN IMMEDIATE");
  try {
    const bucketsDeleted = Number(
      db.prepare("DELETE FROM shared_quota_buckets WHERE bucket_start_ms < ?").run(cutoffMs).changes,
    );
    const cyclesDeleted = Number(
      db.prepare("DELETE FROM shared_quota_cycles WHERE reset_at_ms < ?").run(cutoffMs).changes,
    );
    db.exec("COMMIT");
    return { bucketsDeleted, cyclesDeleted };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function readHomeSharedQuotas(userId: number, nowMs = Date.now()): HomeSharedQuotaSummary[] {
  return readPools(userId, nowMs, "summary").map((pool) => {
    const primary = pool.modelPools.find((mp) => mp.modelPool === "gemini") ?? pool.modelPools[0];
    const extract = (cycle: CycleAttribution | null) => {
      if (!cycle || cycle.isFallbackWindow || cycle.remainingPercent === null || cycle.usedPercent === null || !cycle.resetAt) {
        return null;
      }
      const mine = cycle.members.find((m) => m.userId === userId);
      return {
        remainingPercent: cycle.remainingPercent,
        usedPercent: cycle.usedPercent,
        cycleStartAt: cycle.cycleStartAt,
        resetAt: cycle.resetAt,
        sampledAt: cycle.sampledAt,
        source: cycle.source,
        resetEstimated: cycle.resetEstimated,
        mySharePercent: mine?.sharePercent ?? null,
        myAttributedQuotaPercent: mine?.attributedQuotaPercent ?? null,
        myCostUsd: mine?.costUsd ?? 0,
        isComplete: cycle.isComplete,
      };
    };
    const active5h = extract(primary?.active5h ?? null);
    const activeWeekly = extract(primary?.activeWeekly ?? null);
    const sampledAt = [primary?.active5h?.sampledAt, primary?.activeWeekly?.sampledAt]
      .filter((value): value is string => Boolean(value))
      .sort()
      .at(-1) ?? null;

    return {
      poolId: pool.id,
      poolName: pool.name,
      memberCount: pool.members.length,
      lastSyncedAt: pool.myToken.lastSyncedAt,
      tokenActive: pool.myToken.active,
      collection: pool.myToken.collection,
      myWeeklyRequests: primary?.activeWeekly?.members.find((m) => m.userId === userId)?.requests ?? 0,
      cnyRate: pool.cnyRate,
      modelPool: primary?.modelPool ?? "gemini",
      active5h,
      activeWeekly,
      sampledAt,
    };
  });
}

interface TeamGeminiUsage {
  summary: TeamGeminiSummary;
  dates: string[];
}

export function readTeamGeminiUsageByUser(start: string, end: string): Map<number, TeamGeminiUsage> {
  const startMs = Date.parse(`${start}T00:00:00+08:00`);
  const endMs = Date.parse(`${end}T00:00:00+08:00`) + 86_400_000;
  const result = new Map<number, TeamGeminiUsage>();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return result;
  const db = getIdentityDb();
  const rows = db.prepare(`
    SELECT
      user_id,
      SUM(requests) AS requests,
      SUM(total_tokens) AS tokens,
      SUM(cost_usd) AS cost_usd,
      GROUP_CONCAT(DISTINCT day_str) AS dates
    FROM (${geminiBuckets("team")})
    GROUP BY user_id
    HAVING SUM(requests) > 0 OR SUM(total_tokens) > 0 OR SUM(cost_usd) > 0
  `).all(startMs, endMs);

  for (const row of rows) {
    const dates = String(row.dates).split(",");
    result.set(Number(row.user_id), {
      summary: {
        requests: Number(row.requests ?? 0),
        tokens: Number(row.tokens ?? 0),
        costUsd: roundUsd(Number(row.cost_usd ?? 0)),
        activeDays: dates.length,
      },
      dates,
    });
  }
  return result;
}

export function readUserGeminiAnalyticsMeta(userId: number): { firstDate: string | null; hasData: boolean } {
  const db = getIdentityDb();
  const row = db.prepare(`
    SELECT MIN(date(b.bucket_start_ms / 1000, 'unixepoch', '+8 hours')) AS first_date
    FROM shared_quota_buckets b
    JOIN shared_quota_pools p ON p.id = b.pool_id
    WHERE b.user_id = ?
      AND p.archived_at IS NULL
      AND b.model_pool = 'gemini'
      AND (b.requests > 0 OR b.input_tokens > 0 OR b.cache_read_tokens > 0 OR b.output_tokens > 0)
  `).get(userId);
  const firstDate = row?.first_date == null ? null : String(row.first_date);
  return { firstDate, hasData: firstDate !== null };
}

export type GeminiAnalyticsDay = AnalyticsDay & { equivalentCostUsd: number };

export function readUserGeminiAnalyticsDays(
  userId: number,
  start: string,
  end: string,
  options?: { includeEquivalentUsd?: boolean },
): GeminiAnalyticsDay[] {
  const startMs = Date.parse(`${start}T00:00:00+08:00`);
  const endMs = Date.parse(`${end}T00:00:00+08:00`) + 86_400_000;
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return [];

  const includeCost = Boolean(options?.includeEquivalentUsd);
  const db = getIdentityDb();
  const rows = db.prepare(`
    SELECT
      day_str,
      model,
      SUM(requests) AS requests,
      SUM(input_tokens) AS input_tokens,
      SUM(cache_read_tokens) AS cache_read_tokens,
      SUM(output_tokens) AS output_tokens,
      SUM(cost_usd) AS cost_usd,
      MAX(updated_at) AS sampled_at
    FROM (${geminiBuckets("user")})
    GROUP BY day_str, model
    HAVING SUM(requests) > 0 OR SUM(input_tokens) > 0 OR SUM(cache_read_tokens) > 0 OR SUM(output_tokens) > 0
    ORDER BY day_str, model
  `).all(userId, startMs, endMs);

  const byDate = new Map<string, GeminiAnalyticsDay>();
  for (const row of rows) {
    const date = String(row.day_str);
    const requests = Number(row.requests ?? 0);
    const inputTokens = Number(row.input_tokens ?? 0);
    const cacheReadTokens = Number(row.cache_read_tokens ?? 0);
    const outputTokens = Number(row.output_tokens ?? 0);
    const totalTokens = inputTokens + cacheReadTokens + outputTokens;
    const costUsd = roundUsd(Number(row.cost_usd ?? 0));
    const scaledCost = includeCost ? Math.round(costUsd * SUB2API_MONEY_SCALE) : null;
    const currency = includeCost ? "USD" : null;
    const sampledAt = String(row.sampled_at ?? "");

    let day = byDate.get(date);
    if (!day) {
      day = {
        date,
        requests: 0,
        tokens: 0,
        actualCost: includeCost ? 0 : null,
        currency,
        sampledAt,
        modelsCurrent: true,
        modelsCheckedOn: date,
        models: [],
        equivalentCostUsd: 0,
      };
      byDate.set(date, day);
    }
    day.requests = (day.requests ?? 0) + requests;
    day.tokens = (day.tokens ?? 0) + totalTokens;
    day.equivalentCostUsd = roundUsd(day.equivalentCostUsd + costUsd);
    if (includeCost) {
      day.actualCost = (day.actualCost ?? 0) + (scaledCost ?? 0);
    }
    if (sampledAt > day.sampledAt) day.sampledAt = sampledAt;
    day.models.push({
      model: String(row.model),
      requests,
      tokens: totalTokens,
      actualCost: scaledCost,
      currency,
      inputTokens,
      outputTokens,
      cacheCreationTokens: 0,
      cacheReadTokens,
    });
  }
  return [...byDate.values()];
}

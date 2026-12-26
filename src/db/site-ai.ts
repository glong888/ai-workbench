import { getIdentityDb } from "@/db/identity";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { nowIso, todayInTimezone } from "@/lib/time";

export type SiteAiFeature = "advisor" | "extract" | "spend_review" | "news_summary" | "test" | "skill_compare";

export const USER_AI_FEATURES: readonly SiteAiFeature[] = ["advisor", "extract", "spend_review"];
export const USER_REPORTED_AI_FEATURES: readonly SiteAiFeature[] = ["advisor", "extract", "spend_review", "skill_compare"];
export const DEFAULT_DAILY_USER_LIMIT = 20;
export const SKILL_COMPARE_DAILY_LIMIT = 5;
export const ADMIN_SKILL_COMPARE_DAILY_LIMIT = 30;
export const SYSTEM_DAILY_SUMMARY_LIMIT = 150;

export interface ResolvedSiteAiConfig {
  configured: boolean;
  enabled: boolean;
  source: "db" | "env" | "none";
  baseUrl: string;
  apiKey: string;
  apiKeyHint: string;
  model: string;
  dailyUserLimit: number;
  updatedAt: string | null;
}

export interface SiteAiConfigInput {
  enabled: boolean;
  baseUrl: string;
  apiKey?: string;
  clearApiKey?: boolean;
  model: string;
  dailyUserLimit: number;
}

export function isSiteAdmin(userId: number): boolean {
  if (!Number.isSafeInteger(userId) || userId < 1) return false;
  const raw = process.env.AIW_ADMIN_USER_IDS?.trim();
  if (!raw) return userId === 1;
  const ids = raw
    .split(",")
    .map((part) => Number(part.trim()))
    .filter((id) => Number.isSafeInteger(id) && id >= 1);
  if (!ids.length) return userId === 1;
  return ids.includes(userId);
}

export function maskApiKey(secret: string): string {
  const clean = secret.trim();
  if (!clean) return "";
  if (clean.length <= 8) return "••••";
  return `${clean.slice(0, 4)}…${clean.slice(-4)}`;
}

export function normalizeSiteAiBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("AI 接口地址无效，请填写完整的 http(s):// 地址");
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("AI 接口地址只能使用 HTTPS");
  }
  if (url.protocol !== "https:" && process.env.AIW_ALLOW_PRIVATE_HOSTS !== "true") {
    throw new Error("为保护 API Key，公网 AI 接口地址必须使用 HTTPS（连接内网 HTTP 需开启 AIW_ALLOW_PRIVATE_HOSTS=true）");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("AI 接口地址不能包含账号、密码、查询参数或片段");
  }
  return url.toString().replace(/\/+$/, "");
}

function readEnvFallbackConfig(): ResolvedSiteAiConfig {
  const rawBase = process.env.AIW_SITE_AI_BASE_URL?.trim() ?? "";
  const apiKey = process.env.AIW_SITE_AI_API_KEY?.trim() ?? "";
  const model = process.env.AIW_SITE_AI_MODEL?.trim() ?? "";
  const envLimit = Number(process.env.AIW_SITE_AI_DAILY_LIMIT);
  const dailyUserLimit = Number.isInteger(envLimit) && envLimit >= 1 && envLimit <= 500
    ? envLimit
    : DEFAULT_DAILY_USER_LIMIT;

  if (!rawBase || !apiKey || !model) {
    return {
      configured: false,
      enabled: false,
      source: "none",
      baseUrl: "",
      apiKey: "",
      apiKeyHint: "",
      model: "",
      dailyUserLimit,
      updatedAt: null,
    };
  }

  let baseUrl = "";
  try {
    baseUrl = normalizeSiteAiBaseUrl(rawBase);
  } catch {
    return {
      configured: false,
      enabled: false,
      source: "none",
      baseUrl: "",
      apiKey: "",
      apiKeyHint: "",
      model: "",
      dailyUserLimit,
      updatedAt: null,
    };
  }

  return {
    configured: true,
    enabled: true,
    source: "env",
    baseUrl,
    apiKey,
    apiKeyHint: maskApiKey(apiKey),
    model,
    dailyUserLimit,
    updatedAt: null,
  };
}

export function resolveSiteAiConfig(): ResolvedSiteAiConfig {
  const row = getIdentityDb()
    .prepare("SELECT enabled, base_url, api_key_enc, api_key_hint, model, daily_user_limit, updated_at FROM site_ai_config WHERE id = 1")
    .get() as Record<string, unknown> | undefined;

  if (!row) return readEnvFallbackConfig();

  const baseUrl = String(row.base_url ?? "");
  const model = String(row.model ?? "");
  const apiKeyEnc = typeof row.api_key_enc === "string" && row.api_key_enc ? row.api_key_enc : "";
  let apiKey = "";
  if (apiKeyEnc) {
    try {
      apiKey = decryptSecret(apiKeyEnc);
    } catch {
      apiKey = "";
    }
  }
  const configured = Boolean(baseUrl && model && apiKey);
  const enabled = Boolean(Number(row.enabled)) && configured;
  const dailyUserLimit = Math.max(1, Math.min(500, Number(row.daily_user_limit) || DEFAULT_DAILY_USER_LIMIT));

  return {
    configured,
    enabled,
    source: "db",
    baseUrl,
    apiKey,
    apiKeyHint: String(row.api_key_hint ?? ""),
    model,
    dailyUserLimit,
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
  };
}

export function saveSiteAiConfig(adminUserId: number, input: SiteAiConfigInput): ResolvedSiteAiConfig {
  const db = getIdentityDb();
  const baseUrl = normalizeSiteAiBaseUrl(input.baseUrl);
  const model = input.model.trim();
  const dailyUserLimit = Math.max(1, Math.min(500, Math.round(input.dailyUserLimit)));
  const existing = db
    .prepare("SELECT api_key_enc, api_key_hint FROM site_ai_config WHERE id = 1")
    .get() as { api_key_enc?: string | null; api_key_hint?: string | null } | undefined;

  let apiKeyEnc: string | null = existing?.api_key_enc ?? null;
  let apiKeyHint = String(existing?.api_key_hint ?? "");

  if (input.clearApiKey) {
    apiKeyEnc = null;
    apiKeyHint = "";
  } else if (input.apiKey && input.apiKey.trim()) {
    const cleanKey = input.apiKey.trim();
    if (cleanKey.length > 500) throw new Error("API Key 长度过长");
    apiKeyEnc = encryptSecret(cleanKey);
    apiKeyHint = maskApiKey(cleanKey);
  }

  if (input.enabled && (!baseUrl || !model || !apiKeyEnc)) {
    throw new Error("启用站点 AI 前，请填写完整的接口地址、模型名称和 API Key");
  }

  const now = nowIso();
  db.prepare(`
    INSERT INTO site_ai_config (id, enabled, base_url, api_key_enc, api_key_hint, model, daily_user_limit, updated_at, updated_by)
    VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      enabled = excluded.enabled,
      base_url = excluded.base_url,
      api_key_enc = excluded.api_key_enc,
      api_key_hint = excluded.api_key_hint,
      model = excluded.model,
      daily_user_limit = excluded.daily_user_limit,
      updated_at = excluded.updated_at,
      updated_by = excluded.updated_by
  `).run(
    input.enabled ? 1 : 0,
    baseUrl,
    apiKeyEnc,
    apiKeyHint,
    model,
    dailyUserLimit,
    now,
    adminUserId,
  );

  return resolveSiteAiConfig();
}

export function readUserDailyAiCalls(userId: number, date = todayInTimezone()): number {
  const placeholders = USER_AI_FEATURES.map(() => "?").join(",");
  const row = getIdentityDb()
    .prepare(`SELECT COALESCE(SUM(calls), 0) AS total FROM site_ai_usage WHERE user_id = ? AND usage_date = ? AND feature IN (${placeholders})`)
    .get(userId, date, ...USER_AI_FEATURES) as { total?: number } | undefined;
  return Number(row?.total ?? 0);
}

export function readUserDailySkillCompareCalls(userId: number, date = todayInTimezone()): number {
  const row = getIdentityDb()
    .prepare("SELECT COALESCE(calls, 0) AS total FROM site_ai_usage WHERE user_id = ? AND usage_date = ? AND feature = 'skill_compare'")
    .get(userId, date) as { total?: number } | undefined;
  return Number(row?.total ?? 0);
}

/**
 * Atomically reserves one skill_compare quota slot BEFORE calling upstream LLM,
 * preventing concurrent requests from bypassing the per-user daily cap.
 */
export function reserveSkillCompareQuota(
  userId: number,
  limit = SKILL_COMPARE_DAILY_LIMIT,
  date = todayInTimezone(),
): { allowed: boolean; used: number; remaining: number } {
  const db = getIdentityDb();
  const now = nowIso();
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db
      .prepare("SELECT COALESCE(calls, 0) AS total FROM site_ai_usage WHERE user_id = ? AND usage_date = ? AND feature = 'skill_compare'")
      .get(userId, date) as { total?: number } | undefined;
    const used = Number(row?.total ?? 0);
    if (used >= limit) {
      db.exec("ROLLBACK");
      return { allowed: false, used, remaining: 0 };
    }
    db.prepare(`
      INSERT INTO site_ai_usage (user_id, usage_date, feature, calls, input_tokens, output_tokens, updated_at)
      VALUES (?, ?, 'skill_compare', 1, 0, 0, ?)
      ON CONFLICT(user_id, usage_date, feature) DO UPDATE SET
        calls = site_ai_usage.calls + 1,
        updated_at = excluded.updated_at
    `).run(userId, date, now);
    db.exec("COMMIT");
    const nextUsed = used + 1;
    return { allowed: true, used: nextUsed, remaining: Math.max(0, limit - nextUsed) };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

interface AiAttempts {
  attempts: number;
  retries: number;
  failedOperations: number;
}

export interface SiteAiTodaySummary extends AiAttempts {
  date: string;
  totalCalls: number;
  inputTokens: number;
  outputTokens: number;
  byFeature: Record<string, AiAttempts & { calls: number; inputTokens: number; outputTokens: number }>;
}

export function readTodaySiteAiSummary(date = todayInTimezone()): SiteAiTodaySummary {
  const rows = getIdentityDb()
    .prepare(`
      SELECT feature,
             SUM(attempts) AS attempts, SUM(retries) AS retries, SUM(failed_operations) AS failedOperations,
             COALESCE(SUM(calls), 0) AS calls,
             COALESCE(SUM(input_tokens), 0) AS input_tokens,
             COALESCE(SUM(output_tokens), 0) AS output_tokens
      FROM site_ai_usage
      WHERE usage_date = ?
      GROUP BY feature
    `)
    .all(date);

  const totals = { attempts: 0, retries: 0, failedOperations: 0 };
  let totalCalls = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  const byFeature: SiteAiTodaySummary["byFeature"] = {};
  for (const row of rows) {
    const c = Number(row.calls ?? 0);
    const inp = Number(row.input_tokens ?? 0);
    const out = Number(row.output_tokens ?? 0);
    totalCalls += c;
    inputTokens += inp;
    outputTokens += out;
    const attempts = Number(row.attempts);
    const retries = Number(row.retries);
    const failedOperations = Number(row.failedOperations);
    totals.attempts += attempts;
    totals.retries += retries;
    totals.failedOperations += failedOperations;
    byFeature[String(row.feature)] = { calls: c, inputTokens: inp, outputTokens: out, attempts, retries, failedOperations };
  }
  return { date, totalCalls, inputTokens, outputTokens, byFeature, ...totals };
}

export function readAllUsersTodayAiCalls(date = todayInTimezone()): Record<number, number> {
  const placeholders = USER_REPORTED_AI_FEATURES.map(() => "?").join(",");
  const rows = getIdentityDb()
    .prepare(`
      SELECT user_id, COALESCE(SUM(calls), 0) AS total
      FROM site_ai_usage
      WHERE usage_date = ? AND user_id > 0 AND feature IN (${placeholders})
      GROUP BY user_id
    `)
    .all(date, ...USER_REPORTED_AI_FEATURES) as Array<{ user_id: number; total: number }>;
  const map: Record<number, number> = {};
  for (const row of rows) {
    map[Number(row.user_id)] = Number(row.total ?? 0);
  }
  return map;
}

export function consumeSiteAiQuota(
  userId: number,
  feature: SiteAiFeature,
  limit: number,
  date = todayInTimezone(),
): { allowed: boolean; used: number; remaining: number } {
  const db = getIdentityDb();
  const isSystem = userId === 0 || feature === "news_summary";
  const now = nowIso();
  db.exec("BEGIN IMMEDIATE");
  try {
    let used: number;
    if (isSystem) {
      const row = db
        .prepare("SELECT COALESCE(calls, 0) AS total FROM site_ai_usage WHERE user_id = 0 AND usage_date = ? AND feature = ?")
        .get(date, feature) as { total?: number } | undefined;
      used = Number(row?.total ?? 0);
    } else {
      const placeholders = USER_AI_FEATURES.map(() => "?").join(",");
      const row = db
        .prepare(`SELECT COALESCE(SUM(calls), 0) AS total FROM site_ai_usage WHERE user_id = ? AND usage_date = ? AND feature IN (${placeholders})`)
        .get(userId, date, ...USER_AI_FEATURES) as { total?: number } | undefined;
      used = Number(row?.total ?? 0);
    }

    if (used >= limit) {
      db.exec("ROLLBACK");
      return { allowed: false, used, remaining: 0 };
    }

    const targetUser = isSystem ? 0 : userId;
    db.prepare(`
      INSERT INTO site_ai_usage (user_id, usage_date, feature, calls, input_tokens, output_tokens, updated_at)
      VALUES (?, ?, ?, 1, 0, 0, ?)
      ON CONFLICT(user_id, usage_date, feature) DO UPDATE SET
        calls = site_ai_usage.calls + 1,
        updated_at = excluded.updated_at
    `).run(targetUser, date, feature, now);

    db.exec("COMMIT");
    const nextUsed = used + 1;
    return { allowed: true, used: nextUsed, remaining: Math.max(0, limit - nextUsed) };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Persist completed operation metrics and any refund together on the reservation date. */
export function finishSiteAiOperation(
  userId: number,
  feature: SiteAiFeature,
  date: string,
  meter: { attempts: number; inputTokens: number; outputTokens: number },
  success: boolean,
  refund = false,
) {
  const db = getIdentityDb();
  const targetUser = feature === "news_summary" ? 0 : userId;
  const now = nowIso();
  if (feature === "test") {
    // Admin connection probes have no quota reservation.
    db.prepare("INSERT OR IGNORE INTO site_ai_usage(user_id, usage_date, feature, updated_at) VALUES (?, ?, 'test', ?)")
      .run(targetUser, date, now);
  }
  // Skill comparison dispatches two distinct requests by design.
  const retries = Math.max(0, meter.attempts - (feature === "skill_compare" ? 2 : 1));
  db.prepare(`
    UPDATE site_ai_usage SET calls = MAX(0, calls - ?),
      attempts = attempts + ?, retries = retries + ?, failed_operations = failed_operations + ?,
      input_tokens = input_tokens + ?, output_tokens = output_tokens + ?, updated_at = ?
    WHERE user_id = ? AND usage_date = ? AND feature = ?
  `).run(Number(refund), meter.attempts, retries, Number(!success),
    meter.inputTokens, meter.outputTokens, now, targetUser, date, feature);
}

type CacheFeature = SiteAiFeature | "modeldial";

export function readSiteAiCache<T>(feature: CacheFeature, cacheKey: string, nowMs = Date.now()): { data: T; model: string; createdAt: string } | null {
  const row = getIdentityDb()
    .prepare("SELECT payload_json, model, created_at FROM site_ai_cache WHERE feature = ? AND cache_key = ? AND expires_at_ms > ?")
    .get(feature, cacheKey, nowMs) as { payload_json?: string; model?: string; created_at?: string } | undefined;
  if (!row?.payload_json) return null;
  try {
    return {
      data: JSON.parse(row.payload_json) as T,
      model: String(row.model ?? ""),
      createdAt: String(row.created_at ?? ""),
    };
  } catch {
    return null;
  }
}

export function writeSiteAiCache(
  feature: CacheFeature,
  cacheKey: string,
  payload: unknown,
  model: string,
  ttlMs: number,
  nowMs = Date.now(),
): void {
  const expiresAtMs = nowMs + Math.max(60_000, ttlMs);
  getIdentityDb().prepare(`
    INSERT INTO site_ai_cache (feature, cache_key, payload_json, model, created_at, expires_at_ms)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(feature, cache_key) DO UPDATE SET
      payload_json = excluded.payload_json,
      model = excluded.model,
      created_at = excluded.created_at,
      expires_at_ms = excluded.expires_at_ms
  `).run(feature, cacheKey, JSON.stringify(payload), model, new Date(nowMs).toISOString(), expiresAtMs);
}

export function pruneSiteAiCache(nowMs = Date.now()): void {
  getIdentityDb().prepare("DELETE FROM site_ai_cache WHERE expires_at_ms <= ?").run(nowMs);
}

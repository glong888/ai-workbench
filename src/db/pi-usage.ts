import type { DatabaseSync } from "node:sqlite";
import { getIdentityDb } from "@/db/identity";
import type { PiReplaceWindow, PiUsageRow } from "@/lib/pi-connector";
import { SUB2API_MONEY_SCALE } from "@/lib/sub2api";
import { dateInTimezone } from "@/lib/time";
import { ANALYTICS_TIMEZONE, shiftUsageDate, type AnalyticsDay } from "@/lib/usage-analytics";
import { isCalendarDate } from "@/lib/validation";

export interface PiAnalyticsMeta {
  firstDate: string | null;
  hasData: boolean;
  estimatedCost30dUsd: number | null;
}

export interface TeamPiUsage {
  requests: number;
  tokens: number;
  costUsd: number | null;
  costIncomplete?: boolean;
  dates: string[];
}

export type OverviewPiDay = AnalyticsDay & { estimatedCostUsd?: number | null };

export function upsertPiUsageRows(
  db: DatabaseSync,
  userId: number,
  deviceId: string,
  rows: PiUsageRow[],
  sampledAt: string,
  nowMs: number,
  replaceWindow?: PiReplaceWindow,
): number {
  if (!rows.length && !replaceWindow) return 0;
  const today = dateInTimezone(new Date(nowMs), ANALYTICS_TIMEZONE);
  const minDate = shiftUsageDate(today, -31);
  const maxDate = today;

  let stored = 0;
  let effectiveStart: string | null = null;
  let effectiveEnd: string | null = null;
  if (replaceWindow && isCalendarDate(replaceWindow.startDate) && isCalendarDate(replaceWindow.endDate)) {
    effectiveStart = replaceWindow.startDate < minDate ? minDate : replaceWindow.startDate;
    effectiveEnd = replaceWindow.endDate > maxDate ? maxDate : replaceWindow.endDate;
    if (effectiveStart <= effectiveEnd) {
      const latestUsage = db.prepare(`
        SELECT MAX(updated_at) AS latest_ts
        FROM pi_usage_daily
        WHERE user_id = ?
          AND device_id = ?
          AND usage_date BETWEEN ? AND ?
      `).get(userId, deviceId, effectiveStart, effectiveEnd) as { latest_ts?: string | null } | undefined;
      const latestWatermark = db.prepare(`
        SELECT MAX(replaced_at) AS latest_ts
        FROM pi_usage_watermarks
        WHERE user_id = ?
          AND device_id = ?
          AND usage_date BETWEEN ? AND ?
      `).get(userId, deviceId, effectiveStart, effectiveEnd) as { latest_ts?: string | null } | undefined;
      const usageTs = typeof latestUsage?.latest_ts === "string" ? latestUsage.latest_ts : null;
      const wmTs = typeof latestWatermark?.latest_ts === "string" ? latestWatermark.latest_ts : null;
      const latestTs = usageTs && wmTs ? (usageTs > wmTs ? usageTs : wmTs) : (usageTs ?? wmTs);
      if (latestTs && sampledAt <= latestTs) {
        // Stale out-of-order full-window snapshot: do not wipe newer rows or resurrect cleared ones.
        return 0;
      }
      const deleted = db.prepare(`
        DELETE FROM pi_usage_daily
        WHERE user_id = ?
          AND device_id = ?
          AND usage_date BETWEEN ? AND ?
      `).run(userId, deviceId, effectiveStart, effectiveEnd);
      stored += Number(deleted.changes ?? 0);

      const wmStmt = db.prepare(`
        INSERT INTO pi_usage_watermarks (user_id, device_id, usage_date, replaced_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(user_id, device_id, usage_date)
        DO UPDATE SET replaced_at = excluded.replaced_at
        WHERE excluded.replaced_at > pi_usage_watermarks.replaced_at
      `);
      for (let d = effectiveStart; d <= effectiveEnd; d = shiftUsageDate(d, 1)) {
        const wmResult = wmStmt.run(userId, deviceId, d, sampledAt);
        stored += Number(wmResult.changes ?? 0);
      }
    } else {
      // Entire declared window falls outside acceptable [minDate, today] bounds.
      return 0;
    }
  }

  if (!rows.length) return stored;

  const wmCheckStmt = replaceWindow
    ? null
    : db.prepare(`
        SELECT replaced_at
        FROM pi_usage_watermarks
        WHERE user_id = ? AND device_id = ? AND usage_date = ?
      `);

  const stmt = db.prepare(`
    INSERT INTO pi_usage_daily (
      user_id, device_id, usage_date, provider, model,
      requests, uncached_input_tokens, cached_input_tokens,
      cache_write_tokens, output_tokens, total_tokens, estimated_cost_usd, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, device_id, usage_date, provider, model)
    DO UPDATE SET
      requests = excluded.requests,
      uncached_input_tokens = excluded.uncached_input_tokens,
      cached_input_tokens = excluded.cached_input_tokens,
      cache_write_tokens = excluded.cache_write_tokens,
      output_tokens = excluded.output_tokens,
      total_tokens = excluded.total_tokens,
      estimated_cost_usd = excluded.estimated_cost_usd,
      updated_at = excluded.updated_at
    WHERE excluded.updated_at > pi_usage_daily.updated_at
  `);

  for (const row of rows) {
    if (!isCalendarDate(row.date) || row.date < minDate || row.date > maxDate) continue;
    if (effectiveStart && effectiveEnd && (row.date < effectiveStart || row.date > effectiveEnd)) continue;
    if (row.requests <= 0 && row.totalTokens <= 0) continue;
    if (wmCheckStmt) {
      const wm = wmCheckStmt.get(userId, deviceId, row.date) as { replaced_at?: string | null } | undefined;
      if (typeof wm?.replaced_at === "string" && wm.replaced_at >= sampledAt) continue;
    }
    const provider = row.provider.trim().toLowerCase() || "unknown";
    const totalTokens = Math.max(
      row.totalTokens,
      row.uncachedInputTokens + row.cachedInputTokens + row.cacheWriteTokens + row.outputTokens,
    );
    const result = stmt.run(
      userId,
      deviceId,
      row.date,
      provider,
      row.model,
      row.requests,
      row.uncachedInputTokens,
      row.cachedInputTokens,
      row.cacheWriteTokens,
      row.outputTokens,
      totalTokens,
      row.estimatedCostUsd ?? null,
      sampledAt,
    );
    if (result.changes) stored++;
  }
  return stored;
}

export function readUserPiAnalyticsMeta(userId: number, now: Date = new Date()): PiAnalyticsMeta {
  const db = getIdentityDb();
  const today = dateInTimezone(now, ANALYTICS_TIMEZONE);
  const firstRow = db.prepare(`
    SELECT MIN(usage_date) AS first_date
    FROM pi_usage_daily
    WHERE user_id = ?
      AND usage_date <= ?
      AND (requests > 0 OR total_tokens > 0)
  `).get(userId, today);
  const costRow = db.prepare(`
    SELECT SUM(estimated_cost_usd) AS cost_usd
    FROM pi_usage_daily
    WHERE user_id = ?
      AND usage_date BETWEEN ? AND ?
      AND estimated_cost_usd IS NOT NULL
  `).get(userId, shiftUsageDate(today, -30), today);
  const firstDate = firstRow?.first_date == null ? null : String(firstRow.first_date);
  const cost = costRow?.cost_usd == null ? null : Number(costRow.cost_usd);
  return {
    firstDate,
    hasData: firstDate !== null,
    estimatedCost30dUsd: cost !== null && Number.isFinite(cost) ? Math.round(cost * 1_000_000) / 1_000_000 : null,
  };
}

/**
 * 回填快照展示用的聚合行。
 */
export function readPiSnapshotRows(userId: number, windowDays = 31, now: Date = new Date()): PiUsageRow[] {
  const db = getIdentityDb();
  const today = dateInTimezone(now, ANALYTICS_TIMEZONE);
  const start = shiftUsageDate(today, -(windowDays - 1));
  const rows = db.prepare(`
    SELECT usage_date, provider, model,
      SUM(requests) AS requests,
      SUM(uncached_input_tokens) AS uncached_input_tokens,
      SUM(cached_input_tokens) AS cached_input_tokens,
      SUM(cache_write_tokens) AS cache_write_tokens,
      SUM(output_tokens) AS output_tokens,
      SUM(total_tokens) AS total_tokens,
      SUM(estimated_cost_usd) AS estimated_cost_usd
    FROM pi_usage_daily
    WHERE user_id = ?
      AND usage_date BETWEEN ? AND ?
    GROUP BY usage_date, provider, model, estimated_cost_usd IS NULL
    ORDER BY usage_date ASC, provider ASC, model ASC
  `).all(userId, start, today);

  return rows.map((row) => ({
    date: String(row.usage_date),
    provider: String(row.provider),
    model: String(row.model),
    requests: Number(row.requests ?? 0),
    uncachedInputTokens: Number(row.uncached_input_tokens ?? 0),
    cachedInputTokens: Number(row.cached_input_tokens ?? 0),
    cacheWriteTokens: Number(row.cache_write_tokens ?? 0),
    outputTokens: Number(row.output_tokens ?? 0),
    totalTokens: Number(row.total_tokens ?? 0),
    estimatedCostUsd: row.estimated_cost_usd == null
      ? null
      : Math.round(Number(row.estimated_cost_usd) * 1_000_000) / 1_000_000,
  }));
}

export function readUserPiAnalyticsDays(userId: number, start: string, end: string): OverviewPiDay[] {
  const db = getIdentityDb();
  const rows = db.prepare(`
    SELECT usage_date, model,
      SUM(requests) AS requests,
      SUM(uncached_input_tokens) AS uncached_input_tokens,
      SUM(cached_input_tokens) AS cached_input_tokens,
      SUM(cache_write_tokens) AS cache_write_tokens,
      SUM(output_tokens) AS output_tokens,
      SUM(total_tokens) AS total_tokens,
      SUM(estimated_cost_usd) AS estimated_cost_usd,
      COUNT(*) > COUNT(estimated_cost_usd) AS incomplete,
      MAX(updated_at) AS updated_at
    FROM pi_usage_daily
    WHERE user_id = ?
      AND usage_date BETWEEN ? AND ?
    GROUP BY usage_date, model
    ORDER BY usage_date ASC, total_tokens DESC, model ASC
  `).all(userId, start, end);

  const byDate = new Map<string, OverviewPiDay>();
  for (const row of rows) {
    const date = String(row.usage_date);
    const model = String(row.model);
    const requests = Number(row.requests ?? 0);
    const uncached = Number(row.uncached_input_tokens ?? 0);
    const cached = Number(row.cached_input_tokens ?? 0);
    const cacheWrite = Number(row.cache_write_tokens ?? 0);
    const output = Number(row.output_tokens ?? 0);
    const total = Number(row.total_tokens ?? 0);
    const costUsd = row.estimated_cost_usd == null ? null : Number(row.estimated_cost_usd);
    const costScaled = costUsd == null ? null : Math.round(costUsd * SUB2API_MONEY_SCALE);
    const sampledAt = String(row.updated_at);
    if (requests <= 0 && total <= 0) continue;

    let day = byDate.get(date);
    if (!day) {
      day = {
        date,
        currency: null,
        requests: 0,
        tokens: 0,
        actualCost: null,
        estimatedCostUsd: null,
        sampledAt,
        modelsCurrent: true,
        modelsCheckedOn: date,
        models: [],
      };
      byDate.set(date, day);
    }

    if (row.incomplete) day.costIncomplete = true;
    day.requests = (day.requests ?? 0) + requests;
    day.tokens = (day.tokens ?? 0) + total;
    if (costScaled !== null && costUsd !== null) {
      day.currency = "USD";
      day.actualCost = (day.actualCost ?? 0) + costScaled;
      day.estimatedCostUsd = Math.round(((day.estimatedCostUsd ?? 0) + costUsd) * 1_000_000) / 1_000_000;
    }
    if (sampledAt > day.sampledAt) day.sampledAt = sampledAt;
    day.models.push({
      model,
      ...(row.incomplete ? { costIncomplete: true } : {}),
      currency: costScaled !== null ? "USD" : null,
      requests,
      tokens: total,
      actualCost: costScaled,
      inputTokens: uncached + cached + cacheWrite,
      outputTokens: output,
      cacheCreationTokens: cacheWrite > 0 ? cacheWrite : null,
      cacheReadTokens: cached,
    });
  }

  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export function readTeamPiUsageByUser(start: string, end: string): Map<number, TeamPiUsage> {
  const db = getIdentityDb();
  const rows = db.prepare(`
    SELECT p.user_id, p.usage_date,
      SUM(p.requests) AS requests,
      SUM(p.total_tokens) AS total_tokens,
      SUM(p.estimated_cost_usd) AS cost_usd,
      COUNT(*) > COUNT(p.estimated_cost_usd) AS incomplete
    FROM pi_usage_daily p
    JOIN users u ON u.id = p.user_id
    WHERE u.disabled_at IS NULL
      AND p.usage_date BETWEEN ? AND ?
    GROUP BY p.user_id, p.usage_date
  `).all(start, end);

  const byUser = new Map<number, TeamPiUsage>();
  for (const row of rows) {
    const userId = Number(row.user_id);
    const requests = Number(row.requests ?? 0);
    const tokens = Number(row.total_tokens ?? 0);
    const costUsd = row.cost_usd == null ? null : Number(row.cost_usd);
    if (requests <= 0 && tokens <= 0) continue;
    const entry: TeamPiUsage = byUser.get(userId) ?? { requests: 0, tokens: 0, costUsd: null, dates: [] };
    entry.requests += requests;
    entry.tokens += tokens;
    if (row.incomplete) entry.costIncomplete = true;
    if (costUsd !== null) entry.costUsd = Math.round(((entry.costUsd ?? 0) + costUsd) * 1_000_000) / 1_000_000;
    entry.dates.push(String(row.usage_date));
    byUser.set(userId, entry);
  }
  return byUser;
}
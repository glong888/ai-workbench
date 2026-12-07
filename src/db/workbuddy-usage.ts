import type { DatabaseSync } from "node:sqlite";
import { getIdentityDb } from "@/db/identity";
import type { WorkbuddyUsageRow } from "@/lib/workbuddy-connector";
import { dateInTimezone } from "@/lib/time";
import { ANALYTICS_TIMEZONE, shiftUsageDate, type AnalyticsDay } from "@/lib/usage-analytics";

export interface WorkbuddyAnalyticsMeta {
  firstDate: string | null;
  hasData: boolean;
  credits30d: number | null;
}

export interface TeamWorkbuddyUsage {
  requests: number;
  tokens: number;
  dates: string[];
}

export function upsertWorkbuddyUsageRows(
  db: DatabaseSync,
  userId: number,
  deviceId: string,
  rows: WorkbuddyUsageRow[],
  sampledAt: string,
  nowMs: number,
): number {
  if (!rows.length) return 0;
  const today = dateInTimezone(new Date(nowMs), ANALYTICS_TIMEZONE);
  const minDate = shiftUsageDate(today, -31);
  const maxDate = shiftUsageDate(today, 1);

  const stmt = db.prepare(`
    INSERT INTO workbuddy_usage_daily (
      user_id, device_id, usage_date, model,
      requests, input_tokens, cached_input_tokens,
      output_tokens, reasoning_output_tokens, total_tokens, credits, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, device_id, usage_date, model)
    DO UPDATE SET
      requests = excluded.requests,
      input_tokens = excluded.input_tokens,
      cached_input_tokens = excluded.cached_input_tokens,
      output_tokens = excluded.output_tokens,
      reasoning_output_tokens = excluded.reasoning_output_tokens,
      total_tokens = excluded.total_tokens,
      credits = excluded.credits,
      updated_at = excluded.updated_at
    WHERE excluded.updated_at >= workbuddy_usage_daily.updated_at
  `);

  let stored = 0;
  for (const row of rows) {
    if (row.date < minDate || row.date > maxDate) continue;
    if (row.requests <= 0 && row.totalTokens <= 0) continue;
    const totalTokens = Math.max(row.totalTokens, row.inputTokens + row.outputTokens);
    const result = stmt.run(
      userId,
      deviceId,
      row.date,
      row.model,
      row.requests,
      row.inputTokens,
      row.cachedInputTokens,
      row.outputTokens,
      row.reasoningOutputTokens,
      totalTokens,
      row.credits ?? null,
      sampledAt,
    );
    if (result.changes) stored++;
  }
  return stored;
}

export function readUserWorkbuddyAnalyticsMeta(userId: number): WorkbuddyAnalyticsMeta {
  const db = getIdentityDb();
  const firstRow = db.prepare(`
    SELECT MIN(usage_date) AS first_date
    FROM workbuddy_usage_daily
    WHERE user_id = ?
      AND (requests > 0 OR total_tokens > 0)
  `).get(userId);
  const creditsRow = db.prepare(`
    SELECT SUM(COALESCE(credits, 0)) AS credits
    FROM workbuddy_usage_daily
    WHERE user_id = ?
      AND usage_date >= ?
      AND (requests > 0 OR total_tokens > 0)
  `).get(userId, shiftUsageDate(dateInTimezone(new Date(), ANALYTICS_TIMEZONE), -30));
  const firstDate = firstRow?.first_date == null ? null : String(firstRow.first_date);
  const credits = creditsRow?.credits == null ? null : Number(creditsRow.credits);
  return {
    firstDate,
    hasData: firstDate !== null,
    credits30d: credits !== null && Number.isFinite(credits) ? credits : null,
  };
}

/**
 * 回填快照展示用的聚合行。
 * 按 (usage_date, model) 跨设备聚合，确保多台电脑同时上报时不出现重复行。
 */
export function readWorkbuddySnapshotRows(userId: number, windowDays = 31, limit = 400): WorkbuddyUsageRow[] {
  const db = getIdentityDb();
  const since = shiftUsageDate(dateInTimezone(new Date(), ANALYTICS_TIMEZONE), -(windowDays - 1));
  const rows = db.prepare(`
    SELECT
      usage_date,
      model,
      SUM(requests) AS requests,
      SUM(input_tokens) AS input_tokens,
      SUM(cached_input_tokens) AS cached_input_tokens,
      SUM(output_tokens) AS output_tokens,
      SUM(reasoning_output_tokens) AS reasoning_output_tokens,
      SUM(total_tokens) AS total_tokens,
      CASE WHEN COUNT(credits) > 0 THEN SUM(COALESCE(credits, 0)) ELSE NULL END AS credits
    FROM workbuddy_usage_daily
    WHERE user_id = ?
      AND usage_date >= ?
    GROUP BY usage_date, model
    HAVING SUM(requests) > 0 OR SUM(total_tokens) > 0
    ORDER BY usage_date DESC, total_tokens DESC
    LIMIT ?
  `).all(userId, since, limit);

  return rows.map((row) => ({
    date: String(row.usage_date),
    model: String(row.model),
    requests: Number(row.requests ?? 0),
    inputTokens: Number(row.input_tokens ?? 0),
    cachedInputTokens: Number(row.cached_input_tokens ?? 0),
    outputTokens: Number(row.output_tokens ?? 0),
    reasoningOutputTokens: Number(row.reasoning_output_tokens ?? 0),
    totalTokens: Number(row.total_tokens ?? 0),
    credits: row.credits == null ? null : Number(Number(row.credits).toFixed(4)),
  }));
}

export function readUserWorkbuddyAnalyticsDays(userId: number, start: string, end: string): AnalyticsDay[] {
  if (!start || !end || end < start) return [];
  const db = getIdentityDb();
  const rows = db.prepare(`
    SELECT
      usage_date,
      model,
      SUM(requests) AS requests,
      SUM(input_tokens) AS input_tokens,
      SUM(cached_input_tokens) AS cached_input_tokens,
      SUM(output_tokens) AS output_tokens,
      SUM(total_tokens) AS total_tokens,
      MAX(updated_at) AS sampled_at
    FROM workbuddy_usage_daily
    WHERE user_id = ?
      AND usage_date >= ?
      AND usage_date <= ?
    GROUP BY usage_date, model
    HAVING SUM(requests) > 0 OR SUM(total_tokens) > 0
    ORDER BY usage_date, model
  `).all(userId, start, end);

  const byDate = new Map<string, AnalyticsDay>();
  for (const row of rows) {
    const date = String(row.usage_date);
    const requests = Number(row.requests ?? 0);
    const rawInput = Number(row.input_tokens ?? 0);
    const cachedInput = Number(row.cached_input_tokens ?? 0);
    const outputTokens = Number(row.output_tokens ?? 0);
    const tokens = Number(row.total_tokens ?? 0);
    const sampledAt = String(row.sampled_at);

    let day = byDate.get(date);
    if (!day) {
      day = {
        date,
        requests: 0,
        tokens: 0,
        actualCost: null,
        currency: null,
        sampledAt,
        modelsCurrent: true,
        modelsCheckedOn: date,
        models: [],
      };
      byDate.set(date, day);
    }
    day.requests = (day.requests ?? 0) + requests;
    day.tokens = (day.tokens ?? 0) + tokens;
    if (sampledAt > day.sampledAt) day.sampledAt = sampledAt;
    day.models.push({
      model: String(row.model),
      requests,
      tokens,
      actualCost: null,
      currency: null,
      inputTokens: Math.max(0, rawInput - cachedInput),
      outputTokens,
      cacheCreationTokens: 0,
      cacheReadTokens: cachedInput,
    });
  }

  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export function readTeamWorkbuddyUsageByUser(start: string, end: string): Map<number, TeamWorkbuddyUsage> {
  const result = new Map<number, TeamWorkbuddyUsage>();
  if (!start || !end || end < start) return result;
  const db = getIdentityDb();
  const rows = db.prepare(`
    SELECT
      w.user_id,
      SUM(w.requests) AS requests,
      SUM(w.total_tokens) AS tokens,
      GROUP_CONCAT(DISTINCT w.usage_date) AS dates
    FROM workbuddy_usage_daily w
    JOIN users u ON u.id = w.user_id
    WHERE u.disabled_at IS NULL
      AND w.usage_date >= ?
      AND w.usage_date <= ?
    GROUP BY w.user_id
    HAVING SUM(w.requests) > 0 OR SUM(w.total_tokens) > 0
  `).all(start, end);

  for (const row of rows) {
    const userId = Number(row.user_id);
    const dates = row.dates ? String(row.dates).split(",").filter(Boolean) : [];
    result.set(userId, {
      requests: Number(row.requests ?? 0),
      tokens: Number(row.tokens ?? 0),
      dates,
    });
  }
  return result;
}

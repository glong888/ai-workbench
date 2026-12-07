import type { DatabaseSync } from "node:sqlite";
import { getIdentityDb } from "@/db/identity";
import type { CodexUsageRow } from "@/lib/codex-connector";
import { dateInTimezone } from "@/lib/time";
import { ANALYTICS_TIMEZONE, shiftUsageDate, type AnalyticsDay } from "@/lib/usage-analytics";

export interface TeamCodexUsage {
  requests: number;
  tokens: number;
  dates: string[];
}

export function upsertCodexUsageRows(
  db: DatabaseSync,
  userId: number,
  deviceId: string,
  rows: CodexUsageRow[],
  sampledAt: string,
  nowMs: number,
): number {
  if (!rows.length) return 0;
  const today = dateInTimezone(new Date(nowMs), ANALYTICS_TIMEZONE);
  const minDate = shiftUsageDate(today, -31);
  const maxDate = shiftUsageDate(today, 1);

  const stmt = db.prepare(`
    INSERT INTO codex_usage_daily (
      user_id, device_id, usage_date, model,
      requests, input_tokens, cached_input_tokens,
      output_tokens, reasoning_output_tokens, total_tokens, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, device_id, usage_date, model)
    DO UPDATE SET
      requests = excluded.requests,
      input_tokens = excluded.input_tokens,
      cached_input_tokens = excluded.cached_input_tokens,
      output_tokens = excluded.output_tokens,
      reasoning_output_tokens = excluded.reasoning_output_tokens,
      total_tokens = excluded.total_tokens,
      updated_at = excluded.updated_at
    WHERE excluded.updated_at >= codex_usage_daily.updated_at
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
      sampledAt,
    );
    if (result.changes) stored++;
  }
  return stored;
}

export function readUserCodexAnalyticsMeta(userId: number): { firstDate: string | null; hasData: boolean } {
  const db = getIdentityDb();
  const row = db.prepare(`
    SELECT MIN(usage_date) AS first_date
    FROM codex_usage_daily
    WHERE user_id = ?
      AND (requests > 0 OR total_tokens > 0)
  `).get(userId);
  const firstDate = row?.first_date == null ? null : String(row.first_date);
  return { firstDate, hasData: firstDate !== null };
}

export function readUserCodexAnalyticsDays(userId: number, start: string, end: string): AnalyticsDay[] {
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
    FROM codex_usage_daily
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
    const nonCachedInput = Math.max(0, rawInput - cachedInput);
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
      inputTokens: nonCachedInput,
      outputTokens,
      cacheCreationTokens: 0,
      cacheReadTokens: cachedInput,
    });
  }

  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export function readTeamCodexUsageByUser(start: string, end: string): Map<number, TeamCodexUsage> {
  const result = new Map<number, TeamCodexUsage>();
  if (!start || !end || end < start) return result;
  const db = getIdentityDb();
  const rows = db.prepare(`
    SELECT
      c.user_id,
      SUM(c.requests) AS requests,
      SUM(c.total_tokens) AS tokens,
      GROUP_CONCAT(DISTINCT c.usage_date) AS dates
    FROM codex_usage_daily c
    JOIN users u ON u.id = c.user_id
    WHERE u.disabled_at IS NULL
      AND c.usage_date >= ?
      AND c.usage_date <= ?
    GROUP BY c.user_id
    HAVING SUM(c.requests) > 0 OR SUM(c.total_tokens) > 0
  `).all(start, end);

  for (const row of rows) {
    const dates = row.dates ? String(row.dates).split(",") : [];
    result.set(Number(row.user_id), {
      requests: Number(row.requests ?? 0),
      tokens: Number(row.tokens ?? 0),
      dates,
    });
  }
  return result;
}

import type { DatabaseSync } from "node:sqlite";
import { getIdentityDb } from "@/db/identity";
import type { DshUsageRow } from "@/lib/dsh-connector";
import { SUB2API_MONEY_SCALE } from "@/lib/sub2api";
import { dateInTimezone } from "@/lib/time";
import { ANALYTICS_TIMEZONE, shiftUsageDate, type AnalyticsDay } from "@/lib/usage-analytics";

export interface DshAnalyticsMeta {
  firstDate: string | null;
  hasData: boolean;
  estimatedCost30dCny: number | null;
}

export interface TeamDshUsage {
  requests: number;
  tokens: number;
  costCny: number;
  dates: string[];
}

export type OverviewDshDay = AnalyticsDay & { estimatedCostCny?: number };

export function upsertDshUsageRows(
  db: DatabaseSync,
  userId: number,
  deviceId: string,
  rows: DshUsageRow[],
  sampledAt: string,
  nowMs: number,
): number {
  if (!rows.length) return 0;
  const today = dateInTimezone(new Date(nowMs), ANALYTICS_TIMEZONE);
  const minDate = shiftUsageDate(today, -31);
  const maxDate = shiftUsageDate(today, 1);

  const stmt = db.prepare(`
    INSERT INTO dsh_usage_daily (
      user_id, device_id, usage_date, provider, model,
      requests, uncached_input_tokens, cached_input_tokens,
      cache_write_tokens, output_tokens, total_tokens, estimated_cost_cny, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, device_id, usage_date, provider, model)
    DO UPDATE SET
      requests = excluded.requests,
      uncached_input_tokens = excluded.uncached_input_tokens,
      cached_input_tokens = excluded.cached_input_tokens,
      cache_write_tokens = excluded.cache_write_tokens,
      output_tokens = excluded.output_tokens,
      total_tokens = excluded.total_tokens,
      estimated_cost_cny = excluded.estimated_cost_cny,
      updated_at = excluded.updated_at
    WHERE excluded.updated_at > dsh_usage_daily.updated_at
  `);

  let stored = 0;
  for (const row of rows) {
    if (row.date < minDate || row.date > maxDate) continue;
    if (row.requests <= 0 && row.totalTokens <= 0) continue;
    const provider = row.provider.trim().toLowerCase() || "deepseek-official";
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
      row.estimatedCostCny ?? null,
      sampledAt,
    );
    if (result.changes) stored++;
  }
  return stored;
}

export function readUserDshAnalyticsMeta(userId: number): DshAnalyticsMeta {
  const db = getIdentityDb();
  const firstRow = db.prepare(`
    SELECT MIN(usage_date) AS first_date
    FROM dsh_usage_daily
    WHERE user_id = ?
      AND (requests > 0 OR total_tokens > 0)
  `).get(userId);
  const costRow = db.prepare(`
    SELECT SUM(estimated_cost_cny) AS cost_cny
    FROM dsh_usage_daily
    WHERE user_id = ?
      AND usage_date >= ?
      AND estimated_cost_cny IS NOT NULL
  `).get(userId, shiftUsageDate(dateInTimezone(new Date(), ANALYTICS_TIMEZONE), -30));
  const firstDate = firstRow?.first_date == null ? null : String(firstRow.first_date);
  const cost = costRow?.cost_cny == null ? null : Number(costRow.cost_cny);
  return {
    firstDate,
    hasData: firstDate !== null,
    estimatedCost30dCny: cost !== null && Number.isFinite(cost) ? Math.round(cost * 1_000_000) / 1_000_000 : null,
  };
}

/**
 * 回填快照展示用的聚合行。
 */
export function readDshSnapshotRows(userId: number, windowDays = 31): DshUsageRow[] {
  const db = getIdentityDb();
  const today = dateInTimezone(new Date(), ANALYTICS_TIMEZONE);
  const start = shiftUsageDate(today, -(windowDays - 1));
  const rows = db.prepare(`
    SELECT usage_date, provider, model,
      SUM(requests) AS requests,
      SUM(uncached_input_tokens) AS uncached_input_tokens,
      SUM(cached_input_tokens) AS cached_input_tokens,
      SUM(cache_write_tokens) AS cache_write_tokens,
      SUM(output_tokens) AS output_tokens,
      SUM(total_tokens) AS total_tokens,
      SUM(estimated_cost_cny) AS estimated_cost_cny
    FROM dsh_usage_daily
    WHERE user_id = ?
      AND usage_date >= ?
    GROUP BY usage_date, provider, model
    ORDER BY usage_date ASC, provider ASC, model ASC
  `).all(userId, start);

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
    estimatedCostCny: row.estimated_cost_cny == null
      ? null
      : Math.round(Number(row.estimated_cost_cny) * 1_000_000) / 1_000_000,
  }));
}

export function readUserDshAnalyticsDays(userId: number, start: string, end: string): OverviewDshDay[] {
  const db = getIdentityDb();
  const rows = db.prepare(`
    SELECT usage_date, model,
      SUM(requests) AS requests,
      SUM(uncached_input_tokens) AS uncached_input_tokens,
      SUM(cached_input_tokens) AS cached_input_tokens,
      SUM(cache_write_tokens) AS cache_write_tokens,
      SUM(output_tokens) AS output_tokens,
      SUM(total_tokens) AS total_tokens,
      SUM(estimated_cost_cny) AS estimated_cost_cny,
      MAX(updated_at) AS updated_at
    FROM dsh_usage_daily
    WHERE user_id = ?
      AND usage_date BETWEEN ? AND ?
    GROUP BY usage_date, model
    ORDER BY usage_date ASC, total_tokens DESC, model ASC
  `).all(userId, start, end);

  const byDate = new Map<string, OverviewDshDay>();
  for (const row of rows) {
    const date = String(row.usage_date);
    const model = String(row.model);
    const requests = Number(row.requests ?? 0);
    const uncached = Number(row.uncached_input_tokens ?? 0);
    const cached = Number(row.cached_input_tokens ?? 0);
    const cacheWrite = Number(row.cache_write_tokens ?? 0);
    const output = Number(row.output_tokens ?? 0);
    const total = Number(row.total_tokens ?? 0);
    const costCny = row.estimated_cost_cny == null ? null : Number(row.estimated_cost_cny);
    const costScaled = costCny == null ? null : Math.round(costCny * SUB2API_MONEY_SCALE);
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
        estimatedCostCny: 0,
        sampledAt,
        modelsCurrent: true,
        modelsCheckedOn: date,
        models: [],
      };
      byDate.set(date, day);
    }

    day.requests = (day.requests ?? 0) + requests;
    day.tokens = (day.tokens ?? 0) + total;
    if (costScaled !== null && costCny !== null) {
      day.currency = "CNY";
      day.actualCost = (day.actualCost ?? 0) + costScaled;
      day.estimatedCostCny = Math.round(((day.estimatedCostCny ?? 0) + costCny) * 1_000_000) / 1_000_000;
    }
    if (sampledAt > day.sampledAt) day.sampledAt = sampledAt;
    day.models.push({
      model,
      currency: costScaled !== null ? "CNY" : null,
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

export function readTeamDshUsageByUser(start: string, end: string): Map<number, TeamDshUsage> {
  const db = getIdentityDb();
  const rows = db.prepare(`
    SELECT d.user_id, d.usage_date,
      SUM(d.requests) AS requests,
      SUM(d.total_tokens) AS total_tokens,
      SUM(COALESCE(d.estimated_cost_cny, 0)) AS cost_cny
    FROM dsh_usage_daily d
    JOIN users u ON u.id = d.user_id
    WHERE u.disabled_at IS NULL
      AND d.usage_date BETWEEN ? AND ?
    GROUP BY d.user_id, d.usage_date
  `).all(start, end);

  const byUser = new Map<number, TeamDshUsage>();
  for (const row of rows) {
    const userId = Number(row.user_id);
    const requests = Number(row.requests ?? 0);
    const tokens = Number(row.total_tokens ?? 0);
    const costCny = Number(row.cost_cny ?? 0);
    if (requests <= 0 && tokens <= 0) continue;
    const entry = byUser.get(userId) ?? { requests: 0, tokens: 0, costCny: 0, dates: [] };
    entry.requests += requests;
    entry.tokens += tokens;
    entry.costCny = Math.round((entry.costCny + costCny) * 1_000_000) / 1_000_000;
    entry.dates.push(String(row.usage_date));
    byUser.set(userId, entry);
  }
  return byUser;
}

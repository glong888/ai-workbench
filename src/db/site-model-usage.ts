import { getDb, hasWorkspaceDb } from "@/db/client";
import { geminiBuckets } from "@/db/gemini-buckets";
import { getIdentityDb, getBoardProfiles, listWorkspaceUsers } from "@/db/identity";
import { SUB2API_MONEY_SCALE } from "@/lib/sub2api";
import { piConnectorEnabled } from "@/lib/pi-connector";
import {
  aggregateSiteModelReport,
  type ModelComparison,
  siteModelRanges,
  type SiteModelBoardUser,
  type SiteModelUsageRecord,
  type SiteModelUsageReport,
} from "@/lib/site-model-usage";
import { inWorkspace } from "@/lib/workspace";
import type { UsagePeriod } from "@/lib/usage-analytics";

export type { SiteModelUsageReport } from "@/lib/site-model-usage";

interface RelayRow {
  model: string;
  usage_date: string;
  currency: string | null;
  requests: number | null;
  tokens: number | null;
  actual_cost: number | null;
}

interface CodexRow {
  user_id: number;
  model: string;
  usage_date: string;
  requests: number | null;
  tokens: number | null;
}

interface GeminiRow {
  user_id: number;
  model: string;
  day_str: string;
  requests: number | null;
  tokens: number | null;
  cost_usd: number | null;
}

function readRelayRecords(start: string, end: string, users: ReturnType<typeof listWorkspaceUsers>, currentStart: string) {
  const records: SiteModelUsageRecord[] = [];
  let partialModelDays = 0;
  for (const { id } of users) {
    inWorkspace(id, () => {
      if (!hasWorkspaceDb()) return;
      const db = getDb();
      const rows = db.prepare(`
        SELECT model, usage_date, currency,
          SUM(requests) AS requests,
          SUM(total_tokens) AS tokens,
          SUM(actual_cost) AS actual_cost
        FROM usage_daily_model
        WHERE usage_date BETWEEN ? AND ?
        GROUP BY model, usage_date, currency
      `).all(start, end) as unknown as RelayRow[];
      for (const row of rows) {
        records.push({
          model: String(row.model),
          userId: id,
          date: String(row.usage_date),
          requests: row.requests === null ? null : Number(row.requests),
          tokens: row.tokens === null ? null : Number(row.tokens),
          source: "sub2api",
          costCurrency: row.currency,
          costAmount: row.actual_cost === null ? null : Number(row.actual_cost),
        });
      }
      const gap = db.prepare(`
        SELECT COUNT(*) AS count FROM usage_daily_sub2api
        WHERE usage_date BETWEEN ? AND ?
          AND models_sampled_at IS NULL
          AND (requests > 0 OR total_tokens > 0)
      `).get(currentStart, end) as { count: number } | undefined;
      partialModelDays += Number(gap?.count ?? 0);
    });
  }
  return { records, partialModelDays };
}

function readCodexRecords(start: string, end: string) {
  const rows = getIdentityDb().prepare(`
    SELECT c.user_id, c.model, c.usage_date,
      SUM(c.requests) AS requests,
      SUM(c.total_tokens) AS tokens
    FROM codex_usage_daily c
    JOIN users u ON u.id = c.user_id
    WHERE u.disabled_at IS NULL
      AND c.usage_date BETWEEN ? AND ?
    GROUP BY c.user_id, c.model, c.usage_date
  `).all(start, end) as unknown as CodexRow[];
  return rows.map((row): SiteModelUsageRecord => ({
    model: String(row.model),
    userId: Number(row.user_id),
    date: String(row.usage_date),
    requests: row.requests === null ? null : Number(row.requests),
    tokens: row.tokens === null ? null : Number(row.tokens),
    source: "codex",
  }));
}

function readWorkbuddyRecords(start: string, end: string) {
  const rows = getIdentityDb().prepare(`
    SELECT w.user_id, w.model, w.usage_date,
      SUM(w.requests) AS requests,
      SUM(w.total_tokens) AS tokens
    FROM workbuddy_usage_daily w
    JOIN users u ON u.id = w.user_id
    WHERE u.disabled_at IS NULL
      AND w.usage_date BETWEEN ? AND ?
    GROUP BY w.user_id, w.model, w.usage_date
  `).all(start, end) as unknown as CodexRow[];
  return rows.map((row): SiteModelUsageRecord => ({
    model: String(row.model),
    userId: Number(row.user_id),
    date: String(row.usage_date),
    requests: row.requests === null ? null : Number(row.requests),
    tokens: row.tokens === null ? null : Number(row.tokens),
    source: "workbuddy",
  }));
}

interface DshRow {
  user_id: number;
  model: string;
  usage_date: string;
  requests: number | null;
  tokens: number | null;
  cost_cny: number | null;
}

function readDshRecords(start: string, end: string) {
  const rows = getIdentityDb().prepare(`
    SELECT d.user_id, d.model, d.usage_date,
      SUM(d.requests) AS requests,
      SUM(d.total_tokens) AS tokens,
      SUM(d.estimated_cost_cny) AS cost_cny
    FROM dsh_usage_daily d
    JOIN users u ON u.id = d.user_id
    WHERE u.disabled_at IS NULL
      AND d.usage_date BETWEEN ? AND ?
    GROUP BY d.user_id, d.model, d.usage_date
  `).all(start, end) as unknown as DshRow[];
  return rows.map((row): SiteModelUsageRecord => ({
    model: String(row.model),
    userId: Number(row.user_id),
    date: String(row.usage_date),
    requests: row.requests === null ? null : Number(row.requests),
    tokens: row.tokens === null ? null : Number(row.tokens),
    source: "dsh",
    costCurrency: row.cost_cny !== null && Number(row.cost_cny) > 0 ? "CNY" : null,
    costAmount: row.cost_cny !== null && Number(row.cost_cny) > 0 ? Math.round(Number(row.cost_cny) * SUB2API_MONEY_SCALE) : null,
  }));
}

interface PiRow extends CodexRow {
  incomplete: number;
  cost_usd: number | null;
}

function readPiRecords(start: string, end: string) {
  const rows = getIdentityDb().prepare(`
    SELECT p.user_id, p.model, p.usage_date,
      SUM(p.requests) AS requests,
      SUM(p.total_tokens) AS tokens,
      SUM(p.estimated_cost_usd) AS cost_usd,
      COUNT(*) > COUNT(p.estimated_cost_usd) AS incomplete
    FROM pi_usage_daily p
    JOIN users u ON u.id = p.user_id
    WHERE u.disabled_at IS NULL
      AND p.usage_date BETWEEN ? AND ?
    GROUP BY p.user_id, p.model, p.usage_date
  `).all(start, end) as unknown as PiRow[];
  return rows.map((row): SiteModelUsageRecord => ({
    model: String(row.model),
    userId: Number(row.user_id),
    date: String(row.usage_date),
    requests: row.requests === null ? null : Number(row.requests),
    tokens: row.tokens === null ? null : Number(row.tokens),
    source: "pi",
    costIncomplete: Boolean(row.incomplete),
    costCurrency: "USD",
    costAmount: row.cost_usd === null ? null : Math.round(Number(row.cost_usd) * SUB2API_MONEY_SCALE),
  }));
}

function readGeminiRecords(start: string, end: string) {
  const startMs = Date.parse(`${start}T00:00:00+08:00`);
  const endMs = Date.parse(`${end}T00:00:00+08:00`) + 86_400_000;
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return [];
  const rows = getIdentityDb().prepare(`
    SELECT user_id, model, day_str,
      SUM(requests) AS requests,
      SUM(total_tokens) AS tokens,
      SUM(cost_usd) AS cost_usd
    FROM (${geminiBuckets("team")})
    GROUP BY user_id, model, day_str
  `).all(startMs, endMs) as unknown as GeminiRow[];
  return rows.map((row): SiteModelUsageRecord => ({
    model: String(row.model),
    userId: Number(row.user_id),
    date: String(row.day_str),
    requests: row.requests === null ? null : Number(row.requests),
    tokens: row.tokens === null ? null : Number(row.tokens),
    source: "gemini",
    costCurrency: "USD",
    costAmount: row.cost_usd === null ? null : Math.round(Number(row.cost_usd) * SUB2API_MONEY_SCALE),
  }));
}

export function siteModelAudience(viewerId?: number) {
  const users = listWorkspaceUsers();
  const hiddenSpendIds = new Set(users.filter((user) => user.hideTeamSpend && user.id !== viewerId).map((user) => user.id));
  return { users, hiddenSpendIds };
}

export function readSiteModelUsage(period: UsagePeriod, date: string, today: string, audience = siteModelAudience(), comparison: ModelComparison = "aligned"): SiteModelUsageReport {
  const ranges = siteModelRanges(period, date, today, comparison);
  const { records: relayRecords, partialModelDays } = readRelayRecords(ranges.previousStart, ranges.end, audience.users, ranges.start);
  const records = [
    ...relayRecords,
    ...readCodexRecords(ranges.previousStart, ranges.end),
    ...readWorkbuddyRecords(ranges.previousStart, ranges.end),
    ...readDshRecords(ranges.previousStart, ranges.end),
    ...(piConnectorEnabled() ? readPiRecords(ranges.previousStart, ranges.end) : []),
    ...readGeminiRecords(ranges.previousStart, ranges.end),
  ];
  const { rows, previousTotals } = aggregateSiteModelReport(records, { ...ranges, hiddenSpendIds: audience.hiddenSpendIds });

  const profiles = getBoardProfiles();
  const aliases = new Map(audience.users.map(({ id, teamAlias }) => [id, teamAlias]));
  const referenced = new Set<number>();
  for (const row of rows) for (const member of row.members) referenced.add(member.userId);
  const users = [...referenced].sort((a, b) => a - b).map((id): SiteModelBoardUser => {
    return {
      id,
      label: aliases.get(id)?.trim() || `成员 ${String(id).padStart(2, "0")}`,
      ...profiles.get(id),
    };
  });

  return { period, ...ranges, rows, previousTotals, users, partialModelDays };
}

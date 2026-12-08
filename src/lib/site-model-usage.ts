import { shiftUsageDate, stepUsagePeriod, usageDates, usageRange, type UsagePeriod } from "@/lib/usage-analytics";

export type SiteModelMetric = "requests" | "tokens" | "actualCost";
export type SiteModelSource = "sub2api" | "codex" | "gemini" | "workbuddy" | "dsh" | "pi";

export interface SiteModelUsageRecord {
  model: string;
  userId: number;
  date: string;
  requests: number | null;
  tokens: number | null;
  source: SiteModelSource;
  costCurrency?: string | null;
  costAmount?: number | null;
}

export interface SiteModelTotals {
  requests: number;
  tokens: number;
  costs: Record<string, number>;
}

export interface SiteModelMember {
  userId: number;
  requests: number;
  tokens: number;
  costs: Record<string, number>;
}

export interface SiteModelDailyPoint extends SiteModelTotals {
  date: string;
}

export interface SiteModelRow extends SiteModelTotals {
  key: string;
  model: string;
  userCount: number;
  members: SiteModelMember[];
  daily: SiteModelDailyPoint[];
  previous: SiteModelTotals | null;
  sources: SiteModelSource[];
}

export type SiteModelDelta =
  | { kind: "new" }
  | { kind: "flat" }
  | { kind: "percent"; value: number }
  | { kind: "unavailable" };

export interface SiteModelRanges {
  start: string;
  end: string;
  previousStart: string;
  previousEnd: string;
  dates: string[];
}

export interface SiteModelBoardUser {
  id: number;
  label: string;
  avatarData?: string;
  currentQuote?: string;
}

export interface SiteModelUsageReport extends SiteModelRanges {
  period: UsagePeriod;
  rows: SiteModelRow[];
  users: SiteModelBoardUser[];
  partialModelDays: number;
}

export function normalizeModelKey(model: string): string {
  return model.trim().toLowerCase().replace(/\s+/g, " ");
}

export function siteModelRanges(period: UsagePeriod, date: string, today: string): SiteModelRanges {
  const { start, end } = usageRange(period, date, today);
  return {
    start,
    end,
    previousStart: stepUsagePeriod(period, start, -1),
    previousEnd: shiftUsageDate(start, -1),
    dates: usageDates(start, end),
  };
}

export function siteMetricValue(
  totals: Pick<SiteModelTotals, "requests" | "tokens" | "costs">,
  metric: SiteModelMetric,
  currency?: string,
): number {
  if (metric === "requests") return totals.requests;
  if (metric === "tokens") return totals.tokens;
  return currency ? totals.costs[currency] ?? 0 : 0;
}

export function siteMetricPrevious(row: SiteModelRow, metric: SiteModelMetric, currency?: string): number | null {
  if (!row.previous) return null;
  if (metric !== "actualCost") return siteMetricValue(row.previous, metric);
  if (!currency) return null;
  return row.previous.costs[currency] ?? null;
}

export function describeDelta(current: number, previous: number | null): SiteModelDelta {
  if (previous === null) return { kind: "unavailable" };
  if (previous <= 0) return current > 0 ? { kind: "new" } : { kind: "flat" };
  return { kind: "percent", value: ((current - previous) / previous) * 100 };
}

interface MemberState {
  requests: number;
  tokens: number;
  costs: Map<string, number>;
}

interface DailyState {
  requests: number;
  tokens: number;
  costs: Map<string, number>;
}

interface RowState {
  displayNames: Map<string, number>;
  requests: number;
  tokens: number;
  costs: Map<string, number>;
  members: Map<number, MemberState>;
  daily: Map<string, DailyState>;
  previous: { requests: number; tokens: number; costs: Map<string, number> } | null;
  sources: Set<SiteModelSource>;
}

function addCost(target: Map<string, number>, currency: string | null | undefined, amount: number | null | undefined) {
  if (!currency || amount === null || amount === undefined) return;
  target.set(currency, (target.get(currency) ?? 0) + amount);
}

function costsToRecord(costs: Map<string, number>): Record<string, number> {
  return Object.fromEntries([...costs].sort(([a], [b]) => a.localeCompare(b)));
}

function addTotals(state: { requests: number; tokens: number; costs: Map<string, number> }, record: SiteModelUsageRecord) {
  state.requests += record.requests ?? 0;
  state.tokens += record.tokens ?? 0;
  addCost(state.costs, record.costCurrency, record.costAmount);
}

function pickDisplayName(names: Map<string, number>): string {
  let best = "";
  let bestCount = -1;
  for (const [name, count] of names) {
    if (count > bestCount || (count === bestCount && name.localeCompare(best) < 0)) {
      best = name;
      bestCount = count;
    }
  }
  return best;
}

export function aggregateSiteModelUsage(
  records: readonly SiteModelUsageRecord[],
  options: { start: string; dates: readonly string[]; memberLimit?: number },
): SiteModelRow[] {
  const { start, dates } = options;
  const memberLimit = options.memberLimit ?? 50;
  const states = new Map<string, RowState>();

  for (const record of records) {
    const key = normalizeModelKey(record.model);
    if (!key) continue;
    const display = record.model.trim();
    let state = states.get(key);
    if (!state) {
      state = {
        displayNames: new Map(),
        requests: 0,
        tokens: 0,
        costs: new Map(),
        members: new Map(),
        daily: new Map(),
        previous: null,
        sources: new Set(),
      };
      states.set(key, state);
    }
    state.displayNames.set(display, (state.displayNames.get(display) ?? 0) + 1);

    if (record.date < start) {
      if (!state.previous) state.previous = { requests: 0, tokens: 0, costs: new Map() };
      addTotals(state.previous, record);
      continue;
    }

    state.sources.add(record.source);
    addTotals(state, record);
    const member = state.members.get(record.userId) ?? { requests: 0, tokens: 0, costs: new Map<string, number>() };
    addTotals(member, record);
    state.members.set(record.userId, member);

    const daily = state.daily.get(record.date) ?? { requests: 0, tokens: 0, costs: new Map<string, number>() };
    addTotals(daily, record);
    state.daily.set(record.date, daily);
  }

  const rows: SiteModelRow[] = [];
  for (const [key, state] of states) {
    const members: SiteModelMember[] = [...state.members]
      .map(([userId, member]) => ({
        userId,
        requests: member.requests,
        tokens: member.tokens,
        costs: costsToRecord(member.costs),
      }))
      .sort((a, b) => b.requests - a.requests || b.tokens - a.tokens || a.userId - b.userId)
      .slice(0, memberLimit);

    rows.push({
      key,
      model: pickDisplayName(state.displayNames),
      requests: state.requests,
      tokens: state.tokens,
      costs: costsToRecord(state.costs),
      userCount: state.members.size,
      members,
      daily: dates.map((date) => {
        const daily = state.daily.get(date);
        return {
          date,
          requests: daily?.requests ?? 0,
          tokens: daily?.tokens ?? 0,
          costs: daily ? costsToRecord(daily.costs) : {},
        };
      }),
      previous: state.previous
        ? {
            requests: state.previous.requests,
            tokens: state.previous.tokens,
            costs: costsToRecord(state.previous.costs),
          }
        : null,
      sources: [...state.sources].sort(),
    });
  }

  return rows.sort((a, b) => b.requests - a.requests || b.tokens - a.tokens || a.model.localeCompare(b.model));
}

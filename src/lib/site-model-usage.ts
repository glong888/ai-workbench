import { shiftUsageDate, stepUsagePeriod, usageDates, usageRange, type UsagePeriod } from "@/lib/usage-analytics";

export type SiteCostMetric = "actualCost" | "estimatedCost";
export type SiteModelMetric = "requests" | "tokens" | SiteCostMetric;
export type SiteModelSource = "sub2api" | "codex" | "gemini" | "workbuddy" | "dsh" | "pi";

export interface SiteModelUsageRecord {
  model: string;
  userId: number;
  date: string;
  requests: number | null;
  tokens: number | null;
  source: SiteModelSource;
  costCurrency?: string | null;
  costIncomplete?: boolean;
  costAmount?: number | null;
}

export interface SiteModelTotals {
  requests: number;
  tokens: number;
  costs: Record<string, number>;
  costIncomplete?: boolean;
  estimatedCosts: Record<string, number>;
}

export interface SiteModelMember extends SiteModelTotals {
  userId: number;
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
  avatarUrl?: string;
  currentQuote?: string;
}

export interface SiteModelUsageReport extends SiteModelRanges {
  period: UsagePeriod;
  previousTotals: SiteModelTotals | null;
  rows: SiteModelRow[];
  users: SiteModelBoardUser[];
  partialModelDays: number;
}

export function normalizeModelKey(model: string): string {
  return model.trim().toLowerCase().replace(/\s+/g, " ");
}

export type ModelComparison = "aligned" | "full";

export function siteModelRanges(period: UsagePeriod, date: string, today: string, comparison: ModelComparison = "aligned"): SiteModelRanges {
  const { start, end } = usageRange(period, date, today);
  const dates = usageDates(start, end);
  const previousStart = stepUsagePeriod(period, start, -1);
  const previousLast = shiftUsageDate(start, -1);
  return {
    start,
    end,
    previousStart,
    previousEnd: comparison === "full" ? previousLast : [previousLast, shiftUsageDate(previousStart, dates.length - 1)].sort()[0],
    dates,
  };
}

export function isSiteCostMetric(metric: SiteModelMetric): metric is SiteCostMetric {
  return metric === "actualCost" || metric === "estimatedCost";
}

export function siteMetricCosts(totals: SiteModelTotals, metric: SiteCostMetric) {
  return metric === "actualCost" ? totals.costs : totals.estimatedCosts;
}

export function siteMetricValue(
  totals: SiteModelTotals,
  metric: SiteModelMetric,
  currency?: string,
): number {
  if (metric === "requests") return totals.requests;
  if (metric === "tokens") return totals.tokens;
  return currency ? siteMetricCosts(totals, metric)[currency] ?? 0 : 0;
}

export function compareSiteModelMembers(
  a: SiteModelMember,
  b: SiteModelMember,
  metric: SiteModelMetric,
  currency?: string,
): number {
  if (metric === "requests") {
    return b.requests - a.requests || b.tokens - a.tokens || a.userId - b.userId;
  }
  if (metric === "tokens") {
    return b.tokens - a.tokens || b.requests - a.requests || a.userId - b.userId;
  }
  return (
    siteMetricValue(b, metric, currency) - siteMetricValue(a, metric, currency) ||
    b.requests - a.requests ||
    b.tokens - a.tokens ||
    a.userId - b.userId
  );
}

export function siteMetricPrevious(row: SiteModelRow, metric: SiteModelMetric, currency?: string): number | null {
  if (!row.previous || (metric === "estimatedCost" && currency === "USD" && (row.costIncomplete || row.previous.costIncomplete))) return null;
  if (!isSiteCostMetric(metric)) return siteMetricValue(row.previous, metric);
  if (!currency) return null;
  return siteMetricCosts(row.previous, metric)[currency] ?? null;
}

export function describeDelta(current: number, previous: number | null): SiteModelDelta {
  if (previous === null) return { kind: "unavailable" };
  if (previous <= 0) return current > 0 ? { kind: "new" } : { kind: "flat" };
  return { kind: "percent", value: ((current - previous) / previous) * 100 };
}

interface TotalsState {
  requests: number;
  tokens: number;
  costs: Map<string, number>;
  costIncomplete?: boolean;
  estimatedCosts: Map<string, number>;
}

function emptyTotals(): TotalsState {
  return { requests: 0, tokens: 0, costs: new Map(), estimatedCosts: new Map() };
}

interface RowState extends TotalsState {
  displayNames: Map<string, number>;
  members: Map<number, TotalsState>;
  daily: Map<string, TotalsState>;
  previous: TotalsState | null;
  sources: Set<SiteModelSource>;
}

function addCost(target: Map<string, number>, currency: string | null | undefined, amount: number | null | undefined) {
  if (!currency || amount === null || amount === undefined) return;
  target.set(currency, (target.get(currency) ?? 0) + amount);
}

function costsToRecord(costs: Map<string, number>): Record<string, number> {
  return Object.fromEntries([...costs].sort(([a], [b]) => a.localeCompare(b)));
}

function serializeTotals(state: TotalsState): SiteModelTotals {
  return { ...(state.costIncomplete ? { costIncomplete: true } : {}), requests: state.requests, tokens: state.tokens, costs: costsToRecord(state.costs), estimatedCosts: costsToRecord(state.estimatedCosts) };
}

function addTotals(state: TotalsState, record: SiteModelUsageRecord, showSpend: boolean) {
  state.requests += record.requests ?? 0;
  state.tokens += record.tokens ?? 0;
  if (showSpend && record.costIncomplete) state.costIncomplete = true;
  if (showSpend) addCost(record.source === "sub2api" ? state.costs : state.estimatedCosts, record.costCurrency, record.costAmount);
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

interface AggregateOptions {
  start: string;
  dates: readonly string[];
  previousEnd?: string;
  memberLimit?: number;
  hiddenSpendIds?: ReadonlySet<number>;
}

export function aggregateSiteModelUsage(records: readonly SiteModelUsageRecord[], options: AggregateOptions): SiteModelRow[] {
  return aggregateSiteModelReport(records, options).rows;
}

export function aggregateSiteModelReport(
  records: readonly SiteModelUsageRecord[],
  options: AggregateOptions,
) {
  const { start, dates } = options;
  const memberLimit = options.memberLimit ?? 50;
  const states = new Map<string, RowState>();
  let previousTotals: TotalsState | null = null;

  for (const record of records) {
    if (record.date < start && options.previousEnd && record.date > options.previousEnd) continue;
    const key = normalizeModelKey(record.model);
    if (!key) continue;
    const display = record.model.trim();
    let state = states.get(key);
    if (!state) {
      state = {
        displayNames: new Map(),
        ...emptyTotals(),
        members: new Map(),
        daily: new Map(),
        previous: null,
        sources: new Set(),
      };
      states.set(key, state);
    }
    const showSpend = !options.hiddenSpendIds?.has(record.userId);
    if (record.date < start) {
      state.previous ??= emptyTotals();
      addTotals(state.previous, record, showSpend);
      previousTotals ??= emptyTotals();
      addTotals(previousTotals, record, showSpend);
      continue;
    }

    if (!record.requests && !record.tokens && !(showSpend && record.costAmount && record.costCurrency)) continue;
    state.displayNames.set(display, (state.displayNames.get(display) ?? 0) + 1);
    state.sources.add(record.source);
    addTotals(state, record, showSpend);
    const member = state.members.get(record.userId) ?? emptyTotals();
    addTotals(member, record, showSpend);
    state.members.set(record.userId, member);

    const daily = state.daily.get(record.date) ?? emptyTotals();
    addTotals(daily, record, showSpend);
    state.daily.set(record.date, daily);
  }

  const rows: SiteModelRow[] = [];
  for (const [key, state] of states) {
    if (state.members.size === 0) continue;
    const totals = serializeTotals(state);
    const allMembers: SiteModelMember[] = [...state.members]
      .map(([userId, member]) => ({ userId, ...serializeTotals(member) }))
      .sort((a, b) => compareSiteModelMembers(a, b, "requests"));

    const selected = new Map<number, SiteModelMember>();
    for (const member of allMembers.slice(0, memberLimit)) {
      selected.set(member.userId, member);
    }
    const metricTopLimit = Math.min(5, memberLimit);
    if (allMembers.length > memberLimit && metricTopLimit > 0) {
      const topTokens = [...allMembers]
        .sort((a, b) => compareSiteModelMembers(a, b, "tokens"))
        .slice(0, metricTopLimit);
      for (const member of topTokens) selected.set(member.userId, member);

      for (const metric of ["actualCost", "estimatedCost"] as const) {
        for (const currency of Object.keys(siteMetricCosts(totals, metric))) {
          const topSpend = allMembers
            .filter((member) => Object.hasOwn(siteMetricCosts(member, metric), currency))
            .sort((a, b) => compareSiteModelMembers(a, b, metric, currency))
            .slice(0, metricTopLimit);
          for (const member of topSpend) selected.set(member.userId, member);
        }
      }
    }
    const members = [...selected.values()];

    rows.push({
      key,
      model: pickDisplayName(state.displayNames),
      ...totals,
      userCount: state.members.size,
      members,
      daily: dates.map((date) => ({ date, ...serializeTotals(state.daily.get(date) ?? emptyTotals()) })),
      previous: state.previous ? serializeTotals(state.previous) : null,
      sources: [...state.sources].sort(),
    });
  }

  rows.sort((a, b) => b.requests - a.requests || b.tokens - a.tokens || a.model.localeCompare(b.model));
  return { rows, previousTotals: previousTotals ? serializeTotals(previousTotals) : null };
}

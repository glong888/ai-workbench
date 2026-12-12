import { groupCosts, shiftUsageDate, sumReported, usageDates, usagePeriods, usageRange, type AnalyticsDay, type UsagePeriod } from "@/lib/usage-analytics";
import { previousCalendarMonth, summarizeCoverage, type OverviewAccount } from "@/lib/usage-coverage";

export interface RankedAmount {
  key: string;
  name: string;
  amount: number;
  requests?: number;
  tokens?: number;
  sourceKind?: "relay" | "gemini" | "codex" | "workbuddy" | "dsh" | "pi" | "glm";
}

export interface OverviewGlmAccount {
  id: number;
  name: string;
  days: AnalyticsDay[];
}

const TOP_RANK_LIMIT = 5;
const rankByAmount = (a: RankedAmount, b: RankedAmount) => b.amount - a.amount || a.name.localeCompare(b.name) || a.key.localeCompare(b.key);

function rankModelUsage(rows: AnalyticsDay["models"], metric: "requests" | "tokens"): RankedAmount[] {
  const totals = new Map<string, { amount: number; requests: number; tokens: number; hasRequests: boolean; hasTokens: boolean }>();
  for (const row of rows) {
    const amount = row[metric];
    if (amount === null) continue;
    const entry = totals.get(row.model) ?? { amount: 0, requests: 0, tokens: 0, hasRequests: false, hasTokens: false };
    entry.amount += amount;
    if (row.requests !== null) {
      entry.requests += row.requests;
      entry.hasRequests = true;
    }
    if (row.tokens !== null) {
      entry.tokens += row.tokens;
      entry.hasTokens = true;
    }
    totals.set(row.model, entry);
  }
  return [...totals.entries()]
    .map(([model, entry]): RankedAmount => ({
      key: model,
      name: model,
      amount: entry.amount,
      ...(entry.hasRequests ? { requests: entry.requests } : {}),
      ...(entry.hasTokens ? { tokens: entry.tokens } : {}),
    }))
    .sort(rankByAmount)
    .slice(0, TOP_RANK_LIMIT);
}

function rankAccountUsage(
  entries: { key: string; name: string; sourceKind: RankedAmount["sourceKind"]; requests: number | null; tokens: number | null }[],
  metric: "requests" | "tokens",
): RankedAmount[] {
  return entries
    .filter((entry) => {
      const value = entry[metric];
      return value !== null && value > 0;
    })
    .map((entry): RankedAmount => ({
      key: entry.key,
      name: entry.name,
      amount: entry[metric]!,
      sourceKind: entry.sourceKind,
      ...(entry.requests !== null ? { requests: entry.requests } : {}),
      ...(entry.tokens !== null ? { tokens: entry.tokens } : {}),
    }))
    .sort(rankByAmount)
    .slice(0, TOP_RANK_LIMIT);
}

function rankCosts(rows: { key: string; name: string; currency: string | null; actualCost: number | null }[]) {
  const groups = new Map<string, Map<string, RankedAmount>>();
  for (const { currency, actualCost, key, name } of rows) {
    if (!currency || actualCost === null) continue;
    const group = groups.get(currency) ?? new Map<string, RankedAmount>();
    groups.set(currency, group);
    group.set(key, { key, name, amount: (group.get(key)?.amount ?? 0) + actualCost });
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([currency, group]) => ({
    currency,
    rows: [...group.values()].sort(rankByAmount).slice(0, TOP_RANK_LIMIT),
  }));
}

export type OverviewGeminiDay = AnalyticsDay & { equivalentCostUsd?: number };
export type OverviewDshDay = AnalyticsDay & { estimatedCostCny?: number };
export type OverviewPiDay = AnalyticsDay & { estimatedCostUsd?: number };

export function summarizeUsage(
  today: string,
  accounts: OverviewAccount[],
  geminiDays: OverviewGeminiDay[] = [],
  codexDays: AnalyticsDay[] = [],
  glmAccounts: OverviewGlmAccount[] = [],
  workbuddyDays: AnalyticsDay[] = [],
  dshDays: OverviewDshDay[] = [],
  piDays: OverviewPiDay[] = [],
) {
  const byDate = new Map<string, AnalyticsDay[]>();
  for (const account of accounts) {
    for (const day of account.days) {
      const rows = byDate.get(day.date) ?? [];
      rows.push(day);
      byDate.set(day.date, rows);
    }
  }
  const geminiByDate = new Map<string, OverviewGeminiDay>();
  for (const day of geminiDays) geminiByDate.set(day.date, day);
  const codexByDate = new Map<string, AnalyticsDay>();
  for (const day of codexDays) codexByDate.set(day.date, day);
  const workbuddyByDate = new Map<string, AnalyticsDay>();
  for (const day of workbuddyDays) workbuddyByDate.set(day.date, day);
  const dshByDate = new Map<string, OverviewDshDay>();
  for (const day of dshDays) dshByDate.set(day.date, day);
  const piByDate = new Map<string, OverviewPiDay>();
  for (const day of piDays) piByDate.set(day.date, day);
  const glmByDate = new Map<string, AnalyticsDay[]>();
  for (const account of glmAccounts) {
    for (const day of account.days) {
      const rows = glmByDate.get(day.date) ?? [];
      rows.push(day);
      glmByDate.set(day.date, rows);
    }
  }

  const periods = (Object.keys(usagePeriods) as UsagePeriod[]).map((period) => {
    const { start, end } = usageRange(period, today, today);
    const dates = usageDates(start, end);
    const days = dates.flatMap((date) => byDate.get(date) ?? []);
    const gemDays = dates.map((date) => geminiByDate.get(date)).filter((d): d is OverviewGeminiDay => Boolean(d));
    const gemRequests = gemDays.reduce((sum, d) => sum + (d.requests ?? 0), 0);
    const gemTokens = gemDays.reduce((sum, d) => sum + (d.tokens ?? 0), 0);
    const gemCostUsd = Math.round(gemDays.reduce((sum, d) => sum + (d.equivalentCostUsd ?? 0), 0) * 10000) / 10000;
    const gemini = gemDays.length > 0 && (gemRequests > 0 || gemTokens > 0)
      ? { requests: gemRequests, tokens: gemTokens, costUsd: gemCostUsd }
      : null;

    const cdxDays = dates.map((date) => codexByDate.get(date)).filter((d): d is AnalyticsDay => Boolean(d));
    const cdxRequests = cdxDays.reduce((sum, d) => sum + (d.requests ?? 0), 0);
    const cdxTokens = cdxDays.reduce((sum, d) => sum + (d.tokens ?? 0), 0);
    const codex = cdxDays.length > 0 && (cdxRequests > 0 || cdxTokens > 0)
      ? { requests: cdxRequests, tokens: cdxTokens }
      : null;

    const wbDays = dates.map((date) => workbuddyByDate.get(date)).filter((d): d is AnalyticsDay => Boolean(d));
    const wbRequests = wbDays.reduce((sum, d) => sum + (d.requests ?? 0), 0);
    const wbTokens = wbDays.reduce((sum, d) => sum + (d.tokens ?? 0), 0);
    const workbuddy = wbDays.length > 0 && (wbRequests > 0 || wbTokens > 0)
      ? { requests: wbRequests, tokens: wbTokens }
      : null;

    const dshPeriodDays = dates.map((date) => dshByDate.get(date)).filter((d): d is OverviewDshDay => Boolean(d));
    const dshRequests = dshPeriodDays.reduce((sum, d) => sum + (d.requests ?? 0), 0);
    const dshTokens = dshPeriodDays.reduce((sum, d) => sum + (d.tokens ?? 0), 0);
    const dshCostCny = Math.round(dshPeriodDays.reduce((sum, d) => sum + (d.estimatedCostCny ?? 0), 0) * 1_000_000) / 1_000_000;
    const dsh = dshPeriodDays.length > 0 && (dshRequests > 0 || dshTokens > 0)
      ? { requests: dshRequests, tokens: dshTokens, costCny: dshCostCny }
      : null;

    const piPeriodDays = dates.map((date) => piByDate.get(date)).filter((d): d is OverviewPiDay => Boolean(d));
    const piRequests = piPeriodDays.reduce((sum, d) => sum + (d.requests ?? 0), 0);
    const piTokens = piPeriodDays.reduce((sum, d) => sum + (d.tokens ?? 0), 0);
    const piCostUsd = Math.round(piPeriodDays.reduce((sum, d) => sum + (d.estimatedCostUsd ?? 0), 0) * 1_000_000) / 1_000_000;
    const pi = piPeriodDays.length > 0 && (piRequests > 0 || piTokens > 0)
      ? { requests: piRequests, tokens: piTokens, costUsd: piCostUsd }
      : null;

    const glmDays = dates.flatMap((date) => glmByDate.get(date) ?? []);
    const glmRequests = glmDays.reduce((sum, d) => sum + (d.requests ?? 0), 0);
    const glmTokens = glmDays.reduce((sum, d) => sum + (d.tokens ?? 0), 0);
    const glm = glmDays.length > 0 && (glmRequests > 0 || glmTokens > 0)
      ? { requests: glmRequests, tokens: glmTokens }
      : null;

    const accountCosts = accounts.flatMap(({ id, name, days: history }) => history
      .filter((day) => day.date >= start && day.date <= end)
      .map(({ currency, actualCost }) => ({ key: String(id), name, currency, actualCost })));

    const sourceEntries: { key: string; name: string; sourceKind: RankedAmount["sourceKind"]; requests: number | null; tokens: number | null }[] = [
      ...accounts.map(({ id, name, days: history }) => {
        const periodDays = history.filter((day) => day.date >= start && day.date <= end);
        return {
          key: `relay:${id}`,
          name,
          sourceKind: "relay" as const,
          requests: sumReported(periodDays.map((day) => day.requests)).value,
          tokens: sumReported(periodDays.map((day) => day.tokens)).value,
        };
      }),
      ...(gemini
        ? [{
            key: "gemini",
            name: "Gemini（Antigravity 同步）",
            sourceKind: "gemini" as const,
            requests: gemini.requests,
            tokens: gemini.tokens,
          }]
        : []),
      ...(codex
        ? [{
            key: "codex",
            name: "Codex（本机同步）",
            sourceKind: "codex" as const,
            requests: codex.requests,
            tokens: codex.tokens,
          }]
        : []),
      ...(workbuddy
        ? [{
            key: "workbuddy",
            name: "WorkBuddy（本机同步）",
            sourceKind: "workbuddy" as const,
            requests: workbuddy.requests,
            tokens: workbuddy.tokens,
          }]
        : []),
      ...(dsh
        ? [{
            key: "dsh",
            name: "DeepSeek Harness（本机同步）",
            sourceKind: "dsh" as const,
            requests: dsh.requests,
            tokens: dsh.tokens,
          }]
        : []),
      ...(pi
        ? [{
            key: "pi",
            name: "Pi Agent（本机同步）",
            sourceKind: "pi" as const,
            requests: pi.requests,
            tokens: pi.tokens,
          }]
        : []),
      ...glmAccounts.map(({ id, name, days: history }) => {
        const periodDays = history.filter((day) => day.date >= start && day.date <= end);
        return {
          key: `glm:${id}`,
          name: `${name}（GLM 套餐）`,
          sourceKind: "glm" as const,
          requests: sumReported(periodDays.map((day) => day.requests)).value,
          tokens: sumReported(periodDays.map((day) => day.tokens)).value,
        };
      }),
    ];

    const checkedDays = days.filter((day) => day.modelsCurrent);
    const modelRows = [
      ...checkedDays.flatMap((day) => day.models),
      ...gemDays.flatMap((day) => day.models),
      ...cdxDays.flatMap((day) => day.models),
      ...wbDays.flatMap((day) => day.models),
      ...dshPeriodDays.flatMap((day) => day.models),
      ...piPeriodDays.flatMap((day) => day.models),
      ...glmDays.flatMap((day) => day.models),
    ];
    const modelCosts = checkedDays.flatMap((day) => day.models.filter(({ currency }) => currency === day.currency)
      .map(({ model, currency, actualCost }) => ({ key: model, name: model, currency, actualCost })));

    const chartDates = period === "day" ? usageDates(shiftUsageDate(today, -6), today) : dates;
    const trend = chartDates.map((date) => {
      const relayDayRows = byDate.get(date) ?? [];
      const gemDay = geminiByDate.get(date);
      const cdxDay = codexByDate.get(date);
      const wbDay = workbuddyByDate.get(date);
      const dshDay = dshByDate.get(date);
      const piDay = piByDate.get(date);
      const glmDayRows = glmByDate.get(date) ?? [];
      const allDayRows = [
        ...relayDayRows,
        ...(gemDay ? [gemDay] : []),
        ...(cdxDay ? [cdxDay] : []),
        ...(wbDay ? [wbDay] : []),
        ...(dshDay ? [dshDay] : []),
        ...(piDay ? [piDay] : []),
        ...glmDayRows,
      ];
      return {
        date,
        costs: groupCosts(relayDayRows),
        requests: sumReported(allDayRows.map((d) => d.requests)).value,
        tokens: sumReported(allDayRows.map((d) => d.tokens)).value,
      };
    });

    const coverage = summarizeCoverage(accounts, start, end);
    const apiRequests = sumReported(days.map((day) => day.requests)).value;
    const apiTokens = sumReported(days.map((day) => day.tokens)).value;
    const requests = apiRequests === null && !gemini && !codex && !workbuddy && !dsh && !pi && !glm
      ? null
      : (apiRequests ?? 0) + (gemini?.requests ?? 0) + (codex?.requests ?? 0) + (workbuddy?.requests ?? 0) + (dsh?.requests ?? 0) + (pi?.requests ?? 0) + (glm?.requests ?? 0);
    const tokens = apiTokens === null && !gemini && !codex && !workbuddy && !dsh && !pi && !glm
      ? null
      : (apiTokens ?? 0) + (gemini?.tokens ?? 0) + (codex?.tokens ?? 0) + (workbuddy?.tokens ?? 0) + (dsh?.tokens ?? 0) + (pi?.tokens ?? 0) + (glm?.tokens ?? 0);

    const activeSources: string[] = [];
    if ((apiRequests ?? 0) > 0 || (apiTokens ?? 0) > 0 || groupCosts(days).length > 0) activeSources.push("Sub2API");
    if (gemini) activeSources.push("Gemini");
    if (codex) activeSources.push("Codex");
    if (workbuddy) activeSources.push("WorkBuddy");
    if (dsh) activeSources.push("DeepSeek Harness");
    if (pi) activeSources.push("Pi Agent");
    if (glm) activeSources.push("GLM");

    return {
      period,
      start,
      end,
      costs: groupCosts(days),
      requests,
      tokens,
      gemini,
      codex,
      workbuddy,
      dsh,
      pi,
      glm,
      activeSources,
      trend,
      accounts: rankCosts(accountCosts),
      accountUsage: {
        requests: rankAccountUsage(sourceEntries, "requests"),
        tokens: rankAccountUsage(sourceEntries, "tokens"),
      },
      models: rankCosts(modelCosts),
      modelUsage: {
        requests: rankModelUsage(modelRows, "requests"),
        tokens: rankModelUsage(modelRows, "tokens"),
      },
      coverage,
    };
  });

  const previousMonth = previousCalendarMonth(today);
  return {
    accountCount: accounts.length,
    hasGemini: geminiDays.length > 0,
    hasCodex: codexDays.length > 0,
    hasWorkbuddy: workbuddyDays.length > 0,
    hasDsh: dshDays.length > 0,
    hasPi: piDays.length > 0,
    hasGlm: glmAccounts.some((a) => a.days.length > 0),
    periods,
    previousMonth: { ...previousMonth, coverage: summarizeCoverage(accounts, previousMonth.start, previousMonth.end) },
  };
}

export type UsageOverview = ReturnType<typeof summarizeUsage>;
export type PeriodOverview = UsageOverview["periods"][number];

export function overviewCostStatus({ priced, reported, tracked }: PeriodOverview["coverage"]) {
  if (priced > 0) return priced < tracked ? "部分同步" : "";
  if (reported > 0) return "金额未知";
  return tracked > 0 ? "等待同步" : "暂无数据";
}

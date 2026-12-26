import { NextResponse } from "next/server";
import { getDb, hasWorkspaceDb } from "@/db/client";
import { getIdentityDb, listWorkspaceUsers, sessionUser, getBoardProfiles } from "@/db/identity";
import { createUsageCache } from "@/db/usage-cache";
import { readTeamCodexUsageByUser } from "@/db/codex-usage";
import { readTeamWorkbuddyUsageByUser } from "@/db/workbuddy-usage";
import { readTeamDshUsageByUser } from "@/db/dsh-usage";
import { readTeamPiUsageByUser } from "@/db/pi-usage";
import { readTeamGeminiUsageByUser } from "@/db/shared-quota";
import { readTeamUsage } from "@/db/team-usage";
import { requestToken } from "@/lib/auth";
import { piConnectorEnabled } from "@/lib/pi-connector";
import { inWorkspace } from "@/lib/workspace";
import { ANALYTICS_TIMEZONE, usageDates, usagePeriods, usageRange, type UsagePeriod } from "@/lib/usage-analytics";
import { todayInTimezone } from "@/lib/time";
import { isCalendarDate } from "@/lib/validation";
import type { TeamReport } from "@/lib/team-spend";

const emptySummary: ReturnType<typeof readTeamUsage> = {
  unpricedApiRows: 0,
  partialRequests: false,
  partialTokens: false,
  requests: null,
  requestDays: 0,
  requestDates: new Set(),
  tokens: null,
  tokenDays: 0,
  tokenDates: new Set(),
  costs: [],
};

function readConnectors(start: string, end: string, piEnabled: boolean) {
  return {
    geminiByUser: readTeamGeminiUsageByUser(start, end),
    codexByUser: readTeamCodexUsageByUser(start, end),
    workbuddyByUser: readTeamWorkbuddyUsageByUser(start, end),
    dshByUser: readTeamDshUsageByUser(start, end),
    piByUser: piEnabled ? readTeamPiUsageByUser(start, end) : new Map(),
  };
}

const cachedConnectors = createUsageCache<ReturnType<typeof readConnectors>>();
const cachedWorkspace = createUsageCache<ReturnType<typeof readTeamUsage>>();

export async function GET(request: Request) {
  const user = sessionUser(requestToken(request));
  if (!user) return NextResponse.json({ error: "请先登录" }, { status: 401, headers: { "Cache-Control": "no-store" } });

  const params = new URL(request.url).searchParams;
  const period = params.get("period") ?? "day";
  if (!Object.hasOwn(usagePeriods, period)) {
    return NextResponse.json({ error: "统计周期无效" }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  const today = todayInTimezone(ANALYTICS_TIMEZONE);
  const date = params.get("date") ?? today;
  if (!isCalendarDate(date) || date < "1000-01-01" || date > today) {
    return NextResponse.json({ error: "统计日期无效" }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  const { start, end } = usageRange(period as UsagePeriod, date, today);
  const periodDays = usageDates(start, end).length;
  const range = `${start}:${end}`;
  const piEnabled = piConnectorEnabled();
  const { geminiByUser, codexByUser, workbuddyByUser, dshByUser, piByUser } = cachedConnectors(
    getIdentityDb(), `${range}:${piEnabled}`, () => readConnectors(start, end, piEnabled),
  );
  const profiles = getBoardProfiles(end < today ? end : undefined);
  const users = listWorkspaceUsers().map(({ id, teamAlias, hideTeamSpend }) => inWorkspace(id, () => {
    const { requestDates, tokenDates, ...base } = hasWorkspaceDb()
      ? cachedWorkspace(getDb(), range, () => readTeamUsage(start, end)) : emptySummary;
    const hideSpendForViewer = hideTeamSpend && id !== user.id;
    const geminiUsage = geminiByUser.get(id);
    const rawGem = geminiUsage?.summary;
    const gem = rawGem && hideSpendForViewer ? { ...rawGem, costUsd: 0 } : rawGem;
    const geminiDates = geminiUsage?.dates ?? [];
    const codexUsage = codexByUser.get(id);
    const codexDates = codexUsage?.dates ?? [];
    const wbUsage = workbuddyByUser.get(id);
    const wbDates = wbUsage?.dates ?? [];
    const dshUsage = dshByUser.get(id);
    const dshDates = dshUsage?.dates ?? [];
    const piUsage = piByUser.get(id);
    const piDates = piUsage?.dates ?? [];
    const dshSummary = dshUsage
      ? {
          requests: dshUsage.requests,
          tokens: dshUsage.tokens,
          costCny: hideSpendForViewer ? 0 : dshUsage.costCny,
          activeDays: dshDates.length,
        }
      : null;
    const piSummary = piUsage
      ? {
          requests: piUsage.requests,
          tokens: piUsage.tokens,
          costUsd: hideSpendForViewer ? null : piUsage.costUsd,
          ...(!hideSpendForViewer && piUsage.costIncomplete ? { costIncomplete: true } : {}),
          activeDays: piDates.length,
        }
      : null;
    const mergedRequests = base.requests === null && !gem && !codexUsage && !wbUsage && !dshUsage && !piUsage
      ? null
      : (base.requests ?? 0) + (gem?.requests ?? 0) + (codexUsage?.requests ?? 0) + (wbUsage?.requests ?? 0) + (dshUsage?.requests ?? 0) + (piUsage?.requests ?? 0);
    const mergedTokens = base.tokens === null && !gem && !codexUsage && !wbUsage && !dshUsage && !piUsage
      ? null
      : (base.tokens ?? 0) + (gem?.tokens ?? 0) + (codexUsage?.tokens ?? 0) + (wbUsage?.tokens ?? 0) + (dshUsage?.tokens ?? 0) + (piUsage?.tokens ?? 0);
    const visibleBase = hideSpendForViewer
      ? {
          ...base,
          unpricedApiRows: 0,
          unknownPlanCurrency: undefined,
          costs: [],
        }
      : base;
    return {
      label: teamAlias || `成员 ${String(id).padStart(2, "0")}`,
      userId: id,
      ...profiles.get(id),
      ...visibleBase,
      ...(hideSpendForViewer ? { spendHidden: true } : {}),
      ...(gem ? { apiRequests: base.requests, apiTokens: base.tokens, gemini: gem } : {}),
      ...(dshSummary ? { dsh: dshSummary } : {}),
      ...(piSummary ? { pi: piSummary } : {}),
      requests: mergedRequests,
      tokens: mergedTokens,
      requestDays: new Set([...requestDates, ...geminiDates, ...codexDates, ...wbDates, ...dshDates, ...piDates]).size,
      tokenDays: new Set([...tokenDates, ...geminiDates, ...codexDates, ...wbDates, ...dshDates, ...piDates]).size,
    };
  }));

  const coverage = new Map<string, boolean>();
  for (const { costs } of users) for (const cost of costs) {
    coverage.set(cost.currency, cost.knownTotal !== null || (coverage.get(cost.currency) ?? false));
  }
  const currencies = [...coverage]
    .sort(([a, pricedA], [b, pricedB]) => {
      if (a === "CNY" && b !== "CNY") return -1;
      if (b === "CNY" && a !== "CNY") return 1;
      return Number(pricedB) - Number(pricedA) || a.localeCompare(b);
    })
    .map(([currency]) => currency);
  const report: TeamReport = { today, timezone: ANALYTICS_TIMEZONE, period: period as UsagePeriod, start, end, periodDays, currencies, users };
  return NextResponse.json(report, { headers: { "Cache-Control": "private, no-store" } });
}

import { getDb } from "@/db/client";
import { readSubscriptionCosts } from "@/db/finance";
import { readGlmTeamUsageDays, readRelayBillingDays } from "@/db/usage-analytics";
import { relayBillingCurrency, type CostRow } from "@/lib/finance";
import type { TeamUsageSummary } from "@/lib/team-spend";
import { usageDates } from "@/lib/usage-analytics";

function groupPlans(rows: CostRow[]) {
  const groups = new Map<string, { amount: number | null; subscriptionCount: number; unpricedSubscriptions: number }>();
  for (const row of rows) {
    if (!row.currency) continue;
    const group = groups.get(row.currency) ?? { amount: null, subscriptionCount: 0, unpricedSubscriptions: 0 };
    if (row.amount !== null) {
      group.amount = (group.amount ?? 0) + row.amount;
      group.subscriptionCount++;
    }
    if (row.gap) group.unpricedSubscriptions++;
    groups.set(row.currency, group);
  }
  return groups;
}

export function readTeamUsage(start: string, end: string): TeamUsageSummary & { requestDates: Set<string>; tokenDates: Set<string> } {
  const database = getDb();
  const { rows: planRows, included } = readSubscriptionCosts(start, end);
  const unknownPlanCurrency = planRows.filter((row) => row.currency === null).length;
  let unpricedApiRows = 0;
  let requests: number | null = null;
  let tokens: number | null = null;
  const requestDates = new Set<string>();
  const tokenDates = new Set<string>();
  let partialRequests = false, partialTokens = false;
  const reportedDays = new Map<number, Set<string>>();
  const dates = usageDates(start, end);
  const accounts = database.prepare(`
    SELECT id,
      date(created_at, '+8 hours') AS created_on,
      date(archived_at, '+8 hours') AS archived_on,
      (SELECT MIN(usage_date) FROM usage_daily_sub2api WHERE account_id = accounts.id) AS first_date
    FROM accounts
    WHERE (
      adapter = 'sub2api'
      AND (date(created_at, '+8 hours') <= ? OR EXISTS (SELECT 1 FROM usage_daily_sub2api WHERE account_id = accounts.id AND usage_date <= ?))
      AND (archived_at IS NULL OR date(archived_at, '+8 hours') >= ? OR EXISTS (SELECT 1 FROM usage_daily_sub2api WHERE account_id = accounts.id AND usage_date BETWEEN ? AND ?))
    ) OR EXISTS (
      SELECT 1 FROM usage_daily_sub2api WHERE account_id = accounts.id AND usage_date BETWEEN ? AND ?
    )
  `).all(end, end, start, start, end, start, end);
  const apiByCurrency = new Map<string, { amount: number | null; days: Set<string>; missing: number }>();
  for (const row of readRelayBillingDays(start, end)) {
    const date = String(row.usage_date);
    const id = Number(row.account_id);
    const reported = reportedDays.get(id) ?? new Set<string>();
    reported.add(date);
    reportedDays.set(id, reported);
    if (row.requests === null) partialRequests = true;
    else {
      requests = (requests ?? 0) + Number(row.requests);
      requestDates.add(date);
    }
    if (row.total_tokens === null) partialTokens = true;
    else {
      tokens = (tokens ?? 0) + Number(row.total_tokens);
      tokenDates.add(date);
    }
    if (included.get(id)?.has(date)) continue;
    const currency = relayBillingCurrency(row.currency as string | null);
    if (!currency) {
      unpricedApiRows++;
      continue;
    }
    const group = apiByCurrency.get(currency) ?? { amount: null, days: new Set<string>(), missing: 0 };
    if (row.actual_cost === null) group.missing++;
    else {
      group.amount = (group.amount ?? 0) + Number(row.actual_cost);
      group.days.add(date);
    }
    apiByCurrency.set(currency, group);
  }
  for (const row of readGlmTeamUsageDays(start, end)) {
    const date = String(row.usage_date);
    if (row.requests === null) partialRequests = true;
    else {
      requests = (requests ?? 0) + Number(row.requests);
      requestDates.add(date);
    }
    if (row.total_tokens === null) partialTokens = true;
    else {
      tokens = (tokens ?? 0) + Number(row.total_tokens);
      tokenDates.add(date);
    }
  }
  let missingApiDay = false;
  for (const account of accounts) {
    const id = Number(account.id);
    const createdOn = String(account.created_on);
    const firstDate = account.first_date == null ? null : String(account.first_date);
    const backfilledBeforeCreation = Boolean(firstDate && firstDate < createdOn);
    const trackedFrom = backfilledBeforeCreation ? firstDate! : createdOn;
    for (const date of dates) {
      if ((!backfilledBeforeCreation && date < trackedFrom) || (account.archived_on && date > String(account.archived_on))) continue;
      if (reportedDays.get(id)?.has(date)) continue;
      partialRequests = true;
      partialTokens = true;
      if (!included.get(id)?.has(date)) missingApiDay = true;
    }
  }
  const plansByCurrency = groupPlans(planRows);
  const dailyByCurrency = start === end ? plansByCurrency : groupPlans(readSubscriptionCosts(end, end).rows);
  const currencies = new Set([...apiByCurrency.keys(), ...plansByCurrency.keys()]);
  const costs = [...currencies].sort().map((currency) => {
    const api = apiByCurrency.get(currency);
    const plan = plansByCurrency.get(currency);
    const apiCost = api?.amount ?? null;
    const apiDays = api?.days.size ?? 0;
    const apiMissingRows = api?.missing ?? 0;
    const subscriptionCost = plan?.amount ?? null;
    const unpricedSubscriptions = plan?.unpricedSubscriptions ?? 0;
    return {
      currency, apiCost, apiDays, apiMissingRows, subscriptionCost, unpricedSubscriptions,
      subscriptionDailyAverage: dailyByCurrency.get(currency)?.amount ?? null,
      subscriptionCount: plan?.subscriptionCount ?? 0,
      knownTotal: apiCost === null && subscriptionCost === null ? null : (apiCost ?? 0) + (subscriptionCost ?? 0),
      isPartial: missingApiDay || unpricedApiRows > 0 || apiMissingRows > 0 || unpricedSubscriptions > 0 || unknownPlanCurrency > 0,
    };
  });
  return {
    unpricedApiRows,
    partialRequests,
    partialTokens,
    ...(unknownPlanCurrency ? { unknownPlanCurrency } : {}),
    requests,
    requestDays: requestDates.size,
    requestDates,
    tokens,
    tokenDays: tokenDates.size,
    tokenDates,
    costs,
  };
}

import { SUB2API_MONEY_SCALE } from "@/lib/sub2api";
import { groupCosts, sumReported, type AnalyticsDay } from "@/lib/usage-analytics";

export const tokenFields = {
  inputTokens: "输入 Tokens",
  outputTokens: "输出 Tokens",
  cacheCreationTokens: "缓存写入 Tokens",
  cacheReadTokens: "缓存读取 Tokens",
} as const;

type TokenField = keyof typeof tokenFields;
type ModelDay = { usage: AnalyticsDay["models"][number]; dayCurrency: string | null };

function summarizeRequests(rows: ModelDay[]) {
  let tokens = 0, requests = 0, pairedDays = 0, missingDays = 0, zeroDenominatorDays = 0;
  for (const { usage } of rows) {
    if (usage.tokens === null || usage.requests === null) missingDays++;
    else if (usage.requests === 0) zeroDenominatorDays++;
    else {
      tokens += usage.tokens;
      requests += usage.requests;
      pairedDays++;
    }
  }
  return { value: requests > 0 ? tokens / requests : null, pairedDays, missingDays, zeroDenominatorDays };
}

function summarizeCosts(rows: ModelDay[]) {
  const currencies = new Map<string, {
    net: bigint; tokens: number; reportedDays: number; pairedDays: number; missingDays: number; zeroDenominatorDays: number; negativeDays: number;
  }>();
  let unpairedCurrencyDays = 0;
  for (const { usage, dayCurrency } of rows) {
    const { currency, actualCost, tokens } = usage;
    if (!currency || currency !== dayCurrency) {
      unpairedCurrencyDays++;
      continue;
    }
    let group = currencies.get(currency);
    if (!group) {
      group = { net: 0n, tokens: 0, reportedDays: 0, pairedDays: 0, missingDays: 0, zeroDenominatorDays: 0, negativeDays: 0 };
      currencies.set(currency, group);
    }
    group.reportedDays++;
    if (usage.costIncomplete || actualCost === null || tokens === null) group.missingDays++;
    else if (tokens === 0) group.zeroDenominatorDays++;
    else {
      group.net += BigInt(actualCost);
      group.tokens += tokens;
      group.pairedDays++;
      if (actualCost < 0) group.negativeDays++;
    }
  }
  const perMillion = [...currencies].sort(([a], [b]) => a.localeCompare(b)).map(([currency, group]) => ({
    currency,
    reportedDays: group.reportedDays,
    pairedDays: group.pairedDays,
    missingDays: group.missingDays,
    zeroDenominatorDays: group.zeroDenominatorDays,
    negativeDays: group.negativeDays,
    value: group.tokens > 0 && group.net > 0n
      ? Number(group.net) / SUB2API_MONEY_SCALE / group.tokens * 1_000_000
      : null,
  }));
  return { perMillion, unpairedCurrencyDays };
}

/** Summarize one account's day rows from a single analytics range. */
export function summarizeModelEfficiency(days: AnalyticsDay[]) {
  const groups = new Map<string, ModelDay[]>();
  let verifiedDays = 0, attemptedDays = 0;
  for (const day of days) {
    if (!day.modelsCurrent) {
      if (day.modelsCheckedOn) attemptedDays++;
      continue;
    }
    verifiedDays++;
    for (const usage of day.models) {
      let group = groups.get(usage.model);
      if (!group) {
        group = [];
        groups.set(usage.model, group);
      }
      group.push({ usage, dayCurrency: day.currency });
    }
  }

  const models = [...groups].map(([model, rows]) => {
    const sum = (field: TokenField | "requests" | "tokens") => sumReported(rows.map(({ usage }) => usage[field]));
    const requests = sum("requests");
    const tokens = sum("tokens");
    return {
      model,
      reportedDays: rows.length,
      requests: requests.reported === rows.length ? requests.value : null,
      tokens: tokens.reported === rows.length ? tokens.value : null,
      ...(rows.some(({ usage }) => usage.costIncomplete) ? { costIncomplete: true } : {}),
      costs: groupCosts(rows.map(({ usage }) => usage)),
      tokenBreakdown: (Object.keys(tokenFields) as TokenField[]).map((field) => ({ field, ...sum(field) })),
      perRequest: summarizeRequests(rows),
      ...summarizeCosts(rows),
    };
  });
  return { models, verifiedDays, attemptedDays, uncheckedDays: days.length - verifiedDays - attemptedDays };
}

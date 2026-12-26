import type { Sub2ApiCounters } from "@/lib/types";

export const ANALYTICS_TIMEZONE = "Asia/Shanghai";
export const GEMINI_ANALYTICS_ACCOUNT_ID = -1;
export const CODEX_ANALYTICS_ACCOUNT_ID = -2;
export const WORKBUDDY_ANALYTICS_ACCOUNT_ID = -3;
export const DSH_ANALYTICS_ACCOUNT_ID = -4;
export const PI_ANALYTICS_ACCOUNT_ID = -5;
export const usagePeriods = { day: "今日", week: "本周", month: "本月" } as const;
export type UsagePeriod = keyof typeof usagePeriods;
export type UsageMetric = keyof Sub2ApiCounters;

export interface UsageModel extends Sub2ApiCounters {
  costIncomplete?: boolean;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheCreationTokens: number | null;
  cacheReadTokens: number | null;
}

export interface UsageDay extends Sub2ApiCounters {
  costIncomplete?: boolean;
  date: string;
  currency: string | null;
}

export interface AnalyticsDay extends UsageDay {
  provisional?: boolean;
  sampledAt: string;
  modelsCurrent: boolean;
  modelsCheckedOn: string | null;
  models: (UsageModel & { currency: string | null })[];
}

export interface AnalyticsAccount {
  id: number;
  name: string;
  archived: boolean;
  canRefresh: boolean;
  firstDate: string | null;
}

export function shiftUsageDate(date: string, days: number): string {
  const utc = new Date(`${date}T00:00:00Z`);
  utc.setUTCDate(utc.getUTCDate() + days);
  return utc.toISOString().slice(0, 10);
}

export function usageRange(period: UsagePeriod, date: string, today: string) {
  if (period === "day") return { start: date, end: date };
  const start = period === "week" ? shiftUsageDate(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7)) : `${date.slice(0, 7)}-01`;
  const next = period === "week" ? shiftUsageDate(start, 7) : shiftUsageMonth(start, 1);
  return { start, end: [shiftUsageDate(next, -1), today].sort()[0] };
}

function shiftUsageMonth(date: string, months: number): string {
  const utc = new Date(`${date.slice(0, 7)}-01T00:00:00Z`);
  utc.setUTCMonth(utc.getUTCMonth() + months);
  return utc.toISOString().slice(0, 10);
}

export function stepUsagePeriod(period: UsagePeriod, start: string, step: -1 | 1): string {
  return period === "month" ? shiftUsageMonth(start, step) : shiftUsageDate(start, step * (period === "week" ? 7 : 1));
}

export function usageDates(start: string, end: string): string[] {
  const dates: string[] = [];
  for (let date = start; date <= end; date = shiftUsageDate(date, 1)) {
    dates.push(date);
    if (date === end) break;
  }
  return dates;
}

export function sumReported(values: (number | null)[]) {
  const reported = values.filter((value): value is number => value !== null);
  return { value: reported.length ? reported.reduce((sum, value) => sum + value, 0) : null, reported: reported.length };
}

export function groupCosts(rows: (Pick<UsageDay, "currency" | "actualCost">)[]) {
  const groups = new Map<string, number>();
  for (const { currency, actualCost } of rows) {
    if (currency !== null && actualCost !== null) groups.set(currency, (groups.get(currency) ?? 0) + actualCost);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b));
}

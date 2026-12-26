import type { Subscription } from "@/lib/types";
import { dateInTimezone } from "@/lib/time";
import { ANALYTICS_TIMEZONE, shiftUsageDate, usageDates, type UsagePeriod } from "@/lib/usage-analytics";
import { SUB2API_MONEY_SCALE } from "@/lib/sub2api";

export const TEAM_SPEND_SCALE = SUB2API_MONEY_SCALE;

interface SubscriptionCost {
  currency: string;
  amount: number | null;
  subscriptionCount: number;
  unpricedSubscriptions: number;
}

interface TeamSpend {
  currency: string;
  apiCost: number | null;
  apiDays: number;
  apiMissingRows: number;
  subscriptionDailyAverage: number | null;
  subscriptionCost: number | null;
  subscriptionCount: number;
  unpricedSubscriptions: number;
  knownTotal: number | null;
  isPartial: boolean;
}

export interface TeamGeminiSummary {
  requests: number;
  tokens: number;
  costUsd: number;
  activeDays: number;
}

export interface TeamDshSummary {
  requests: number;
  tokens: number;
  costCny: number;
  activeDays: number;
}

export interface TeamPiSummary {
  requests: number;
  tokens: number;
  costUsd: number | null;
  costIncomplete?: boolean;
  activeDays: number;
}

export interface TeamUsageSummary {
  partialRequests: boolean;
  partialTokens: boolean;
  unpricedApiRows: number;
  unknownPlanCurrency?: number;
  requests: number | null;
  requestDays: number;
  tokens: number | null;
  tokenDays: number;
  apiRequests?: number | null;
  apiTokens?: number | null;
  gemini?: TeamGeminiSummary | null;
  dsh?: TeamDshSummary | null;
  pi?: TeamPiSummary | null;
  costs: TeamSpend[];
}

export interface TeamMember extends TeamUsageSummary {
  label: string;
  userId: number;
  avatarUrl?: string;
  currentQuote?: string;
  spendHidden?: boolean;
}

export interface TeamReport {
  today: string;
  timezone: string;
  period: UsagePeriod;
  start: string;
  end: string;
  periodDays: number;
  currencies: string[];
  users: TeamMember[];
}

export function dailyCharge(cycle: "monthly" | "yearly", scaledPrice: number, date: string): number {
  const [year, month, day] = date.split("-").map(Number);
  const yearStart = Date.UTC(year, 0, 1);
  const days = cycle === "monthly" ? new Date(Date.UTC(year, month, 0)).getUTCDate()
    : (Date.UTC(year + 1, 0, 1) - yearStart) / 86_400_000;
  const dayIndex = cycle === "monthly" ? day - 1 : (Date.UTC(year, month - 1, day) - yearStart) / 86_400_000;
  const base = Math.floor(scaledPrice / days);
  // Allocate indivisible units to the earliest days so daily totals reconcile with a full period.
  return base + (dayIndex < scaledPrice - base * days ? 1 : 0);
}

export function subscriptionCycleStart(createdOn: string, cycle: string, autoRenew: boolean, renewDate: string | null): string {
  if (!renewDate || (cycle !== "monthly" && cycle !== "yearly")) return createdOn;
  // A non-renewing plan includes its expiry date. A renewal is the next cycle's first day.
  const boundary = autoRenew ? renewDate : shiftUsageDate(renewDate, 1);
  const [year, month, day] = boundary.split("-").map(Number);
  const targetMonth = month - (cycle === "monthly" ? 2 : 13);
  const lastDay = new Date(Date.UTC(year, targetMonth + 1, 0)).getUTCDate();
  const start = new Date(Date.UTC(year, targetMonth, Math.min(day, lastDay))).toISOString().slice(0, 10);
  return start < createdOn ? start : createdOn;
}

const localDate = (timestamp: string) => dateInTimezone(new Date(timestamp), ANALYTICS_TIMEZONE);

export function accrueSubscriptionCosts(subscriptions: Subscription[], start: string, end: string): SubscriptionCost[] {
  const groups = new Map<string, SubscriptionCost>();
  const days = usageDates(start, end);
  for (const subscription of subscriptions) {
    const { billingCycle, priceMinor, pricingUpdatedAt, autoRenew, renewDate, archivedAt } = subscription;
    const createdOn = localDate(subscription.createdAt);
    const archivedOn = archivedAt ? localDate(archivedAt) : null;
    const pricedSince = pricingUpdatedAt ? localDate(pricingUpdatedAt) : createdOn;
    const activeSince = pricingUpdatedAt ? createdOn : subscriptionCycleStart(createdOn, billingCycle, autoRenew, renewDate);
    const applicableDays = days.filter((date) => date >= activeSince && (!archivedOn || date < archivedOn)
      && (autoRenew || !renewDate || date <= renewDate));
    if (!applicableDays.length) continue;
    const currency = subscription.currency.trim().toUpperCase();
    const group = groups.get(currency) ?? { currency, amount: null, subscriptionCount: 0, unpricedSubscriptions: 0 };
    groups.set(currency, group);
    const scaledPrice = priceMinor === null ? NaN : priceMinor * (TEAM_SPEND_SCALE / 100);
    if (!/^[A-Z]{3}$/.test(currency) || (billingCycle !== "monthly" && billingCycle !== "yearly") || !Number.isSafeInteger(scaledPrice)
      || !Number.isSafeInteger(priceMinor) || scaledPrice < 0) {
      group.unpricedSubscriptions++;
      continue;
    }
    const pricedDays = applicableDays.filter((date) => date >= (pricingUpdatedAt ? pricedSince : activeSince));
    if (pricedDays.length < applicableDays.length) group.unpricedSubscriptions++;
    if (!pricedDays.length) continue;
    group.subscriptionCount++;
    const amount = pricedDays.reduce((total, date) => total + dailyCharge(billingCycle, scaledPrice, date), 0);
    group.amount = (group.amount ?? 0) + amount;
  }
  return [...groups.values()].sort((left, right) => left.currency.localeCompare(right.currency));
}

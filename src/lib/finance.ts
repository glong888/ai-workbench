import { SUB2API_MONEY_SCALE } from "@/lib/sub2api";
import type { Account, Subscription } from "@/lib/types";

export const cashKinds = { subscription: "订阅扣款", topup: "钱包充值", refund: "退款", other: "其他付款" } as const;
export type CashKind = keyof typeof cashKinds;
export const MAX_MINOR = 100_000_000;
export const DEFAULT_USD_TO_CNY = 7.2;
export const minorToCost = (amount: number) => amount * (SUB2API_MONEY_SCALE / 100);
export function currencyCode(value: string | null | undefined) {
  const code = value?.trim().toUpperCase();
  return code && /^[A-Z]{3}$/.test(code) ? code : null;
}

export function relayBillingCurrency(value: string | null | undefined) {
  const code = currencyCode(value);
  // The team's Sub2API sites label credits USD and charge one yuan per credit.
  return code === "USD" ? "CNY" : code;
}

export function toCnyRate(currency: string, usdToCny = DEFAULT_USD_TO_CNY): number | null {
  switch (currency.trim().toUpperCase()) {
    case "CNY": return 1;
    case "USD": return usdToCny;
    case "HKD": return Math.round((usdToCny / 7.8) * 1000) / 1000;
    case "EUR": return Math.round((usdToCny * 1.08) * 1000) / 1000;
    case "JPY": return Math.round((usdToCny / 150) * 10000) / 10000;
    default: return null;
  }
}

const money = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export function currencySymbol(currency: string): string {
  switch (currency.trim().toUpperCase()) {
    case "CNY": return "¥";
    case "USD": return "$";
    case "HKD": return "HK$";
    case "EUR": return "€";
    case "JPY": return "JP¥";
    default: return currency ? `${currency} ` : "";
  }
}

export function formatMoneyDisplay(amount: number | null, currency: string): string {
  if (amount === null) return "未知";
  const value = amount / SUB2API_MONEY_SCALE;
  const sym = currencySymbol(currency);
  if (value > 0 && value < 0.01) return `${sym}< 0.01`;
  if (value < 0 && value > -0.01) return `${sym}> -0.01`;
  return value < 0 ? `-${sym}${money.format(Math.abs(value))}` : `${sym}${money.format(value)}`;
}

export function billingMoney(amount: number | null, currency: string): string {
  if (amount === null) return "未知";
  const value = amount / SUB2API_MONEY_SCALE;
  return `${currency} ${value > 0 && value < 0.01 ? "< 0.01" : value < 0 && value > -0.01 ? "> -0.01" : money.format(value)}`;
}

// Clamp short months without losing the original day (Jan 31 -> Feb 28 -> Mar 31).
export function nextRenewal(subscription: Pick<Subscription, "autoRenew" | "renewDate" | "billingCycle">, today: string) {
  const { autoRenew, renewDate, billingCycle } = subscription;
  if (!autoRenew || !renewDate || renewDate >= today || !["monthly", "yearly"].includes(billingCycle)) return renewDate;
  const [, month, day] = renewDate.split("-").map(Number);
  const [year, currentMonth] = today.split("-").map(Number);
  const yearly = billingCycle === "yearly";
  const candidate = (offset: number) => {
    const index = (yearly ? month : currentMonth) - 1 + offset;
    const last = new Date(Date.UTC(year, index + 1, 0)).getUTCDate();
    return new Date(Date.UTC(year, index, Math.min(day, last))).toISOString().slice(0, 10);
  };
  const date = candidate(0);
  return date >= today ? date : candidate(yearly ? 12 : 1);
}

export function subscriptionHasEnded(subscription: Pick<Subscription, "autoRenew" | "renewDate">, today: string): boolean {
  return !subscription.autoRenew && subscription.renewDate !== null && subscription.renewDate < today;
}

export function estimateMonthlySubscriptionsCny(
  subscriptions: Subscription[],
  today: string,
  usdToCny = DEFAULT_USD_TO_CNY,
): { totalCnyMinor: number; counted: number; hasForeign: boolean; unpriced: number } {
  let totalCnyMinor = 0;
  let counted = 0;
  let hasForeign = false;
  let unpriced = 0;
  for (const sub of subscriptions) {
    if (sub.archivedAt || subscriptionHasEnded(sub, today)) continue;
    if (sub.priceMinor === null || !sub.currency) {
      unpriced++;
      continue;
    }
    const rate = toCnyRate(sub.currency, usdToCny);
    if (rate === null || (sub.billingCycle !== "monthly" && sub.billingCycle !== "yearly")) {
      unpriced++;
      continue;
    }
    if (sub.currency.toUpperCase() !== "CNY") hasForeign = true;
    const monthlyMinor = sub.billingCycle === "yearly" ? sub.priceMinor / 12 : sub.priceMinor;
    totalCnyMinor += Math.round(monthlyMinor * rate);
    counted++;
  }
  return { totalCnyMinor, counted, hasForeign, unpriced };
}

export function parseMinor(value: string): number {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) throw new Error("金额最多保留两位小数");
  const [whole, decimal = ""] = value.split(".");
  const amount = Number(whole) * 100 + Number(decimal.padEnd(2, "0"));
  if (!Number.isSafeInteger(amount) || amount > MAX_MINOR) throw new Error("金额超出范围");
  return amount;
}

export interface CashEntry { id: number; paidOn: string; title: string; kind: CashKind; currency: string; amountMinor: number; subscriptionId?: number | null; }
export interface Budget { currency: string; limitMinor: number; }
export interface InheritedBudget extends Budget { fromMonth: string; }
export interface CostRow { key: string; title: string; kind: "api" | "subscription"; currency: string | null; amount: number | null; gap: string; dates: string[]; subscriptionId?: number; untracked?: boolean; }
export interface BillCurrency {
  currency: string; api: number | null; subscriptions: number | null; cost: number | null; cash: number | null;
  budgetMinor: number | null; remaining: number | null; state: "unset" | "unknown" | "ok" | "near" | "limit" | "over";
  partial: boolean;
}
export interface MonthBill {
  usdRate?: number;
  month: string; today: string; start: string; end: string; rows: CostRow[]; currencies: BillCurrency[]; cash: CashEntry[];
  inheritedBudgets?: InheritedBudget[];
}

export interface SubscriptionCatalog {
  accounts: Pick<Account, "id" | "name" | "adapter">[];
  subscriptions: Subscription[];
}

export function resolveBudgetFor(bill: MonthBill, currency: string) {
  const explicit = bill.currencies.find((row) => row.currency === currency)?.budgetMinor;
  if (explicit != null) return { limitMinor: explicit, inheritedFrom: null };
  const inherited = bill.inheritedBudgets?.find((row) => row.currency === currency);
  return { limitMinor: inherited?.limitMinor ?? null, inheritedFrom: inherited?.fromMonth ?? null };
}

// The dashboard indicators and the default bill view must agree on exchange rates and inherited budgets.
export function buildUnifiedCnySummary(bill: MonthBill, usdRate = bill.usdRate ?? DEFAULT_USD_TO_CNY) {
  let api: number | null = null;
  let subscriptions: number | null = null;
  let cash: number | null = null;
  let partial = bill.rows.some((row) => !row.untracked && row.gap !== "");

  for (const row of bill.currencies) {
    const rate = toCnyRate(row.currency, usdRate);
    if (rate === null) {
      partial = true;
      continue;
    }
    if (row.api !== null) api = (api ?? 0) + Math.round(row.api * rate);
    if (row.subscriptions !== null) subscriptions = (subscriptions ?? 0) + Math.round(row.subscriptions * rate);
    if (row.cash !== null) cash = (cash ?? 0) + Math.round(row.cash * rate);
    if (row.partial) partial = true;
  }

  const cost = api === null && subscriptions === null ? null : (api ?? 0) + (subscriptions ?? 0);
  const directBudget = resolveBudgetFor(bill, "CNY");
  let budgetMinor = directBudget.limitMinor;
  let inheritedFrom = directBudget.inheritedFrom;
  let budgetConvertedFrom: string | null = null;

  if (budgetMinor === null) {
    const explicitForeign = bill.currencies.find((r) => r.currency !== "CNY" && r.budgetMinor !== null);
    const inheritedForeign = bill.inheritedBudgets?.find((b) => b.currency !== "CNY");
    const foreignCode = explicitForeign?.currency ?? inheritedForeign?.currency;
    const foreignMinor = explicitForeign?.budgetMinor ?? inheritedForeign?.limitMinor;
    if (foreignCode && foreignMinor != null) {
      const rate = toCnyRate(foreignCode, usdRate);
      if (rate !== null) {
        budgetMinor = Math.round(foreignMinor * rate);
        budgetConvertedFrom = foreignCode;
        inheritedFrom = explicitForeign ? null : (inheritedForeign?.fromMonth ?? null);
      }
    }
  }
  return { api, subscriptions, cost, cash, budgetMinor, inheritedFrom, budgetConvertedFrom, partial };
}

export function effectiveBillCurrencies(bill: MonthBill) {
  const currencies = new Set([...bill.currencies.map((c) => c.currency), ...(bill.inheritedBudgets ?? []).map((b) => b.currency)]);
  return summarizeBill(bill.rows, bill.cash, [...currencies].flatMap((currency) => {
    const { limitMinor } = resolveBudgetFor(bill, currency);
    return limitMinor === null ? [] : [{ currency, limitMinor }];
  }));
}

export function budgetMetrics(cost: number | null, budgetMinor: number | null, partial: boolean) {
  const limit = budgetMinor === null ? null : minorToCost(budgetMinor);
  const ratio = limit !== null && limit > 0 && cost !== null ? cost / limit : null;
  const remaining = limit === null || cost === null || partial ? null : limit - cost;
  let state: BillCurrency["state"] = "unset";
  if (limit !== null) {
    if (cost === null) state = "unknown";
    else if (cost > limit) state = "over";
    else if (cost === limit) state = "limit";
    else state = cost >= limit * 0.8 ? "near" : partial ? "unknown" : "ok";
  }
  return { remaining, ratio, state };
}

export function summarizeBill(rows: CostRow[], cash: CashEntry[], budgets: Budget[]): BillCurrency[] {
  const codes = new Set([...rows.flatMap(({ currency }) => currency ? [currency] : []), ...cash.map((entry) => entry.currency), ...budgets.map((budget) => budget.currency)]);
  const sum = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) : null;
  return [...codes].sort().map((currency) => {
    const current = rows.filter((row) => row.currency === currency);
    const partial = rows.some((row) => !row.untracked && (row.currency === currency || row.currency === null) && row.gap !== "");
    const amountFor = (kind: CostRow["kind"]) => sum(current.flatMap((row) => row.kind === kind && row.amount !== null ? [row.amount] : []));
    const api = amountFor("api"), subscriptions = amountFor("subscription");
    const cost = sum([api, subscriptions].filter((value) => value !== null));
    const paid = sum(cash.filter((entry) => entry.currency === currency).map((entry) => minorToCost(entry.amountMinor) * (entry.kind === "refund" ? -1 : 1)));
    const budgetMinor = budgets.find((budget) => budget.currency === currency)?.limitMinor ?? null;
    const { remaining, state } = budgetMetrics(cost, budgetMinor, partial);
    return { currency, api, subscriptions, cost, cash: paid, budgetMinor, remaining, state, partial };
  });
}

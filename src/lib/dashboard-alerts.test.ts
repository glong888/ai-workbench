import { expect, it } from "vitest";
import { dashboardAlerts, upcomingRenewals } from "./dashboard-alerts";
import { budgetMetrics, nextRenewal, minorToCost, summarizeBill, type MonthBill } from "./finance";
import { emptyResources } from "./resources";
import { STALE_MEMBER_MS, type HomeSharedQuotaSummary } from "./shared-quota";
import type { Account, Subscription } from "./types";

const today = "2026-12-31";
const now = Date.parse(`${today}T09:00:00Z`);
const iso = (delta = 0) => new Date(now + delta).toISOString();
const current = { remainingPercent: 15, usedPercent: 85, resetAt: iso(1000), sampledAt: iso(), mySharePercent: 100,
  myAttributedQuotaPercent: 85, myCostUsd: 133.37, isComplete: true };
const pool: HomeSharedQuotaSummary = { poolId: 9, poolName: "Pool", memberCount: 1, lastSyncedAt: iso(), tokenActive: true,
  myWeeklyRequests: 22, cnyRate: 6.7, modelPool: "gemini", active5h: current, activeWeekly: { ...current, remainingPercent: 100 }, sampledAt: iso() };
const account: Account = { id: 1, name: "Relay", kind: "relay", adapter: "sub2api", baseUrl: null, currency: "USD", quotaPerUnit: null,
  siteTimezone: "Asia/Shanghai", archivedAt: null, createdAt: iso(), credentialKind: null, credentialHint: null, capabilities: {}, lastOkAt: null,
  usage: null, sub2apiUsage: null, glmCodingUsage: null, codexUsage: null };

it("combines Gemini alerts per pool and never treats stale or reset windows as live low quota", () => {
  const check = (change: Partial<HomeSharedQuotaSummary>) => dashboardAlerts({ ...emptyResources, sharedQuotas: [{ ...pool, ...change }] }, now, null, []);
  expect(check({})).toMatchObject([{ severity: "warning", href: "/ai/quota?pool=9", detail: "5 小时额度剩 15%" }]);
  expect(check({ active5h: { ...current, remainingPercent: 15.01 }, lastSyncedAt: iso(-STALE_MEMBER_MS) })).toEqual([]);
  const old = check({ active5h: { ...current, sampledAt: iso(-7_200_000) }, lastSyncedAt: iso(-STALE_MEMBER_MS - 1) });
  expect(old).toHaveLength(1);
  expect(old[0].detail).toContain("超过 30 分钟未上报");
  expect(old[0].detail).toContain("快照已过期");
  expect(old[0].detail).not.toContain("剩");
  expect(check({ active5h: { ...current, resetAt: iso() } })[0].detail).toBe("5 小时额度暂无快照");
  expect(check({ active5h: null, collection: { usage: "ok", cli: "ok", "5h": "not-returned", weekly: "observed" } })).toEqual([]);
  expect(check({ active5h: null, activeWeekly: null, tokenActive: false })[0].severity).toBe("urgent");
});

it("distinguishes missing and exhausted balances and prioritizes a failed sync over its last snapshot", () => {
  const check = (walletBalance: number | null, status: "error" | "ok" = "ok") => dashboardAlerts({ ...emptyResources,
    accounts: [{ ...account, sub2apiUsage: { sampledAt: iso(), status, snapshot: { walletBalance, currency: "USD", today: null, total: null, days: [] } } }],
    sharedQuotas: [pool],
  }, now, null, []);
  expect(check(null)).toHaveLength(1);
  expect(check(0)[0]).toMatchObject({ detail: "余额已用尽", href: "#account-1" });
  expect(check(0, "error")[0].detail).toContain("同步失败");
  expect(check(1, "error")).toHaveLength(2);
});

it("suppresses old plan warnings and only checks active quota windows", () => {
  const check = (resetAt: string, sampledAt: string) => dashboardAlerts({ ...emptyResources, accounts: [{ ...account,
    adapter: "glmcoding", glmCodingUsage: { sampledAt, status: "ok", snapshot: { tier: null, fiveHour: { resetAt, usedPercent: 90 }, weekly: null, mcp: null } },
  }] }, now, null, []);
  expect(check(iso(), iso())).toEqual([]);
  expect(check(iso(1), iso())[0].detail).toContain("10%");
  expect(check(iso(1), iso(-86_400_000))[0].detail).toContain("未更新");
});

const bill: MonthBill = { month: "2026-12", today, start: "2026-12-01", end: today, rows: [], currencies: [], cash: [],
  inheritedBudgets: [{ currency: "CNY", limitMinor: 9000, fromMonth: "2026-11" }] };

it("respects inherited budgets, converted subscriptions and unknown costs in dashboard warnings", () => {
  const check = (price: number | null, gap = "") => {
    const rows: MonthBill["rows"] = [{ key: "1", title: "Sub", dates: [], currency: "USD", kind: "subscription", amount: price == null ? null : minorToCost(price), gap }];
    return dashboardAlerts(emptyResources, now, { ...bill, rows, currencies: summarizeBill(rows, [], []) }, []);
  };
  expect(check(null, "未同步")).toEqual([]);
  const rows: MonthBill["rows"] = [{ key: "fx", title: "Plan", dates: [], currency: "USD", kind: "subscription", amount: minorToCost(999), gap: "" }];
  expect(dashboardAlerts(emptyResources, now, { ...bill, usdRate: 8, rows, currencies: summarizeBill(rows, [], []) }, []))
    .toMatchObject([{ id: "budget", severity: "warning" }]);
  expect(check(999)).toEqual([]);
  expect(check(1000)).toMatchObject([{ id: "budget", severity: "warning" }]);
  expect(check(1000, "缺失日期")[0].detail).toContain("至少 80%");
  expect(check(1250)[0].detail).toBe("已达预算");
  expect(check(1251, "缺失日期")[0].detail).toContain("已记录花费已超出预算");
});

it("orders the next fourteen days across years and only alerts within three days", () => {
  const sub = (id: number, renewDate: string, autoRenew = false): Subscription => ({ id, renewDate, autoRenew, name: `Plan ${id}`, archivedAt: null,
    priceMinor: null, accountId: null, pricingUpdatedAt: null, currency: "USD", billingCycle: "monthly", manualUsed: "", manualUpdatedAt: null, notes: "", createdAt: iso() });
  const items = upcomingRenewals([sub(3, "2027-01-03"), sub(1, today, true), sub(7, "2027-01-15"), sub(9, "2027-01-14"), sub(2, "2026-12-30"),
    { ...sub(11, today), archivedAt: iso() }], today);
  expect(items.map(({ id }) => id)).toEqual([1, 3, 9]);
  expect(dashboardAlerts(emptyResources, now, bill, items).map(({ detail }) => detail)).toEqual(["今天自动续费", "3 天后到期"]);
  expect(dashboardAlerts(emptyResources, now, null, items)).toEqual([]);
});

it("projects successive renewal dates from the original monthly or yearly anchor", () => {
  const plan = { autoRenew: true, billingCycle: "monthly", renewDate: "2026-01-31" };
  expect(nextRenewal(plan, "2026-02-10")).toBe("2026-02-28");
  expect(nextRenewal(plan, "2026-03-01")).toBe("2026-03-31");
  expect(nextRenewal({ ...plan, billingCycle: "yearly", renewDate: "2024-02-29" }, "2027-03-01")).toBe("2028-02-29");
  expect(nextRenewal({ ...plan, autoRenew: false }, "2026-02-10")).toBe(plan.renewDate);
  expect(nextRenewal({ ...plan, billingCycle: "custom" }, "2026-02-10")).toBe(plan.renewDate);
});

it.each([79, 80, 95, 100, 101])("uses known costs at %i percent without inventing remaining budget", percent => {
  for (const partial of [true, false]) {
    const result = budgetMetrics(minorToCost(percent * 100), 10000, partial);
    expect(result.state).toBe(percent > 100 ? "over" : percent === 100 ? "limit" : percent >= 80 ? "near" : partial ? "unknown" : "ok");
    expect(result.remaining).toBe(partial ? null : minorToCost((100 - percent) * 100));
  }
});

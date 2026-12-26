import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closeDb, getDb } from "@/db/client";
import { readMonthBill, saveCashEntry, setMonthlyBudget } from "@/db/finance";
import { getAccount, recentUsageDays, saveManualAccountUsage, archiveAccount, archiveSubscription, createAccount, createSubscription, deleteSubscriptionPermanently, listSubscriptions, restoreSubscription, saveSub2ApiUsage, updateAccount, updateSubscription } from "@/db/repositories";
import { readTeamUsage } from "@/db/team-usage";
import { listOverviewUsageAccounts, readAnalyticsDays, saveGlmUsageDays, saveUsageScan } from "@/db/usage-analytics";
import { effectiveBillCurrencies, estimateMonthlySubscriptionsCny, formatMoneyDisplay, minorToCost, parseMinor, resolveBudgetFor } from "@/lib/finance";
import { dateInTimezone } from "@/lib/time";
import { ANALYTICS_TIMEZONE, usageDates } from "@/lib/usage-analytics";
import { summarizeUsage } from "@/lib/usage-overview";
import { inWorkspace } from "@/lib/workspace";

let directory: string;
const plan = { name: "Coding", accountId: null, priceMinor: 3000, currency: "USD", billingCycle: "monthly", renewDate: null,
  autoRenew: true, manualUsed: "", notes: "" };
const cost = minorToCost;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "aiw-finance-"));
  vi.stubEnv("AIW_DATA_DIR", directory);
  vi.setSystemTime(new Date("2026-10-31T16:00:00Z"));
});

afterEach(() => {
  closeDb();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

it("keeps historical prices and scope across edits, expires a stopped plan, and preserves archived history", () => inWorkspace(1, () => {
  const sub = createSubscription(plan);
  vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
  updateSubscription(sub.id, { currency: "CNY", priceMinor: 3100, autoRenew: false, renewDate: "2026-12-04" });
  vi.setSystemTime(new Date("2026-12-08T12:00:00Z"));
  archiveSubscription(sub.id);
  expect(readMonthBill("2026-11", "2026-12-08").currencies).toMatchObject([{ currency: "USD", subscriptions: cost(3000) }]);
  expect(readMonthBill("2026-12", "2026-12-08").currencies).toMatchObject([{ currency: "CNY", subscriptions: cost(400) }]);
  expect(readMonthBill("2026-10", "2026-12-08").currencies).toEqual([]);
  expect(getDb().prepare("PRAGMA foreign_key_check").all()).toEqual([]);
}));

it("separates charges and payment cash flow, excludes known included usage and preserves known zero", () => inWorkspace(1, () => {
  const included = createAccount({ name: "Included", kind: "relay", adapter: "sub2api" });
  const standalone = createAccount({ name: "API", kind: "relay", adapter: "sub2api" });
  const start = "2026-11-01", end = "2026-11-03";
  const rows = usageDates(start, end).map((date) => ({ date, requests: null, tokens: null, currency: "USD", actualCost: cost(150) }));
  saveUsageScan(included.id, rows, end, new Date().toISOString());
  saveUsageScan(standalone.id, rows.map((row) => ({ ...row, actualCost: 0, currency: "CNY" })), end, new Date().toISOString());
  createSubscription({ ...plan, includedAccountId: included.id });
  saveCashEntry({ title: "Wallet", paidOn: start, kind: "topup", currency: "USD", amountMinor: 10000 });
  saveCashEntry({ title: "Wallet refund", paidOn: end, kind: "refund", currency: "USD", amountMinor: 1000 });
  setMonthlyBudget("2026-11", "USD", 350);
  const bill = readMonthBill("2026-11", end);
  expect(bill.currencies).toMatchObject([
    { currency: "CNY", api: 0, cost: 0, cash: null, partial: false },
    { currency: "USD", api: null, subscriptions: cost(300), cost: cost(300), cash: cost(9000), remaining: cost(50), state: "near" },
  ]);
  expect(bill.rows.map(({ title }) => title)).not.toContain("Included");
}));

it("does not infer amounts from incomplete or missing sources, even when budget is set", () => inWorkspace(1, () => {
  const api = createAccount({ name: "Partially synced", kind: "relay", adapter: "sub2api" });
  saveUsageScan(api.id, [{ date: "2026-11-01", requests: 1, tokens: 2, currency: "USD", actualCost: cost(200) },
    { date: "2026-11-02", requests: 0, tokens: 0, currency: null, actualCost: null }], "2026-11-02", new Date().toISOString());
  createSubscription({ ...plan, billingCycle: "custom", currency: "CNY" });
  createSubscription({ ...plan, currency: "" });
  setMonthlyBudget("2026-11", "CNY", 1000);
  const bill = readMonthBill("2026-11", "2026-11-03");
  expect(bill.currencies).toMatchObject([{ currency: "CNY", cost: cost(200), partial: true, remaining: null, state: "unknown" }]);
  expect(bill.rows).toContainEqual(expect.objectContaining({ title: "Partially synced", currency: null, amount: null, dates: ["2026-11-02", "2026-11-03"] }));
  setMonthlyBudget("2026-11", "CNY", 100);
  expect(readMonthBill("2026-11", "2026-11-03").currencies[0]).toMatchObject({ state: "over", remaining: null });
  expect(parseMinor("12.30")).toBe(1230);
  expect(() => parseMinor("12.301")).toThrow();
}));

it("reports a bundled API account's usage while counting only its confirmed subscription cost in the team total", () => inWorkspace(1, () => {
  const account = createAccount({ name: "Bundled", kind: "relay", adapter: "sub2api" });
  const day = "2026-11-01";
  createSubscription({ ...plan, includedAccountId: account.id });
  saveUsageScan(account.id, [{ date: day, requests: 3, tokens: 100, currency: "USD", actualCost: cost(150) }], day, new Date().toISOString());
  expect(readTeamUsage(day, day)).toMatchObject({ requests: 3, tokens: 100,
    costs: [{ currency: "USD", apiCost: null, knownTotal: cost(100), isPartial: false }] });
}));

it("ranks monthly and yearly subscriptions per day, including a plan first recorded after expiry", () => inWorkspace(1, () => {
  vi.setSystemTime(new Date("2026-12-05T04:00:00Z"));
  createSubscription({ ...plan, currency: "CNY", autoRenew: false, renewDate: "2026-11-30" });
  createSubscription({ ...plan, currency: "CNY", billingCycle: "yearly", priceMinor: 36_500, renewDate: "2027-04-13" });
  createSubscription({ ...plan, currency: "CNY", priceMinor: 3_100, autoRenew: false, renewDate: null });

  expect(readTeamUsage("2026-11-30", "2026-11-30").costs).toMatchObject([
    { currency: "CNY", subscriptionCost: cost(200), subscriptionCount: 2, knownTotal: cost(200) },
  ]);
  expect(readTeamUsage("2026-12-04", "2026-12-04").costs).toMatchObject([{ subscriptionCost: cost(100), subscriptionCount: 1 }]);
  expect(readTeamUsage("2026-12-05", "2026-12-05").costs).toMatchObject([{ subscriptionCost: cost(200), subscriptionCount: 2 }]);
  expect(readMonthBill("2026-11", "2026-12-05").currencies).toMatchObject([{ currency: "CNY", subscriptions: cost(6_000) }]);
}));

it("excludes expired subscriptions from the current monthly estimate while preserving their accrual", () => inWorkspace(1, () => {
  vi.setSystemTime(new Date("2026-12-05T04:00:00Z"));
  const monthly = createSubscription({ ...plan, currency: "CNY", priceMinor: 18_500, autoRenew: false, renewDate: "2026-11-30" });
  const annual = createSubscription({ ...plan, currency: "CNY", billingCycle: "yearly", priceMinor: 143_000, renewDate: "2027-04-13" });

  expect(estimateMonthlySubscriptionsCny([monthly, annual], "2026-11-30")).toMatchObject({ totalCnyMinor: 30_417, counted: 2 });
  expect(estimateMonthlySubscriptionsCny(listSubscriptions(), "2026-12-05")).toMatchObject({ totalCnyMinor: 11_917, counted: 1 });
  const day = readTeamUsage("2026-12-05", "2026-12-05").costs[0];
  const week = readTeamUsage("2026-11-30", "2026-12-05").costs[0];
  expect(formatMoneyDisplay(day.subscriptionCost, day.currency)).toBe("¥3.92");
  expect(formatMoneyDisplay(week.subscriptionCost, week.currency)).toBe("¥29.67");
}));

it("uses only the dated same-timezone relay snapshot when its daily record is missing", () => inWorkspace(1, () => {
  const relay = createAccount({ name: "Snapshot only", kind: "relay", adapter: "sub2api" });
  const foreign = createAccount({ name: "Different site day", kind: "relay", adapter: "sub2api", siteTimezone: "UTC" });
  const day = "2026-11-01";
  const snapshot = { currency: "USD", walletBalance: null, today: { requests: 4, tokens: 400, actualCost: cost(250) }, total: null, days: [] };
  for (const account of [relay, foreign]) saveSub2ApiUsage(account.id, snapshot, "ok", "2026-10-31T16:05:00Z");
  expect(readAnalyticsDays(foreign.id, day, day)).toEqual([]);
  expect(readAnalyticsDays(relay.id, "2026-10-31", "2026-10-31")).toEqual([]);
  const days = readAnalyticsDays(relay.id, day, day);
  expect(days).toMatchObject([{ date: day, requests: 4, tokens: 400, actualCost: cost(250), provisional: true, models: [], modelsCurrent: false }]);
  const overview = summarizeUsage(day, [{ id: relay.id, name: relay.name, createdDate: day, days }]);
  expect(overview.periods[0]).toMatchObject({ provisional: true, tokens: 400, requests: 4, costs: [["USD", cost(250)]], models: [] });
  expect(readTeamUsage("2026-10-31", "2026-10-31").requests).toBeNull();
  expect(readTeamUsage(day, day)).toMatchObject({ requests: 4, tokens: 400, requestDays: 1,
    costs: [{ currency: "CNY", apiCost: cost(250), knownTotal: cost(250) }] });
  expect(readMonthBill("2026-11", day).currencies).toMatchObject([{ currency: "CNY", api: cost(250) }]);

  saveUsageScan(relay.id, [{ date: day, currency: "USD", requests: 7, tokens: 560, actualCost: cost(400) }], day, "2026-11-01T02:00:00Z");
  const finalDays = readAnalyticsDays(relay.id, day, day);
  expect(finalDays).toMatchObject([{ date: day, requests: 7, tokens: 560, actualCost: cost(400) }]);
  expect(finalDays[0].provisional).toBeUndefined();
  expect(readTeamUsage(day, day)).toMatchObject({ requests: 7, tokens: 560, costs: [{ apiCost: cost(400) }] });
}));

it("keeps missing GLM tokens separate from zero when combining team totals", () => inWorkspace(1, () => {
  const glm = createAccount({ name: "GLM", kind: "relay", adapter: "glmcoding" });
  const date = "2026-12-04";
  saveGlmUsageDays(glm.id, [{ date, requests: 9, tokens: null }], new Date().toISOString());
  expect(readTeamUsage(date, date)).toMatchObject({ requests: 9, tokens: null, tokenDays: 0, partialTokens: true });
  saveGlmUsageDays(glm.id, [{ date, requests: 9, tokens: 0 }], new Date().toISOString());
  expect(readTeamUsage(date, date)).toMatchObject({ requests: 9, tokens: 0, tokenDays: 1, partialTokens: false });
}));

it("marks team totals partial when one account has no daily row", () => inWorkspace(1, () => {
  const active = createAccount({ name: "Reporting", kind: "relay", adapter: "sub2api" });
  createAccount({ name: "Missing", kind: "relay", adapter: "sub2api" });
  const day = "2026-11-01";
  saveUsageScan(active.id, [{ date: day, requests: 0, tokens: 0, actualCost: 0, currency: "USD" }], day, new Date().toISOString());
  expect(readTeamUsage(day, day)).toMatchObject({ requests: 0, tokens: 0, partialRequests: true, partialTokens: true,
    costs: [{ currency: "CNY", knownTotal: 0, isPartial: true }] });
}));

it("does not treat dates before an account existed as missing usage", () => inWorkspace(1, () => {
  const day = "2026-11-02";
  vi.setSystemTime(new Date(`${day}T12:00:00.000Z`));
  const account = createAccount({ name: "Created midweek", kind: "relay", adapter: "sub2api" });
  saveUsageScan(account.id, [{ date: day, requests: 2, tokens: 10, actualCost: 0, currency: "USD" }], day, new Date().toISOString());
  expect(readTeamUsage("2026-11-01", day)).toMatchObject({ partialRequests: false, partialTokens: false, requests: 2, tokens: 10,
    costs: [{ currency: "CNY", isPartial: false }] });
}));

it("detects backfill gaps in monthly bills and team usage even when account was created after the period or changed adapter", () => inWorkspace(1, () => {
  vi.setSystemTime(new Date("2026-11-02T12:00:00.000Z"));
  const account = createAccount({ name: "Backfilled", kind: "relay", adapter: "sub2api" });
  saveUsageScan(account.id, [{ date: "2026-10-20", requests: 5, tokens: 500, actualCost: cost(400), currency: "USD" }], "2026-11-02", new Date().toISOString());
  setMonthlyBudget("2026-10", "CNY", 1000);

  const octoberBill = readMonthBill("2026-10", "2026-11-02");
  expect(octoberBill.currencies).toMatchObject([{ currency: "CNY", api: cost(400), partial: true, remaining: null, state: "unknown" }]);
  expect(octoberBill.rows).toContainEqual(expect.objectContaining({ title: "Backfilled", currency: null, dates: expect.arrayContaining(["2026-10-01", "2026-10-21", "2026-10-31"]) }));

  const octoberTeam = readTeamUsage("2026-10-01", "2026-10-31");
  expect(octoberTeam).toMatchObject({ partialRequests: true, partialTokens: true, requests: 5, tokens: 500,
    costs: [{ currency: "CNY", apiCost: cost(400), isPartial: true }] });

  // Switching adapter to manual later still checks historical Sub2API gaps in October.
  updateAccount(account.id, { adapter: "manual", baseUrl: null }, { clearCredentials: true });
  expect(readTeamUsage("2026-10-01", "2026-10-31")).toMatchObject({ partialRequests: true, partialTokens: true,
    costs: [{ currency: "CNY", apiCost: cost(400), isPartial: true }] });
}));

it("keeps untracked manual/newapi/oneapi accounts transparent without permanently breaking monthly budgets", () => inWorkspace(1, () => {
  const sub2api = createAccount({ name: "Tracked Sub2API", kind: "relay", adapter: "sub2api" });
  createAccount({ name: "Manual Relay", kind: "relay", adapter: "manual" });
  createAccount({ name: "NewAPI Relay", kind: "relay", adapter: "newapi", baseUrl: "https://newapi.example" });
  createAccount({ name: "OneAPI Relay", kind: "relay", adapter: "oneapi", baseUrl: "https://oneapi.example" });
  const days = usageDates("2026-11-01", "2026-11-03").map((date) => ({ date, requests: 1, tokens: 10, currency: "USD", actualCost: cost(100) }));
  saveUsageScan(sub2api.id, days, "2026-11-03", new Date().toISOString());
  setMonthlyBudget("2026-11", "USD", 500);
  createSubscription({ ...plan, currency: "CNY", priceMinor: 3000 });
  setMonthlyBudget("2026-11", "CNY", 600);

  const bill = readMonthBill("2026-11", "2026-11-03");
  expect(bill.currencies).toMatchObject([
    { currency: "CNY", api: cost(300), subscriptions: cost(300), cost: cost(600), partial: false, remaining: 0, state: "limit" },
    { currency: "USD", api: null, cost: null, partial: false, state: "unknown" },
  ]);
  expect(bill.rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ title: "Manual Relay", untracked: true, gap: "该来源未同步实际扣款" }),
    expect.objectContaining({ title: "NewAPI Relay", untracked: true, gap: "该来源未同步实际扣款" }),
    expect.objectContaining({ title: "OneAPI Relay", untracked: true, gap: "该来源未同步实际扣款" }),
  ]));
}));

it("aligns mid-month archived Sub2API spend between homepage usage overview and monthly bill without flagging post-archive dates", () => inWorkspace(1, () => {
  const relay = createAccount({ name: "Archived Mid-Month", kind: "relay", adapter: "sub2api" });
  saveUsageScan(relay.id, [
    { date: "2026-11-01", requests: 2, tokens: 20, actualCost: cost(200), currency: "USD" },
    { date: "2026-11-02", requests: 3, tokens: 30, actualCost: cost(300), currency: "USD" },
  ], "2026-11-02", "2026-11-02T12:00:00Z");
  vi.setSystemTime(new Date("2026-11-02T14:00:00Z"));
  archiveAccount(relay.id);

  const today = "2026-11-05";
  const bill = readMonthBill("2026-11", today);
  const overviewAccounts = listOverviewUsageAccounts("2026-10-01", today);
  const usage = summarizeUsage(today, overviewAccounts.map(({ id, name, adapter, createdAt, archivedAt, firstDate }) => ({
    id,
    name,
    createdDate: dateInTimezone(new Date(createdAt), ANALYTICS_TIMEZONE),
    archivedDate: archivedAt ? dateInTimezone(new Date(archivedAt), ANALYTICS_TIMEZONE) : null,
    active: adapter === "sub2api",
    firstDate,
    days: readAnalyticsDays(id, "2026-10-01", today),
  })));
  const monthPeriod = usage.periods.find((p) => p.period === "month")!;
  expect(monthPeriod.costs).toEqual([["USD", cost(500)]]);
  expect(bill.currencies).toMatchObject([{ currency: "CNY", api: cost(500), partial: false }]);
  expect(monthPeriod.coverage.gaps.flatMap((g) => g.issues.missingDay ?? [])).toEqual([]);
}));

it("detects tail-only backfill gaps in team usage and prevents switched-away adapters from polluting subsequent bills or overview coverage", () => inWorkspace(1, () => {
  vi.setSystemTime(new Date("2026-11-02T12:00:00.000Z"));
  const tailOnly = createAccount({ name: "Tail Backfill", kind: "relay", adapter: "sub2api" });
  saveUsageScan(tailOnly.id, [{ date: "2026-10-31", requests: 4, tokens: 400, actualCost: cost(200), currency: "USD" }], "2026-11-02", new Date().toISOString());

  // Backfilling only the last day of October must still mark October partial in team usage, while leaving September unaffected and Oct 31 complete.
  expect(readTeamUsage("2026-10-01", "2026-10-31")).toMatchObject({
    partialRequests: true,
    partialTokens: true,
    requests: 4,
    tokens: 400,
    costs: [{ currency: "CNY", apiCost: cost(200), isPartial: true }],
  });
  expect(readTeamUsage("2026-09-01", "2026-09-30")).toMatchObject({ partialRequests: false, partialTokens: false, costs: [] });
  expect(readTeamUsage("2026-10-31", "2026-10-31")).toMatchObject({
    partialRequests: false,
    partialTokens: false,
    costs: [{ currency: "CNY", apiCost: cost(200), isPartial: false }],
  });

  // Switching an account with October Sub2API rows to glmcoding must NOT pollute November bills or trigger November missingDay overview gaps.
  updateAccount(tailOnly.id, { adapter: "glmcoding", baseUrl: null }, { clearCredentials: true });
  const novBill = readMonthBill("2026-11", "2026-11-05");
  expect(novBill.rows.map((r) => r.title)).not.toContain("Tail Backfill");

  const overviewAccounts = listOverviewUsageAccounts("2026-10-01", "2026-11-05");
  const usage = summarizeUsage("2026-11-05", overviewAccounts.map(({ id, name, adapter, createdAt, archivedAt, firstDate }) => ({
    id,
    name,
    createdDate: dateInTimezone(new Date(createdAt), ANALYTICS_TIMEZONE),
    archivedDate: archivedAt ? dateInTimezone(new Date(archivedAt), ANALYTICS_TIMEZONE) : null,
    active: adapter === "sub2api",
    firstDate,
    days: readAnalyticsDays(id, "2026-10-01", "2026-11-05"),
  })));
  const novPeriod = usage.periods.find((p) => p.period === "month")!;
  expect(novPeriod.coverage.gaps).toEqual([]);
  expect(usage.previousMonth.coverage.reported).toBe(1);
}));

it("skips one month or stops a currency until the next setting without erasing previous limits", () => inWorkspace(1, () => {
  const bill = (month: string) => readMonthBill(month, "2027-05-01");
  const limit = (month: string) => resolveBudgetFor(bill(month), "CNY").limitMinor;
  setMonthlyBudget("2026-10", "CNY", 50000);
  setMonthlyBudget("2026-11", "CNY", 80000);
  setMonthlyBudget("2026-11", "USD", 12000);
  setMonthlyBudget("2027-04", "CNY", 70000);
  setMonthlyBudget("2026-11", "CNY", null);
  expect(limit("2026-11")).toBeNull();
  expect(limit("2026-12")).toBe(80000);
  setMonthlyBudget("2026-12", "CNY", null);
  expect(limit("2026-12")).toBeNull();
  expect(effectiveBillCurrencies(bill("2027-01"))).toMatchObject([{ currency: "CNY", budgetMinor: 80000 }, { currency: "USD", budgetMinor: 12000 }]);
  setMonthlyBudget("2027-01", "CNY", null, true);
  expect(limit("2026-10")).toBe(50000);
  expect(limit("2027-03")).toBeNull();
  expect(limit("2027-04")).toBe(70000);
  expect(resolveBudgetFor(bill("2027-03"), "USD")).toEqual({ limitMinor: 12000, inheritedFrom: "2026-11" });
  expect(() => setMonthlyBudget("2027-01", "CNY", -1)).toThrow();
  expect(limit("2027-03")).toBeNull();
  setMonthlyBudget("2027-01", "CNY", 42000);
  expect(limit("2027-03")).toBe(42000);
}));

it("exposes inherited prior-month budgets and supports restoring or permanently deleting archived subscriptions", () => inWorkspace(1, () => {
  setMonthlyBudget("2026-10", "CNY", 50000);
  const novBill = readMonthBill("2026-11", "2026-11-10");
  expect(novBill.inheritedBudgets).toEqual([{ currency: "CNY", limitMinor: 50000, fromMonth: "2026-10" }]);

  // Setting an explicit November budget overrides inheritance cleanly
  setMonthlyBudget("2026-11", "CNY", 80000);
  expect(readMonthBill("2026-11", "2026-11-10").inheritedBudgets).toBeUndefined();
  expect(readMonthBill("2026-12", "2026-12-05").inheritedBudgets).toEqual([{ currency: "CNY", limitMinor: 80000, fromMonth: "2026-11" }]);

  // Stopping inheritance never erases history.
  setMonthlyBudget("2026-12", "CNY", null, true);
  expect(readMonthBill("2026-12", "2026-12-05").inheritedBudgets).toBeUndefined();
  expect(resolveBudgetFor(readMonthBill("2026-11", "2026-12-05"), "CNY").limitMinor).toBe(80000);
  expect(resolveBudgetFor(readMonthBill("2026-10", "2026-12-05"), "CNY").limitMinor).toBe(50000);

  // Archive -> restore -> archive -> permanently delete subscription lifecycle
  const sub = createSubscription({ ...plan, name: "Gemini 合租", currency: "CNY", priceMinor: 3500 });
  expect(deleteSubscriptionPermanently(sub.id)).toBe(false); // active cannot be hard-deleted
  archiveSubscription(sub.id);
  expect(listSubscriptions(false)).toHaveLength(0);
  const restored = restoreSubscription(sub.id);
  expect(restored?.archivedAt).toBeNull();
  expect(listSubscriptions(false)).toHaveLength(1);
  archiveSubscription(sub.id);
  expect(deleteSubscriptionPermanently(sub.id)).toBe(true);
  expect(listSubscriptions(true)).toHaveLength(0);
}));

it("excludes closed pauses and only undoes the most recent mistaken archive", () => inWorkspace(1, () => {
  const id = createSubscription(plan).id;
  const on = (day: number) => vi.setSystemTime(new Date(`2026-11-${day}T01:00:00Z`));
  const amount = () => readMonthBill("2026-11", "2026-11-30").currencies[0].subscriptions;
  on(11); archiveSubscription(id);
  on(21); restoreSubscription(id);
  expect(amount()).toBe(cost(2000));
  expect(readTeamUsage("2026-11-11", "2026-11-20").costs).toEqual([]);
  on(22); archiveSubscription(id);
  on(24); restoreSubscription(id, true);
  expect(amount()).toBe(cost(2000));
  on(25); archiveSubscription(id);
  on(28); restoreSubscription(id);
  expect(amount()).toBe(cost(1700));
  expect(getDb().prepare("PRAGMA foreign_key_check").all()).toEqual([]);
}));

it("keeps the original backfill when creation-day terms change", () => inWorkspace(1, () => {
  const id = createSubscription({ ...plan, renewDate: "2026-11-15" }).id;
  const before = readMonthBill("2026-10", "2026-11-01").currencies;
  expect(before[0].subscriptions).toBeGreaterThan(0);
  updateSubscription(id, { priceMinor: 6000, currency: "CNY" });
  expect(readMonthBill("2026-10", "2026-11-01").currencies).toEqual(before);
  expect(readMonthBill("2026-11", "2026-11-01").currencies[0].subscriptions).toBe(cost(200));
}));

it("supports explicit historical starts and idempotent payment retries", () => inWorkspace(1, () => {
  createSubscription({ ...plan, priceMinor: 3100, billingStart: "2026-10-30" });
  const payment = { title: "Test", kind: "subscription" as const, amountMinor: 100, paidOn: "2026-10-30", currency: "USD" };
  const key = crypto.randomUUID();
  expect(saveCashEntry(payment, undefined, key)).toBe(true);
  expect(saveCashEntry(payment, undefined, key)).toBe(true);
  const report = readMonthBill("2026-10", "2026-11-01");
  expect(report.currencies[0].subscriptions).toBe(cost(200));
  expect(report.cash).toHaveLength(1);
}));

it("carries manual balances but not yesterday’s consumption into a new day", () => inWorkspace(1, () => {
  const { id } = createAccount({ name: "Manual", kind: "relay", adapter: "manual" });
  for (const date of ["2026-09-11", "2026-10-26", "2026-10-27", "2026-11-01"]) {
    vi.setSystemTime(new Date(date + "T06:00:00Z"));
    saveManualAccountUsage(id, { consumedQuota: 0, balanceQuota: 500, remainingQuota: 12 });
  }
  vi.setSystemTime(new Date("2026-11-02T06:00:00Z"));
  expect(getAccount(id)?.usage).toMatchObject({ consumedQuota: null, balanceQuota: 500, planRemainingQuota: 12, status: "stale" });
  expect(recentUsageDays(id).map((day) => day.usageDate)).toEqual(["2026-11-01", "2026-10-27"]);
}));

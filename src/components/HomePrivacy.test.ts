import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { FinanceSummary } from "./FinanceSummary";
import { AmountsPrivacyProvider, HomePrivacy, useAmountsHidden, useAmountsHiddenControl, type AmountsHiddenControl } from "./HomePrivacy";
import { SubscriptionsPanel } from "./SubscriptionsPanel";
import { ResourceBoard } from "./ResourceBoard";
import { UsageOverview } from "./UsageOverview";
import { ModelEfficiency } from "./ModelEfficiency";
import { SiteModelBoard } from "./SiteModelBoard";
import { Sub2ApiDetails } from "./Sub2ApiUsage";
import { DshSnapshot } from "./DshSnapshot";
import { PiSnapshot } from "./PiSnapshot";
import { WorkbuddySnapshot } from "./WorkbuddySnapshot";
import type { AnalyticsDay } from "@/lib/usage-analytics";
import { emptyResources, type Resources } from "@/lib/resources";
import type { Subscription } from "@/lib/types";
import { minorToCost, summarizeBill, type MonthBill } from "@/lib/finance";
import { summarizeUsage } from "@/lib/usage-overview";

it("removes monetary values, credits and cost controls from the home markup while retaining usage and quota", () => {
  const today = "2026-12-15";
  const sampledAt = `${today}T00:00:00.000Z`;
  const now = Date.parse(sampledAt);
  const usage = summarizeUsage(today, [{ id: 1, name: "Relay", createdDate: today, days: [{ date: today, currency: "USD",
    actualCost: minorToCost(14783), requests: 37, tokens: 1225, sampledAt, modelsCurrent: false, modelsCheckedOn: null, models: [] }] }]);
  const rows: MonthBill["rows"] = [{ key: "1", title: "Sub", kind: "subscription", currency: "CNY", dates: [], gap: "", amount: minorToCost(6739) }];
  const bill: MonthBill = { month: "2026-12", start: "2026-12-01", end: today, today, cash: [], rows,
    currencies: summarizeBill(rows, [], [{ currency: "CNY", limitMinor: 97000 }]) };
  const common = { version: 1, mode: "local", sampledAt, eventId: "fixture", deviceId: "test" } as const;
  const base = { windowDays: 7, sessionsScanned: 1, sessionsIncluded: 1, sessionsIgnored: 0, allowedProviders: [], ignoredProviders: [] };
  const data: Resources = {
    ...emptyResources,
    sharedQuotas: [{ poolId: 1, modelPool: "gemini", poolName: "Shared", memberCount: 2, lastSyncedAt: sampledAt, sampledAt,
      tokenActive: true, cnyRate: 6.7, myWeeklyRequests: 9, activeWeekly: null, active5h: { remainingPercent: 62, usedPercent: 38,
        resetAt: new Date(now + 60_000).toISOString(), sampledAt, mySharePercent: 55, myAttributedQuotaPercent: 22, myCostUsd: 381.49, isComplete: true } }],
    personalCodex: { report: { ...common, quota: { plan: "plus", limits: [], credits: { balance: "592.56", unlimited: false } } } },
    personalWorkbuddy: { report: { ...common, quota: { planLabel: null, creditsToday: 87.63, creditsWindow: 97.65, windowDays: 7, contextTokens: null, contextWindow: null } } },
    personalDsh: { report: { ...common, summary: { ...base, estimatedCostTodayCny: 27.17, estimatedCostWindowCny: 74.21 } } },
    personalPi: { report: { ...common, mode: "mock", summary: { ...base, estimatedCostTodayUsd: 94.32, estimatedCostWindowUsd: 123.69 } } },
  };
  const resources = createElement(ResourceBoard, { data, now, refresh: async () => {}, onRefresh: () => {}, refreshing: new Set<number>() });
  const billing = createElement(FinanceSummary, { bill, home: true });
  const render = (value: boolean) => renderToStaticMarkup(createElement(HomePrivacy, { value }, createElement(UsageOverview, { usage, resources, billing, alerts: [] })));
  const visible = render(false);
  const hidden = render(true);
  for (const amount of ["147.83", "67.39", "970.00", "381.49", "592.56", "87.63", "97.65", "27.17", "74.21", "94.32", "123.69"]) {
    expect(visible).toContain(amount);
    expect(hidden).not.toContain(amount);
  }
  expect(hidden).not.toContain(">实扣</button>");
  expect(hidden).toContain("37 次");
  expect(hidden).toContain("62%");
  expect(hidden).toContain("••••");
});

const subscription: Subscription = {
  id: 1, accountId: null, name: "Sub", priceMinor: 12345, pricingUpdatedAt: null, currency: "CNY",
  billingCycle: "monthly", renewDate: "2027-01-15", autoRenew: true, manualUsed: "", manualUpdatedAt: null,
  notes: "", archivedAt: null, createdAt: "2026-12-01T00:00:00.000Z",
};

function financeBill(): MonthBill {
  const rows: MonthBill["rows"] = [
    { key: "api", title: "Relay", kind: "api", currency: "CNY", dates: [], gap: "", amount: minorToCost(4567) },
    { key: "sub", title: "Sub", kind: "subscription", currency: "CNY", dates: [], gap: "", amount: minorToCost(6739), subscriptionId: 1 },
  ];
  const cash: MonthBill["cash"] = [
    { id: 1, paidOn: "2026-12-10", title: "Sub", kind: "subscription", currency: "CNY", amountMinor: 8912, subscriptionId: 1 },
  ];
  return { month: "2026-12", start: "2026-12-01", end: "2026-12-15", today: "2026-12-15", cash, rows,
    currencies: summarizeBill(rows, cash, [{ currency: "CNY", limitMinor: 97000 }]) };
}

it("masks subscription prices, shares, payments and the monthly estimate in the ledger", () => {
  const bill = financeBill();
  const panel = createElement(SubscriptionsPanel, {
    catalog: { accounts: [], subscriptions: [subscription] }, today: bill.today, month: bill.month, bill,
    loading: false, onChange: async () => {}, onRecordPayment: () => {}, onEditPayment: () => {},
    onDeletePayment: () => {}, paymentPending: false,
  });
  const render = (value: boolean) => renderToStaticMarkup(createElement(HomePrivacy, { value }, panel));
  const visible = render(false);
  const hidden = render(true);
  for (const amount of ["123.45", "67.39", "89.12"]) {
    expect(visible).toContain(amount);
    expect(hidden).not.toContain(amount);
  }
  expect(hidden).toContain("•••• / 月");
  expect(hidden).toContain("当月分摊 ••••");
  expect(hidden).toContain("已登记实付 ••••");
});

it("masks the non-home finance summary (cash paid, API cost, shares, monthly estimate)", () => {
  const bill = financeBill();
  const summary = createElement(FinanceSummary, { bill, subscriptions: [subscription] });
  const render = (value: boolean) => renderToStaticMarkup(createElement(HomePrivacy, { value }, summary));
  const visible = render(false);
  const hidden = render(true);
  for (const amount of ["45.67", "67.39", "89.12", "123.45", "970.00"]) {
    expect(visible).toContain(amount);
    expect(hidden).not.toContain(amount);
  }
  expect(hidden).toContain("••••");
});

it("defaults the control to hidden with no-op toggles outside a provider", () => {
  let control: AmountsHiddenControl | undefined;
  function Probe() {
    control = useAmountsHiddenControl();
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  expect(control?.hidden).toBe(true);
  expect(() => { control?.toggle(); control?.setHidden(false); }).not.toThrow();
});

it("provides both the boolean and the control from AmountsPrivacyProvider", () => {
  let control: AmountsHiddenControl | undefined;
  let booleanHidden: boolean | undefined;
  function Probe() {
    control = useAmountsHiddenControl();
    booleanHidden = useAmountsHidden();
    return null;
  }
  // Server rendering uses the safe snapshot: hidden until the client reads
  // the stored preference, so amounts never flash on first paint.
  renderToStaticMarkup(createElement(AmountsPrivacyProvider, { workspaceId: 7 }, createElement(Probe)));
  expect(control?.hidden).toBe(true);
  expect(booleanHidden).toBe(true);
  expect(typeof control?.toggle).toBe("function");
  expect(typeof control?.setHidden).toBe("function");
});

it("masks model cost and per-million cost in the usage model breakdown", () => {
  const scaled = 14_783_000_000; // 147.83 at SUB2API_MONEY_SCALE
  const days: AnalyticsDay[] = [{
    date: "2026-12-15", sampledAt: "", currency: "USD", actualCost: scaled, tokens: 1_000_000, requests: 10,
    modelsCurrent: true, modelsCheckedOn: "2026-12-15",
    models: [{ model: "example", currency: "USD", tokens: 1_000_000, requests: 10, actualCost: scaled,
      inputTokens: null, outputTokens: 0, cacheCreationTokens: null, cacheReadTokens: 0 }],
  }];
  const panel = createElement(ModelEfficiency, {
    days, selected: null, metric: "actualCost", currency: "USD", clear: () => {},
  });
  const render = (value: boolean) => renderToStaticMarkup(createElement(HomePrivacy, { value }, panel));
  expect(render(false)).toContain("147.83");
  const hidden = render(true);
  expect(hidden).not.toContain("147.83");
  expect(hidden).toContain("••••");
  expect(hidden).toContain("example");
});

it("masks Sub2API key totals and daily actual cost in account details", () => {
  const usage = {
    status: "ok" as const, sampledAt: null,
    snapshot: {
      currency: "USD", walletBalance: null, today: null,
      total: { requests: 10, tokens: 1000, actualCost: 14_783_000_000 },
      days: [{ date: "2026-12-15", requests: 3, tokens: 300, actualCost: 6_739_000_000 }],
    },
  };
  const panel = createElement(Sub2ApiDetails, { usage });
  const render = (value: boolean) => renderToStaticMarkup(createElement(HomePrivacy, { value }, panel));
  const visible = render(false);
  expect(visible).toContain("147.83");
  expect(visible).toContain("67.39");
  const hidden = render(true);
  expect(hidden).not.toContain("147.83");
  expect(hidden).not.toContain("67.39");
  expect(hidden).toContain("••••");
});

it("masks estimated spend and credits in the connector detail snapshots", () => {
  const sampledAt = "2026-12-15T00:00:00.000Z";
  const now = Date.parse(sampledAt);
  const common = { version: 1, mode: "local", sampledAt, eventId: "fixture", deviceId: "test" } as const;
  const base = { windowDays: 7, sessionsScanned: 1, sessionsIncluded: 1, sessionsIgnored: 0, allowedProviders: [], ignoredProviders: [] };
  const panels = [
    createElement(DshSnapshot, { now, report: { ...common, summary: { ...base, estimatedCostTodayCny: 27.17, estimatedCostWindowCny: 74.21 } } }),
    createElement(PiSnapshot, { now, report: { ...common, mode: "mock", summary: { ...base, estimatedCostTodayUsd: 94.32, estimatedCostWindowUsd: 123.69 } } }),
    createElement(WorkbuddySnapshot, { now, report: { ...common, quota: { planLabel: null, creditsToday: 87.63, creditsWindow: 97.65, windowDays: 7, contextTokens: null, contextWindow: null } } }),
  ];
  for (const panel of panels) {
    const render = (value: boolean) => renderToStaticMarkup(createElement(HomePrivacy, { value }, panel));
    const visible = render(false);
    const hidden = render(true);
    for (const amount of ["27.17", "74.21", "94.32", "123.69", "87.63", "97.65"]) {
      if (visible.includes(amount)) expect(hidden).not.toContain(amount);
    }
    expect(hidden).toContain("••••");
  }
});

it("disables the site model board cost metrics while amounts are hidden", () => {
  const render = (value: boolean) => renderToStaticMarkup(
    createElement(HomePrivacy, { value }, createElement(SiteModelBoard)),
  );
  expect(render(false)).not.toContain("金额隐藏中");
  const hidden = render(true);
  expect(hidden).toContain("金额隐藏中：API 实扣与估算费用指标已停用");
  expect(hidden).toContain("金额隐藏中，显示金额后可查看");
});

it("uses all DeepSeek devices for today's estimate and discards the previous day's device summary", () => {
  const sampledAt = "2026-12-14T17:00:00.000Z";
  const today = Date.parse(sampledAt);
  const summary = { windowDays: 31, sessionsScanned: 1, sessionsIncluded: 1, sessionsIgnored: 0,
    allowedProviders: [], ignoredProviders: [], estimatedCostTodayCny: 1.25, estimatedCostWindowCny: 1.25 };
  const row = { date: "2026-12-15", provider: "deepseek-official", model: "test", requests: 20, totalTokens: 200,
    uncachedInputTokens: 100, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens: 100, estimatedCostCny: 1.25 };
  const report = { version: 1, mode: "local", sampledAt, eventId: "fixture", deviceId: "test", summary } as const;
  const markup = (now: number, usage?: typeof row[]) => renderToStaticMarkup(
    createElement(DshSnapshot, { report: { ...report, usage }, now, compact: true }));
  expect(markup(today, [row, { ...row, model: "test-2" }])).toContain("今日 ¥2.50");
  expect(markup(today, [])).not.toContain("今日 ¥1.25");
  expect(markup(today + 86400000)).not.toContain("今日 ¥1.25");
});

import { describe, expect, it } from "vitest";
import {
  aggregateSiteModelUsage,
  aggregateSiteModelReport,
  describeDelta,
  normalizeModelKey,
  siteMetricPrevious,
  siteMetricValue,
  siteModelRanges,
  type SiteModelUsageRecord,
} from "@/lib/site-model-usage";

function record(overrides: Partial<SiteModelUsageRecord> & Pick<SiteModelUsageRecord, "model" | "date">): SiteModelUsageRecord {
  return {
    userId: 1,
    requests: 1,
    tokens: 10,
    source: "sub2api",
    ...overrides,
  };
}

describe("normalizeModelKey", () => {
  it("merges casing and repeated whitespace while ignoring surrounding blanks", () => {
    expect(normalizeModelKey("  GPT-5.3   Codex ")).toBe("gpt-5.3 codex");
    expect(normalizeModelKey("gpt-5.3 codex")).toBe("gpt-5.3 codex");
    expect(normalizeModelKey("   ")).toBe("");
  });
});

describe("siteModelRanges", () => {
  it("aligns elapsed days by default, with a full period option and month-end clamping", () => {
    const ranges = siteModelRanges("month", "2026-12-06", "2026-12-06");
    expect(ranges).toMatchObject({
      start: "2026-12-01",
      end: "2026-12-06",
      previousStart: "2026-11-01",
      previousEnd: "2026-11-06",
    });
    expect(ranges.dates).toEqual([
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
      "2026-12-04",
      "2026-12-05",
      "2026-12-06",
    ]);
    expect(siteModelRanges("month", "2026-12-06", "2026-12-06", "full").previousEnd).toBe("2026-11-30");
    expect(siteModelRanges("month", "2024-03-31", "2024-03-31").previousEnd).toBe("2024-02-29");
    expect(siteModelRanges("week", "2026-12-08", "2026-12-08").previousEnd).toBe("2026-12-01");
  });

  it("uses a full Monday-start week and the week before it", () => {
    const ranges = siteModelRanges("week", "2026-12-06", "2026-12-06");
    expect(ranges).toMatchObject({ start: "2026-11-30", end: "2026-12-06", previousStart: "2026-11-23", previousEnd: "2026-11-29" });
    expect(ranges.dates).toHaveLength(7);
  });

  it("compares a single day with the day before", () => {
    const ranges = siteModelRanges("day", "2026-12-06", "2026-12-06");
    expect(ranges).toMatchObject({ start: "2026-12-06", end: "2026-12-06", previousStart: "2026-12-05", previousEnd: "2026-12-05" });
    expect(ranges.dates).toEqual(["2026-12-06"]);
  });
});

describe("aggregateSiteModelUsage", () => {
  it("keeps retired models in the prior baseline only and excludes later days and hidden costs", () => {
    const ranges = siteModelRanges("month", "2026-12-12", "2026-12-12");
    const { rows, previousTotals } = aggregateSiteModelReport([
      record({ model: "old", date: "2026-11-01", requests: 100, costAmount: 22, costCurrency: "USD" }),
      record({ model: "active", date: "2026-11-12", requests: 100, userId: 2, costAmount: 44, costCurrency: "USD" }),
      record({ model: "active", date: "2026-11-13", requests: 300, costAmount: 55, costCurrency: "USD" }),
      record({ model: "active", date: "2026-12-11", requests: 200 }),
      record({ model: "empty", date: "2026-12-12", requests: 0, tokens: 0 }),
    ], { ...ranges, hiddenSpendIds: new Set([2]) });
    expect(rows).toMatchObject([{ model: "active", requests: 200, previous: { requests: 100, costs: {} } }]);
    expect(previousTotals).toMatchObject({ requests: 200, costs: { USD: 22 } });
  });

  it("merges model names across sources and picks the most common spelling", () => {
    const rows = aggregateSiteModelUsage([
      record({ model: "GPT-5.3 Codex", date: "2026-12-01", requests: 10, tokens: 100, userId: 1 }),
      record({ model: "GPT-5.3 Codex", date: "2026-12-02", requests: 5, tokens: 50, userId: 1 }),
      record({ model: "gpt-5.3 codex", date: "2026-12-02", requests: 1, tokens: 10, userId: 2, source: "codex" }),
      record({ model: "gemini-4-neon", date: "2026-12-02", requests: 3, tokens: 30, source: "gemini", userId: 2 }),
    ], { start: "2026-12-01", dates: ["2026-12-01", "2026-12-02"] });

    expect(rows.map(({ model }) => model)).toEqual(["GPT-5.3 Codex", "gemini-4-neon"]);
    const merged = rows[0]!;
    expect(merged).toMatchObject({ requests: 16, tokens: 160, userCount: 2 });
    expect(merged.sources).toEqual(["codex", "sub2api"]);
  });

  it("splits previous-period totals and fills missing daily points with zeros", () => {
    const [row] = aggregateSiteModelUsage([
      record({ model: "claude-sonnet", date: "2026-11-30", requests: 4, tokens: 40 }),
      record({ model: "claude-sonnet", date: "2026-12-01", requests: 6, tokens: 60 }),
    ], { start: "2026-12-01", dates: ["2026-12-01", "2026-12-02"] });

    expect(row?.previous).toEqual({ requests: 4, tokens: 40, costs: {}, estimatedCosts: {} });
    expect(row?.daily).toEqual([
      { date: "2026-12-01", requests: 6, tokens: 60, costs: {}, estimatedCosts: {} },
      { date: "2026-12-02", requests: 0, tokens: 0, costs: {}, estimatedCosts: {} },
    ]);
  });

  it("keeps currencies separate for models and members", () => {
    const [row] = aggregateSiteModelUsage([
      record({ model: "deepseek", date: "2026-12-01", requests: 1, costCurrency: "CNY", costAmount: 100_000_000 }),
      record({ model: "deepseek", date: "2026-12-01", requests: 1, costCurrency: "USD", costAmount: 50_000_000, userId: 2 }),
    ], { start: "2026-12-01", dates: ["2026-12-01"] });

    expect(row?.costs).toEqual({ CNY: 100_000_000, USD: 50_000_000 });
    expect(row?.members.find(({ userId }) => userId === 2)?.costs).toEqual({ USD: 50_000_000 });
  });

  it("separates actual and estimated costs and honors hidden spend in every aggregate", () => {
    const dates = ["2026-12-01"];
    const records = ["2026-11-30", ...dates].flatMap((date) => [
      record({ date, model: "shared", userId: 1, costCurrency: "USD", costAmount: 11 }),
      record({ date, model: "shared", userId: 1, source: "gemini", costCurrency: "USD", costAmount: 7 }),
      record({ date, model: "shared", userId: 2, costCurrency: "USD", costAmount: 55 }),
      record({ date, model: "shared", userId: 2, source: "pi", costCurrency: "USD", costAmount: 99 }),
    ]);
    const [row] = aggregateSiteModelUsage(records, { start: dates[0], dates, hiddenSpendIds: new Set([2]) });
    const visible = { requests: 4, tokens: 40, costs: { USD: 11 }, estimatedCosts: { USD: 7 } };
    expect(row).toMatchObject({ ...visible, previous: visible, daily: [{ date: dates[0], ...visible }] });
    expect(row.members.find((m) => m.userId === 2)).toMatchObject({ requests: 2, tokens: 20, costs: {}, estimatedCosts: {} });
    expect(siteMetricValue(row, "estimatedCost", "USD")).toBe(7);
    expect(siteMetricPrevious(row, "estimatedCost", "USD")).toBe(7);
  });

  it("counts active members only, caps member lists, and keeps top token leaders", () => {
    const rows = aggregateSiteModelUsage([
      record({ model: "kimi", date: "2026-12-01", requests: null, tokens: 5, userId: 1 }),
      record({ model: "kimi", date: "2026-12-01", requests: 2, tokens: null, userId: 2 }),
      record({ model: "kimi", date: "2026-12-01", requests: 1, tokens: 1, userId: 3 }),
      record({ model: "kimi", date: "2026-12-01", requests: 0, tokens: 0, userId: 4 }),
    ], { start: "2026-12-01", dates: ["2026-12-01"], memberLimit: 2 });

    expect(rows[0]).toMatchObject({ requests: 3, tokens: 6, userCount: 3 });
    expect(rows[0]?.members.map(({ userId }) => userId)).toEqual([2, 3, 1]);
  });

  it("retains top visible spenders per cost metric and currency even beyond the request member cap", () => {
    const [row] = aggregateSiteModelUsage([
      record({ model: "gpt-5", date: "2026-12-01", requests: 100, tokens: 1000, userId: 1, costCurrency: "USD", costAmount: 10 }),
      record({ model: "gpt-5", date: "2026-12-01", requests: 90, tokens: 900, userId: 2, costCurrency: "USD", costAmount: 20 }),
      record({ model: "gpt-5", date: "2026-12-01", requests: 5, tokens: 50, userId: 3, costCurrency: "USD", costAmount: 999 }),
      record({ model: "gpt-5", date: "2026-12-01", requests: 2, tokens: 20, userId: 4, source: "gemini", costCurrency: "USD", costAmount: 500 }),
    ], { start: "2026-12-01", dates: ["2026-12-01"], memberLimit: 2, hiddenSpendIds: new Set([1, 2]) });

    expect(row?.members.map(({ userId }) => userId)).toEqual([1, 2, 3, 4]);
    expect(row?.costs).toEqual({ USD: 999 });
    expect(row?.estimatedCosts).toEqual({ USD: 500 });
  });

  it("does not leak previous-period-only sources into current-period source badges", () => {
    const [row] = aggregateSiteModelUsage([
      record({ model: "claude-sonnet", date: "2026-11-30", requests: 4, tokens: 40, source: "pi" }),
      record({ model: "claude-sonnet", date: "2026-12-01", requests: 6, tokens: 60, source: "sub2api" }),
    ], { start: "2026-12-01", dates: ["2026-12-01"] });

    expect(row?.sources).toEqual(["sub2api"]);
  });
});

describe("metrics and deltas", () => {
  const row = aggregateSiteModelUsage([
    record({ model: "m", date: "2026-12-01", requests: 15, tokens: 300, costCurrency: "CNY", costAmount: 150_000_000 }),
    record({ model: "m", date: "2026-11-30", requests: 10, tokens: 100, costCurrency: "CNY", costAmount: 30_000_000 }),
  ], { start: "2026-12-01", dates: ["2026-12-01"] })[0]!;

  it("reads the active metric and treats a missing previous currency as unavailable", () => {
    expect(siteMetricValue(row, "requests")).toBe(15);
    expect(siteMetricValue(row, "tokens")).toBe(300);
    expect(siteMetricValue(row, "actualCost", "CNY")).toBe(150_000_000);
    expect(siteMetricValue(row, "actualCost", "USD")).toBe(0);
    expect(siteMetricPrevious(row, "requests")).toBe(10);
    expect(siteMetricPrevious(row, "actualCost", "CNY")).toBe(30_000_000);
    expect(siteMetricPrevious(row, "actualCost", "USD")).toBeNull();
  });

  it("describes growth, brand-new entries, flat and unavailable periods", () => {
    expect(describeDelta(15, 10)).toEqual({ kind: "percent", value: 50 });
    expect(describeDelta(5, 0)).toEqual({ kind: "new" });
    expect(describeDelta(0, 0)).toEqual({ kind: "flat" });
    expect(describeDelta(5, null)).toEqual({ kind: "unavailable" });
  });
});

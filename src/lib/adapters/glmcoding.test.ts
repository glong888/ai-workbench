import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchJsonExternal } from "@/lib/adapters/http";
import { GlmCodingAdapter, parseGlmCodingModelUsage, parseGlmCodingQuota } from "@/lib/adapters/glmcoding";

vi.mock("@/lib/adapters/http", { spy: true });
const fetchMock = vi.mocked(fetchJsonExternal);
const fiveHour = { type: "TOKENS_LIMIT", unit: 3, number: 5, percentage: 4.5, nextResetTime: 1795002362844 };
const weekly = { type: "TOKENS_LIMIT", unit: 6, number: 1, percentage: 1, nextResetTime: 1795540040983 };
const mcp = { type: "TIME_LIMIT", unit: 5, number: 1, percentage: 12, nextResetTime: 1797127305984, usage: 1000, currentValue: 127, remaining: 873 };
const response = (...limits: unknown[]) => ({ code: 200, success: true, data: { level: "pro", limits } });

afterEach(() => vi.resetAllMocks());

describe("BigModel Coding Plan quota", () => {
  it("reads V2 Pro windows in any order and preserves exact MCP counts", () => {
    const expected = {
      tier: "PRO",
      fiveHour: { usedPercent: 4.5, resetAt: new Date(fiveHour.nextResetTime).toISOString() },
      weekly: { usedPercent: 1, resetAt: new Date(weekly.nextResetTime).toISOString() },
      mcp: { total: 1000, used: 127, remaining: 873, usedPercent: 12, resetAt: new Date(mcp.nextResetTime).toISOString() },
    };
    expect(parseGlmCodingQuota(response(mcp, fiveHour, weekly))).toEqual(expected);
    expect(parseGlmCodingQuota(response(weekly, fiveHour, mcp))).toEqual(expected);
  });

  it("keeps absent quotas unknown and accepts real zero usage", () => {
    const quotas = parseGlmCodingQuota(response({ ...fiveHour, percentage: 0, nextResetTime: 0 }, { ...mcp, unit: 6 }));
    expect(quotas).toEqual({ tier: "PRO", fiveHour: { usedPercent: 0, resetAt: null }, weekly: null, mcp: null });
    expect(parseGlmCodingQuota(response(mcp))).toMatchObject({ fiveHour: null, weekly: null, mcp: { remaining: 873 } });
  });

  it("does not infer quotas from unexpected periods, duplicates or invalid values", () => {
    const data = parseGlmCodingQuota(response(fiveHour, { ...fiveHour, percentage: 98 }, { ...weekly, number: 2 }, { ...mcp, nextResetTime: Number.MAX_SAFE_INTEGER }));
    expect(data).toMatchObject({ fiveHour: null, weekly: null, mcp: { remaining: 873, resetAt: null } });
    expect(() => parseGlmCodingQuota(response({ ...fiveHour, percentage: -1 }, { ...weekly, percentage: "0" }))).toThrow("未返回可识别");
  });

  it("rejects an upstream failure even if its body contains limits", () => {
    expect(() => parseGlmCodingQuota({ ...response(mcp), success: false })).toThrow("未返回有效");
  });

  it("queries the official read-only endpoint using raw authorization", async () => {
    fetchMock.mockResolvedValueOnce({ status: 200, data: response(mcp, fiveHour, weekly) });
    const { capabilities } = await new GlmCodingAdapter().probe({ baseUrl: null }, "fixture-key");
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith("https://open.bigmodel.cn/api/monitor/usage/quota/limit", { headers: { Authorization: "fixture-key" }, cache: "no-store" });
    expect(capabilities).toMatchObject({ fiveHour: true, weekly: true, mcp: true, todayUsage: false });
  });

  it("aggregates hourly GLM model-usage series into daily rows and degrades safely on invalid payloads", () => {
    const parsed = parseGlmCodingModelUsage({
      code: 200,
      success: true,
      data: {
        x_time: ["2026-12-05 10:00", "2026-12-05 11:00", "2026-12-06 09:00", "2026-12-04 00:00"],
        modelCallCount: [5, 7, 3, 0],
        tokensUsage: [100_000, 250_000, 50_000, 0],
      },
    }, "2026-12-04", "2026-12-06");
    expect(parsed).toEqual([
      { date: "2026-12-04", requests: 0, tokens: 0 },
      { date: "2026-12-05", requests: 12, tokens: 350_000 },
      { date: "2026-12-06", requests: 3, tokens: 50_000 },
    ]);

    expect(parseGlmCodingModelUsage({
      code: 200,
      success: true,
      data: { totalUsage: { totalModelCallCount: 9, totalTokensUsage: 88_000 } },
    }, "2026-12-06", "2026-12-06")).toEqual([
      { date: "2026-12-06", requests: 9, tokens: 88_000 },
    ]);

    expect(parseGlmCodingModelUsage({
      code: 200, success: true, data: { x_time: ["2026-12-06"], modelCallCount: [9] },
    }, "2026-12-06", "2026-12-06")).toEqual([{ date: "2026-12-06", requests: 9, tokens: null }]);

    expect(parseGlmCodingModelUsage({ code: 500, success: false }, "2026-12-05", "2026-12-06")).toBeNull();
  });
});

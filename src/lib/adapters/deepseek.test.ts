import { afterEach, describe, expect, it, vi } from "vitest";
import { DeepSeekAdapter, DEEPSEEK_QUOTA_PER_UNIT, parseDeepSeekBalance } from "@/lib/adapters/deepseek";
import type { Account } from "@/lib/types";

const baseAccount: Account = {
  id: 1,
  name: "DeepSeek 官方",
  kind: "relay",
  adapter: "deepseek",
  baseUrl: null,
  currency: "CNY",
  quotaPerUnit: null,
  siteTimezone: "Asia/Shanghai",
  archivedAt: null,
  createdAt: "2026-12-07T00:00:00.000Z",
  credentialKind: "model_key",
  credentialHint: "1234",
  capabilities: {},
  lastOkAt: null,
  usage: null,
  sub2apiUsage: null,
  glmCodingUsage: null,
  codexUsage: null,
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("parseDeepSeekBalance", () => {
  it("picks preferred currency and parses total/granted/topped-up balances", () => {
    const snap = parseDeepSeekBalance(
      {
        is_available: true,
        balance_infos: [
          { currency: "USD", total_balance: "5.00", granted_balance: "0.00", topped_up_balance: "5.00" },
          { currency: "CNY", total_balance: "110.50", granted_balance: "10.50", topped_up_balance: "100.00" },
        ],
      },
      "CNY",
    );
    expect(snap).toEqual({
      isAvailable: true,
      currency: "CNY",
      totalBalance: 110.5,
      grantedBalance: 10.5,
      toppedUpBalance: 100,
    });
  });

  it("handles empty balance_infos without throwing", () => {
    const snap = parseDeepSeekBalance({ is_available: false, balance_infos: [] }, "CNY");
    expect(snap).toEqual({
      isAvailable: false,
      currency: "CNY",
      totalBalance: 0,
      grantedBalance: 0,
      toppedUpBalance: 0,
    });
  });

  it("rejects malformed responses", () => {
    expect(() => parseDeepSeekBalance({ ok: true })).toThrow("格式无效");
  });
});

describe("DeepSeekAdapter", () => {
  it("fetches balance and splits granted balance cleanly", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          is_available: true,
          balance_infos: [
            { currency: "CNY", total_balance: "42.35", granted_balance: "2.35", topped_up_balance: "40.00" },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const adapter = new DeepSeekAdapter();
    const res = await adapter.fetchUsage(baseAccount, "sk-test-deepseek-key");
    expect(res.capabilities).toEqual({ status: true, account: true, todayUsage: false, plan: false });
    expect(res.quotaPerUnit).toBe(DEEPSEEK_QUOTA_PER_UNIT);
    expect(res.balanceQuota).toBe(4235);
    expect(res.planRemainingQuota).toBe(235);
    expect(res.consumedToday).toBeNull();
    expect(res.usedQuota).toBeNull();
    expect(res.planTier).toContain("充值 CNY 40.00");
    expect(res.planTier).toContain("赠金 CNY 2.35");
  });

  it("surfaces clear auth error on 401", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 401 }));
    const adapter = new DeepSeekAdapter();
    await expect(adapter.probe(baseAccount, "sk-bad")).rejects.toThrow("401");
  });
});

import { z } from "zod";
import { bearer, fetchJsonExternal } from "@/lib/adapters/http";
import { emptyCapabilities, type Adapter, type AdapterResult } from "@/lib/adapters/types";
import type { Account } from "@/lib/types";

export const DEEPSEEK_BALANCE_URL = "https://api.deepseek.com/user/balance";
export const DEEPSEEK_QUOTA_PER_UNIT = 100;

const amountField = z.union([z.string(), z.number()]);

const balanceInfoSchema = z.object({
  currency: z.string().trim().min(1).max(16),
  total_balance: amountField,
  granted_balance: amountField.optional(),
  topped_up_balance: amountField.optional(),
});

const balanceResponseSchema = z.object({
  is_available: z.boolean().optional(),
  balance_infos: z.array(balanceInfoSchema),
});

export interface DeepSeekBalanceSnapshot {
  isAvailable: boolean;
  currency: string;
  totalBalance: number;
  grantedBalance: number;
  toppedUpBalance: number;
}

function parseAmount(raw: string | number | undefined): number {
  if (raw === undefined) return 0;
  const parsed = typeof raw === "number" ? raw : Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return parsed;
}

export function parseDeepSeekBalance(payload: unknown, preferredCurrency = "CNY"): DeepSeekBalanceSnapshot {
  const parsed = balanceResponseSchema.safeParse(payload);
  if (!parsed.success) {
    throw new Error("DeepSeek 余额接口返回格式无效");
  }

  const wanted = preferredCurrency.trim().toUpperCase() || "CNY";
  const infos = parsed.data.balance_infos.map((item) => ({
    currency: item.currency.trim().toUpperCase(),
    totalBalance: parseAmount(item.total_balance),
    grantedBalance: parseAmount(item.granted_balance),
    toppedUpBalance: parseAmount(item.topped_up_balance),
  }));

  const picked =
    infos.find((item) => item.currency === wanted) ??
    infos.find((item) => item.currency === "CNY") ??
    infos.find((item) => item.totalBalance > 0) ??
    infos[0] ?? {
      currency: wanted,
      totalBalance: 0,
      grantedBalance: 0,
      toppedUpBalance: 0,
    };

  return {
    isAvailable: parsed.data.is_available ?? picked.totalBalance > 0,
    currency: picked.currency,
    totalBalance: picked.totalBalance,
    grantedBalance: picked.grantedBalance,
    toppedUpBalance: picked.toppedUpBalance,
  };
}

function formatPlanTier(snapshot: DeepSeekBalanceSnapshot): string {
  if (!snapshot.isAvailable) {
    return "余额不足";
  }
  if (snapshot.grantedBalance > 0) {
    return `充值 ${snapshot.currency} ${snapshot.toppedUpBalance.toFixed(2)} + 赠金 ${snapshot.currency} ${snapshot.grantedBalance.toFixed(2)}`;
  }
  return `充值余额 ${snapshot.currency} ${snapshot.toppedUpBalance.toFixed(2)}`;
}

async function requestBalance(secret: string): Promise<unknown> {
  const trimmed = secret.trim();
  if (!trimmed) throw new Error("请填写 DeepSeek 官方 API Key");
  const { status, data } = await fetchJsonExternal(DEEPSEEK_BALANCE_URL, {
    method: "GET",
    headers: bearer(trimmed),
  });
  if (status === 401 || status === 403) {
    throw new Error("DeepSeek API Key 认证失败（401），请确认 Key 有效且未被撤销");
  }
  if (status === 429) {
    throw new Error("DeepSeek 余额接口触发限流（429），请稍后重试");
  }
  if (status < 200 || status >= 300) {
    throw new Error(`DeepSeek 余额接口返回 HTTP ${status}`);
  }
  return data;
}

export class DeepSeekAdapter implements Adapter {
  async probe(account: Account, secret: string) {
    const capabilities = emptyCapabilities();
    const payload = await requestBalance(secret);
    parseDeepSeekBalance(payload, account.currency);
    capabilities.status = true;
    capabilities.account = true;
    return { capabilities, quotaPerUnit: DEEPSEEK_QUOTA_PER_UNIT };
  }

  async fetchUsage(account: Account, secret: string): Promise<AdapterResult> {
    const capabilities = emptyCapabilities();
    const payload = await requestBalance(secret);
    const snapshot = parseDeepSeekBalance(payload, account.currency);
    capabilities.status = true;
    capabilities.account = true;
    return {
      capabilities,
      quotaPerUnit: DEEPSEEK_QUOTA_PER_UNIT,
      balanceQuota: Math.round(snapshot.totalBalance * DEEPSEEK_QUOTA_PER_UNIT),
      usedQuota: null,
      consumedToday: null,
      planRemainingQuota: snapshot.grantedBalance > 0
        ? Math.round(snapshot.grantedBalance * DEEPSEEK_QUOTA_PER_UNIT)
        : null,
      planResetAt: null,
      planTier: formatPlanTier(snapshot),
      currency: snapshot.currency,
    };
  }
}

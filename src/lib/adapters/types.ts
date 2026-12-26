import type { Account, GlmCodingSnapshot, Sub2ApiSnapshot } from "@/lib/types";

export interface AdapterCapabilities {
  status: boolean;
  account: boolean;
  todayUsage: boolean;
  plan: boolean;
}

export interface AdapterResult {
  capabilities: AdapterCapabilities;
  unavailable?: string[];
  quotaPerUnit: number | null;
  balanceQuota: number | null;
  usedQuota: number | null;
  consumedToday: number | null;
  planRemainingQuota: number | null;
  planResetAt: string | null;
  rollingPercent?: number | null;
  rollingResetAt?: string | null;
  weeklyPercent?: number | null;
  weeklyResetAt?: string | null;
  planTier?: string | null;
  currency?: string | null;
  sub2api?: Sub2ApiSnapshot;
  glmCoding?: GlmCodingSnapshot;
}

export interface Adapter {
  probe(account: Account, secret: string): Promise<{ capabilities: AdapterCapabilities; quotaPerUnit: number | null }>;
  fetchUsage(account: Account, secret: string): Promise<AdapterResult>;
}

export function emptyCapabilities(): AdapterCapabilities {
  return { status: false, account: false, todayUsage: false, plan: false };
}

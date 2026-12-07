export type AccountKind = "relay" | "official";
export const adapterNames = ["newapi", "oneapi", "manual", "opencodego", "glmcoding", "sub2api", "codex", "deepseek"] as const;
export type AdapterName = typeof adapterNames[number];
export type CredentialKind = "account_token" | "model_key";

export interface Account {
  id: number;
  name: string;
  kind: AccountKind;
  adapter: AdapterName;
  baseUrl: string | null;
  currency: string;
  quotaPerUnit: number | null;
  siteTimezone: string;
  archivedAt: string | null;
  createdAt: string;
  credentialKind: CredentialKind | null;
  credentialHint: string | null;
  capabilities: Record<string, boolean>;
  lastOkAt: string | null;
  usage: DailyUsage | null;
  sub2apiUsage: Sub2ApiUsage | null;
  glmCodingUsage: GlmCodingUsage | null;
  codexUsage: CodexUsage | null;
}

export interface CodexQuotaWindow {
  usedPercent: number | null;
  durationMinutes: number | null;
  resetAt: string | null;
}

export interface CodexSnapshot {
  tier: string | null;
  limits: { id: string; name: string | null; primary: CodexQuotaWindow | null; secondary: CodexQuotaWindow | null }[];
  credits: { balance: string | null; unlimited: boolean | null } | null;
}

export interface CodexUsage {
  snapshot: CodexSnapshot | null;
  status: "ok" | "partial" | "error";
  sampledAt: string | null;
}

export interface GlmQuotaWindow {
  usedPercent: number | null;
  resetAt: string | null;
}

export interface GlmCodingSnapshot {
  tier: string | null;
  fiveHour: GlmQuotaWindow | null;
  weekly: GlmQuotaWindow | null;
  mcp: (GlmQuotaWindow & { total: number | null; used: number | null; remaining: number | null }) | null;
}

export interface GlmCodingUsage {
  snapshot: GlmCodingSnapshot | null;
  status: "ok" | "partial" | "error";
  sampledAt: string | null;
}

export interface Sub2ApiCounters {
  requests: number | null;
  tokens: number | null;
  actualCost: number | null;
}

export interface Sub2ApiSnapshot {
  currency: string | null;
  walletBalance: number | null;
  today: Sub2ApiCounters | null;
  total: Sub2ApiCounters | null;
  days: (Sub2ApiCounters & { date: string })[];
}

export interface Sub2ApiUsage {
  snapshot: Sub2ApiSnapshot | null;
  status: "ok" | "partial" | "error";
  sampledAt: string | null;
}

export interface DailyUsage {
  accountId: number;
  usageDate: string;
  consumedQuota: number | null;
  balanceQuota: number | null;
  planRemainingQuota: number | null;
  planResetAt: string | null;
  rollingPercent: number | null;
  rollingResetAt: string | null;
  weeklyPercent: number | null;
  weeklyResetAt: string | null;
  planTier: string | null;
  source: string;
  status: string;
  updatedAt: string;
}

export interface Subscription {
  id: number;
  accountId: number | null;
  includedAccountId?: number | null;
  name: string;
  priceMinor: number | null;
  pricingUpdatedAt: string | null;
  currency: string;
  billingCycle: string;
  renewDate: string | null;
  autoRenew: boolean;
  manualUsed: string;
  manualUpdatedAt: string | null;
  notes: string;
  archivedAt: string | null;
  createdAt: string;
}

export interface SyncRun {
  id: number;
  accountId: number;
  trigger: string;
  startedAt: string;
  finishedAt: string | null;
  status: string;
  errorMessage: string | null;
}

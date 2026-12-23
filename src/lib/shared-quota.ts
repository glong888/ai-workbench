import { z } from "zod";

export const SHARED_QUOTA_REPORT_PATH = "/api/shared-quota/report";
export const SHARED_QUOTA_TOKEN_PATTERN = /^aiw_sq_[A-Za-z0-9_-]{43}$/;
export const SHARED_QUOTA_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000;
export const BUCKET_MS = 15 * 60 * 1000;
export const MAX_BUCKETS_PER_REPORT = 1500;
export const MAX_REPORT_BODY_BYTES = 512 * 1024;
export const MAX_BUCKET_AGE_MS = 31 * 24 * 60 * 60 * 1000;
export const REPORT_FRESHNESS_MS = 24 * 60 * 60 * 1000;
export const FUTURE_SKEW_MS = 5 * 60 * 1000;
export const STALE_MEMBER_MS = 30 * 60 * 1000;
export const QUOTA_SYNC_LAG_GRACE_MS = 8 * 60 * 1000;
export const DEFAULT_CNY_RATE = 6.7;

export const modelPools = ["gemini", "claude", "argon"] as const;
export type ModelPool = (typeof modelPools)[number];
export const activeSharedModelPools: readonly ModelPool[] = ["gemini", "argon"];
export function isTrackedSharedPool(pool: ModelPool): boolean {
  return pool === "gemini" || pool === "argon";
}
export const windowKinds = ["5h", "weekly"] as const;
export type WindowKind = (typeof windowKinds)[number];

export const WINDOW_DURATION_MS: Record<WindowKind, number> = {
  "5h": 5 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
};

export const RESET_JITTER_TOLERANCE_MS: Record<WindowKind, number> = {
  "5h": 15 * 60 * 1000,
  weekly: 2 * 60 * 60 * 1000,
};

export const modelPoolLabels: Record<ModelPool, string> = {
  gemini: "Gemini 池",
  claude: "Claude / GPT 池",
  argon: "Argon 独立池",
};

export const windowKindLabels: Record<WindowKind, string> = {
  "5h": "5 小时窗口",
  weekly: "周窗口（7 天）",
};

const timestampSchema = z.string().refine((value) => {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return false;
  return Number.isFinite(Date.parse(value));
}, "无效的时间戳格式");

export const modelPoolSchema = z.enum(modelPools);
export const windowKindSchema = z.enum(windowKinds);

const quotaSources = ["agy-cli-usage", "agy-cli-statusline", "powertools-accounts", "powertools-snapshots", "powertools-quota-samples"] as const;
export type QuotaSource = typeof quotaSources[number] | "manual" | "legacy";
export const quotaSourceLabels: Record<QuotaSource, string> = {
  "agy-cli-usage": "官方 CLI", "agy-cli-statusline": "CLI 状态栏",
  "powertools-accounts": "PowerTools 账号", "powertools-snapshots": "PowerTools 快照",
  "powertools-quota-samples": "PowerTools 采样", manual: "网页校准", legacy: "旧版客户端",
};
const windowState = z.enum(["observed", "not-returned", "unavailable", "expired", "invalid", "ambiguous"]);
export const collectionSchema = z.strictObject({
  usage: z.enum(["ok", "empty", "partial"]),
  cli: z.enum(["ok", "failed", "unavailable", "disabled"]),
  "5h": windowState,
  weekly: windowState,
});
export type CollectionStatus = z.infer<typeof collectionSchema>;
export function missingQuotaLabel(state?: CollectionStatus[WindowKind]) {
  switch (state) {
    case "not-returned": return "官方未返回该窗口";
    case "expired": return "本地快照已过期";
    case "invalid": return "缺少有效比例或重置时间";
    case "ambiguous": return "需确认额度账号";
    case "unavailable": return "未采集到额度";
    default: return "暂无快照";
  }
}

export function usageSyncLabel(status?: CollectionStatus) {
  if (!status) return "";
  return { ok: "用量已上报", empty: "未发现可上报的用量", partial: "用量读取不完整，已保留上次统计" }[status.usage];
}

export const quotaSnapshotInputSchema = z.strictObject({
  modelPool: modelPoolSchema,
  windowKind: windowKindSchema,
  remainingPercent: z.number().finite().min(0).max(100),
  resetAt: timestampSchema,
  observedAt: timestampSchema.optional(),
  source: z.enum(quotaSources).optional(),
  resetEstimated: z.boolean().optional(),
});

export const usageBucketInputSchema = z.strictObject({
  bucketStartMs: z.number().int().nonnegative().refine((value) => value % BUCKET_MS === 0, "时间桶必须按 15 分钟对齐"),
  modelPool: modelPoolSchema,
  model: z.string().trim().min(1).max(80),
  requests: z.number().int().min(0).max(1_000_000),
  inputTokens: z.number().int().min(0).max(10_000_000_000),
  cacheReadTokens: z.number().int().min(0).max(10_000_000_000),
  outputTokens: z.number().int().min(0).max(10_000_000_000),
  costUsd: z.number().finite().min(0).max(100_000),
});

export const sharedQuotaReportSchema = z.strictObject({
  version: z.literal(1),
  deviceId: z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/, "设备标识格式无效"),
  sampledAt: timestampSchema,
  collection: collectionSchema.optional(),
  quota: z.array(quotaSnapshotInputSchema).max(12).optional().default([]),
  buckets: z.array(usageBucketInputSchema).max(MAX_BUCKETS_PER_REPORT).default([]),
}).refine((value) => new Set(value.quota.map(q => `${q.modelPool}:${q.windowKind}`)).size === value.quota.length,
  "同一额度窗口不能重复上报");

export type QuotaSnapshotInput = z.infer<typeof quotaSnapshotInputSchema>;
export type UsageBucketInput = z.infer<typeof usageBucketInputSchema>;
export type SharedQuotaReport = z.infer<typeof sharedQuotaReportSchema>;

// Official Standard API pricing (USD per 1M tokens) matching agy-cost/lib/pricing.mjs standard mode.
// Output includes thinking tokens. Keeping one canonical server table eliminates client promo/standard drift.
interface StandardRate {
  model: string;
  input: number;
  cache: number;
  output: number;
}

const STANDARD_RATES: readonly StandardRate[] = [
  { model: "gemini-4-carbon", input: 4, cache: 0.2, output: 20 },
  { model: "gemini-4-argon", input: 4, cache: 0.2, output: 20 },
  { model: "gemini-4-neon", input: 3, cache: 0.15, output: 15 },
  { model: "gemini-4-hydrogen", input: 1.5, cache: 0.075, output: 7.5 },
  { model: "gemini-4-helium", input: 1.5, cache: 0.075, output: 7.5 },
  { model: "gemini-3-pro", input: 2, cache: 0.2, output: 12 },
  { model: "gemini-3-flash", input: 0.5, cache: 0.05, output: 3 },
  { model: "gemini-2.5-pro", input: 1.25, cache: 0.125, output: 10 },
  { model: "gemini-2.5-flash", input: 0.3, cache: 0.03, output: 2.5 },
  { model: "claude-opus-5-5", input: 4, cache: 0.2, output: 20 },
  { model: "claude-sonnet-5-5", input: 2, cache: 0.1, output: 10 },
  { model: "claude-opus-4-6", input: 5, cache: 0.5, output: 25 },
  { model: "claude-opus-4-5", input: 5, cache: 0.5, output: 25 },
  { model: "claude-sonnet-4-6", input: 3, cache: 0.3, output: 15 },
  { model: "claude-sonnet-4-5", input: 3, cache: 0.3, output: 15 },
  { model: "claude-haiku-4-5", input: 1, cache: 0.1, output: 5 },
];

export function normalizeModelKey(label: string): string {
  const raw = String(label || "").trim();
  if (/orchestrator/i.test(raw)) {
    const claude = raw.match(/claude[\s-]*(opus|sonnet|haiku)[\s-]*(\d+)[.-](\d+)/i);
    if (claude) return `claude-${claude[1].toLowerCase()}-${claude[2]}-${claude[3]}`;
    const gFlash = raw.match(/gemini[\s-]*(\d+(?:\.\d+)?)[\s-]*flash/i);
    if (gFlash) return `gemini-${gFlash[1]}-flash`;
    if (/hydrogen/i.test(raw)) return "gemini-4-hydrogen";
    if (/helium/i.test(raw)) return "gemini-4-helium";
    if (/neon/i.test(raw)) return "gemini-4-neon";
    if (/argon/i.test(raw)) return "gemini-4-argon";
    if (/carbon/i.test(raw)) return "gemini-4-carbon";
    return "gemini-4-carbon";
  }
  return raw
    .toLowerCase()
    .replace(/\([^)]*\)/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/(claude-(?:opus|sonnet|haiku)-\d+)\.(\d+)/, "$1-$2");
}

export function inferModelPool(modelLabel: string, hasArgonPool = false): ModelPool | null {
  const raw = String(modelLabel || "");
  if (/claude|anthropic|gpt|openai|\b3p\b/i.test(raw)) return null;
  if (hasArgonPool && /argon/i.test(raw)) return "argon";
  if (/gemini|orchestrator/i.test(raw)) return "gemini";
  return null;
}

function standardRateKeyCandidates(key: string): string[] {
  const keys = [key];
  if (/^gemini-(carbon|argon|neon|hydrogen|helium)(?=$|-)/.test(key)) {
    keys.push(key.replace(/^gemini-/, "gemini-4-"));
  } else if (/^gemini-4-(carbon|argon|neon|hydrogen|helium)(?=$|-)/.test(key)) {
    keys.push(key.replace(/^gemini-4-/, "gemini-"));
  }
  return keys;
}

export function resolveStandardRate(modelLabel: string): StandardRate | null {
  const rawKey = normalizeModelKey(modelLabel);
  if (!rawKey) return null;
  for (const key of standardRateKeyCandidates(rawKey)) {
    const exact = STANDARD_RATES.find((candidate) => candidate.model === key);
    if (exact) return exact;
    let best: StandardRate | null = null;
    for (const candidate of STANDARD_RATES) {
      if (key.startsWith(`${candidate.model}-`) && (!best || candidate.model.length > best.model.length)) {
        best = candidate;
      }
    }
    if (best) return best;
  }
  return null;
}

export function computeCanonicalBucketCostUsd(bucket: Pick<UsageBucketInput, "model" | "inputTokens" | "cacheReadTokens" | "outputTokens" | "costUsd">): number {
  const rate = resolveStandardRate(bucket.model);
  if (!rate) return roundUsd(bucket.costUsd);
  const cost = (
    bucket.inputTokens * rate.input +
    bucket.cacheReadTokens * rate.cache +
    bucket.outputTokens * rate.output
  ) / 1_000_000;
  return Number.isFinite(cost) && cost >= 0 ? roundUsd(cost) : roundUsd(bucket.costUsd);
}

export function roundUsd(value: number): number {
  return Math.round(Math.max(0, value) * 1_000_000) / 1_000_000;
}

export function roundPct(value: number): number {
  return Math.round(Math.max(0, Math.min(100, value)) * 100) / 100;
}

export function computeCycleStartMs(windowKind: WindowKind, remainingPct: number, resetAtMs: number, sampledAtMs: number): number {
  const duration = WINDOW_DURATION_MS[windowKind];
  if (remainingPct >= 99.95) return sampledAtMs;
  const start = resetAtMs - duration;
  return Number.isFinite(start) && start > 0 ? start : sampledAtMs - duration;
}

export interface StoredCycle {
  id: number;
  poolId: number;
  modelPool: ModelPool;
  windowKind: WindowKind;
  cycleStartMs: number;
  resetAtMs: number;
  remainingPct: number;
  usedPct: number;
  sourceUserId: number | null;
  sourceDeviceId: string | null;
  sampledAt: string;
  sampledAtMs: number;
  source: QuotaSource;
  resetEstimated: boolean;
}

export interface StoredBucket {
  userId: number;
  deviceId: string;
  bucketStartMs: number;
  modelPool: ModelPool;
  model: string;
  requests: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  costUsd: number;
  updatedAt: string;
}

export interface PoolMemberMeta {
  userId: number;
  label: string;
  role: "owner" | "member";
  lastSyncedAt: string | null;
  usageIncomplete?: boolean;
  lastDeviceId: string | null;
  devicesCount: number;
}

export type MemberSyncStatus = "synced" | "stale" | "never" | "partial";

export interface MemberCycleShare {
  userId: number;
  label: string;
  role: "owner" | "member";
  costUsd: number;
  requests: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  totalTokens: number;
  sharePercent: number | null;
  attributedQuotaPercent: number | null;
  lastSyncedAt: string | null;
  syncStatus: MemberSyncStatus;
  models: { model: string; costUsd: number; requests: number; totalTokens: number }[];
}

export interface CycleAttribution {
  cycleId: number | null;
  modelPool: ModelPool;
  windowKind: WindowKind;
  isActive: boolean;
  isFallbackWindow: boolean;
  cycleStartAt: string;
  resetAt: string | null;
  sampledAt: string | null;
  source: QuotaSource | null;
  resetEstimated: boolean;
  remainingPercent: number | null;
  usedPercent: number | null;
  totalCostUsd: number;
  totalRequests: number;
  totalTokens: number;
  estimatedFullCycleUsd: number | null;
  isComplete: boolean;
  pendingMembers: string[];
  members: MemberCycleShare[];
}

export interface ModelPoolView {
  modelPool: ModelPool;
  active5h: CycleAttribution | null;
  activeWeekly: CycleAttribution | null;
  history: CycleAttribution[];
}

export interface SharedQuotaPoolReport {
  id: number;
  name: string;
  provider: string;
  currency: string;
  cnyRate: number;
  role: "owner" | "member";
  createdAt: string;
  members: PoolMemberMeta[];
  myToken: {
    active: boolean;
    expiresAt: string | null;
    lastSyncedAt: string | null;
    collection?: CollectionStatus;
    devices: { deviceId: string; lastUpdatedAt: string }[];
  };
  modelPools: ModelPoolView[];
}

export interface HomeSharedQuotaSummary {
  poolId: number;
  poolName: string;
  memberCount: number;
  lastSyncedAt: string | null;
  tokenActive: boolean;
  collection?: CollectionStatus;
  myWeeklyRequests: number;
  cnyRate: number;
  modelPool: ModelPool;
  active5h: {
    source?: QuotaSource | null;
    resetEstimated?: boolean;
    remainingPercent: number;
    usedPercent: number;
    cycleStartAt?: string | null;
    resetAt: string;
    sampledAt: string | null;
    mySharePercent: number | null;
    myAttributedQuotaPercent: number | null;
    myCostUsd: number;
    isComplete: boolean;
  } | null;
  activeWeekly: {
    source?: QuotaSource | null;
    resetEstimated?: boolean;
    remainingPercent: number;
    usedPercent: number;
    cycleStartAt?: string | null;
    resetAt: string;
    sampledAt: string | null;
    mySharePercent: number | null;
    myAttributedQuotaPercent: number | null;
    myCostUsd: number;
    isComplete: boolean;
  } | null;
  sampledAt: string | null;
}

// Modern clients timestamp each source observation separately from the upload heartbeat.
export function quotaSnapshotStale(reportedAt: string | null, nowMs: number) {
  return Boolean(reportedAt && nowMs - Date.parse(reportedAt) >= 2 * 60 * 60_000);
}

export function quotaSyncLabel(lastSyncedAt: string | null, tokenActive: boolean, nowMs: number, collection?: CollectionStatus) {
  if (!tokenActive) return lastSyncedAt ? "上传密钥已失效" : "待配对";
  if (!lastSyncedAt) return "等待首次上报";
  if (nowMs - Date.parse(lastSyncedAt) > STALE_MEMBER_MS) return "超过 30 分钟未上报";
  if (collection?.usage === "partial") return "用量待补传";
  if (collection?.usage === "empty" && collection["5h"] !== "observed" && collection.weekly !== "observed") return "设备已连接，暂无用量和 Gemini 额度";
  return "客户端上报正常";
}

export function evaluateMemberSyncStatus(
  member: Pick<PoolMemberMeta, "lastSyncedAt" | "usageIncomplete">,
  options: { isActive: boolean; nowMs: number; cycleResetAtMs: number | null; cycleSampledAtMs: number | null },
): MemberSyncStatus {
  if (!member.lastSyncedAt) return "never";
  const syncedMs = Date.parse(member.lastSyncedAt);
  if (!Number.isFinite(syncedMs)) return "never";
  if (options.isActive) {
    if (options.nowMs - syncedMs > STALE_MEMBER_MS) return "stale";
    if (member.usageIncomplete) return "partial";
    if (options.cycleSampledAtMs !== null && syncedMs + QUOTA_SYNC_LAG_GRACE_MS < options.cycleSampledAtMs) {
      return "stale";
    }
    return "synced";
  }
  // For an archived cycle, consider a member complete once they have synced at least once after the cycle reset.
  if (options.cycleResetAtMs !== null && syncedMs < options.cycleResetAtMs) {
    return "stale";
  }
  return "synced";
}

export function computeCycleAttribution(
  params: {
    cycle: StoredCycle | null;
    modelPool: ModelPool;
    windowKind: WindowKind;
    isActive: boolean;
    members: PoolMemberMeta[];
    buckets: StoredBucket[];
    nowMs: number;
  },
): CycleAttribution {
  const { cycle, modelPool, windowKind, isActive, members, buckets, nowMs } = params;
  const isFallbackWindow = cycle === null;
  const winStartMs = cycle ? cycle.cycleStartMs : nowMs - WINDOW_DURATION_MS[windowKind];
  const winEndMs = cycle
    ? (isActive ? Math.max(nowMs, cycle.sampledAtMs) : cycle.resetAtMs)
    : nowMs;

  // Deterministic non-overlapping partition: assign each 15-min bucket [start, start + 15m)
  // to the cycle containing its end timestamp (start + 15m > winStart && <= winEnd for closed cycles).
  const inWindow = buckets.filter((bucket) => {
    if (bucket.modelPool !== modelPool) return false;
    const bucketEndMs = bucket.bucketStartMs + BUCKET_MS;
    if (bucketEndMs <= winStartMs) return false;
    if (!isActive && bucketEndMs > winEndMs) return false;
    if (isActive && bucket.bucketStartMs > winEndMs + BUCKET_MS) return false;
    return true;
  });

  const byUser = new Map<number, {
    costUsd: number;
    requests: number;
    inputTokens: number;
    cacheReadTokens: number;
    outputTokens: number;
    models: Map<string, { model: string; costUsd: number; requests: number; totalTokens: number }>;
  }>();

  for (const bucket of inWindow) {
    const entry = byUser.get(bucket.userId) ?? {
      costUsd: 0,
      requests: 0,
      inputTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0,
      models: new Map(),
    };
    entry.costUsd += bucket.costUsd;
    entry.requests += bucket.requests;
    entry.inputTokens += bucket.inputTokens;
    entry.cacheReadTokens += bucket.cacheReadTokens;
    entry.outputTokens += bucket.outputTokens;
    const m = entry.models.get(bucket.model) ?? { model: bucket.model, costUsd: 0, requests: 0, totalTokens: 0 };
    m.costUsd += bucket.costUsd;
    m.requests += bucket.requests;
    m.totalTokens += bucket.inputTokens + bucket.cacheReadTokens + bucket.outputTokens;
    entry.models.set(bucket.model, m);
    byUser.set(bucket.userId, entry);
  }

  let totalCostUsd = 0;
  let totalRequests = 0;
  let totalTokens = 0;
  for (const member of members) {
    const agg = byUser.get(member.userId);
    if (!agg) continue;
    totalCostUsd += agg.costUsd;
    totalRequests += agg.requests;
    totalTokens += agg.inputTokens + agg.cacheReadTokens + agg.outputTokens;
  }

  const usedPct = cycle ? roundPct(cycle.usedPct) : null;
  const remainingPct = cycle ? roundPct(cycle.remainingPct) : null;
  const pendingMembers: string[] = [];

  const memberShares: MemberCycleShare[] = members.map((member) => {
    const agg = byUser.get(member.userId);
    const costUsd = roundUsd(agg?.costUsd ?? 0);
    const requests = agg?.requests ?? 0;
    const inputTokens = agg?.inputTokens ?? 0;
    const cacheReadTokens = agg?.cacheReadTokens ?? 0;
    const outputTokens = agg?.outputTokens ?? 0;
    const memberTokens = inputTokens + cacheReadTokens + outputTokens;
    const sharePercent = totalCostUsd > 0 ? roundPct((costUsd / totalCostUsd) * 100) : null;
    const attributedQuotaPercent = usedPct !== null && sharePercent !== null
      ? roundPct((usedPct * sharePercent) / 100)
      : null;
    const syncStatus = evaluateMemberSyncStatus(member, {
      isActive,
      nowMs,
      cycleResetAtMs: cycle?.resetAtMs ?? null,
      cycleSampledAtMs: cycle?.sampledAtMs ?? null,
    });
    if (syncStatus !== "synced") pendingMembers.push(member.label);

    const models = [...(agg?.models.values() ?? [])]
      .map((item) => ({ ...item, costUsd: roundUsd(item.costUsd) }))
      .sort((a, b) => b.costUsd - a.costUsd || b.requests - a.requests);

    return {
      userId: member.userId,
      label: member.label,
      role: member.role,
      costUsd,
      requests,
      inputTokens,
      cacheReadTokens,
      outputTokens,
      totalTokens: memberTokens,
      sharePercent,
      attributedQuotaPercent,
      lastSyncedAt: member.lastSyncedAt,
      syncStatus,
      models,
    };
  }).sort((a, b) => b.costUsd - a.costUsd || a.label.localeCompare(b.label));

  const isComplete = pendingMembers.length === 0 && members.length > 0;
  const estimatedFullCycleUsd = (
    usedPct !== null &&
    usedPct >= 5 &&
    totalCostUsd > 0 &&
    isComplete
  ) ? Math.round((totalCostUsd / (usedPct / 100)) * 100) / 100 : null;

  return {
    cycleId: cycle?.id ?? null,
    modelPool,
    windowKind,
    isActive,
    isFallbackWindow,
    cycleStartAt: new Date(winStartMs).toISOString(),
    resetAt: cycle ? new Date(cycle.resetAtMs).toISOString() : null,
    sampledAt: cycle?.sampledAt ?? null,
    source: cycle?.source ?? null,
    resetEstimated: cycle?.resetEstimated ?? false,
    remainingPercent: remainingPct,
    usedPercent: usedPct,
    totalCostUsd: roundUsd(totalCostUsd),
    totalRequests,
    totalTokens,
    estimatedFullCycleUsd,
    isComplete,
    pendingMembers,
    members: memberShares,
  };
}

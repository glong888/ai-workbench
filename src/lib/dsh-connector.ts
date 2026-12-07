import { z } from "zod";

/**
 * DeepSeek Harness (dsh) 本机用量同步协议（与 WorkBuddy / Codex 本机同步同构）。
 *
 * 本机脚本只读扫描 DeepSeek Harness 写在本地的会话投影缓存
 * (`$DSH_HOME/storages/session_projcache/sessions/session-*.json`)，
 * 默认仅采集 `provider === "deepseek-official"` 的会话，避免与已接入的中转站重复统计；
 * 并通过本机水位表按天拆分增量，聚合成「按天 × 渠道 × 模型」快照后上报。
 * Workbench 不接收对话正文、代码、Prompt 或任何 API Key。
 */

export const dshConnectorMode = z.enum(["mock", "local"]);
export type DshConnectorMode = z.infer<typeof dshConnectorMode>;

export const dshReportPath = "/api/dsh-connector/snapshots";
export const dshTokenPattern = /^aiw_dsh_[A-Za-z0-9_-]{43}$/;
export const dshFreshnessMs = 24 * 60 * 60 * 1000;
export const dshFutureSkewMs = 5 * 60 * 1000;
export const dshUsageWindowDays = 31;

export const DEFAULT_DSH_ALLOWED_PROVIDERS = ["deepseek-official"] as const;

const timestamp = z.iso.datetime({ precision: 3 });

export const dshUsageRowSchema = z.strictObject({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  provider: z.string().trim().min(1).max(64).optional().default("deepseek-official"),
  model: z.string().trim().min(1).max(80),
  requests: z.number().int().min(0).max(1_000_000),
  uncachedInputTokens: z.number().int().min(0).max(1_000_000_000_000),
  cachedInputTokens: z.number().int().min(0).max(1_000_000_000_000).optional().default(0),
  cacheWriteTokens: z.number().int().min(0).max(1_000_000_000_000).optional().default(0),
  outputTokens: z.number().int().min(0).max(1_000_000_000_000),
  totalTokens: z.number().int().min(0).max(1_000_000_000_000),
  estimatedCostCny: z.number().min(0).max(1_000_000).nullable().optional().default(null),
});

export type DshUsageRow = z.infer<typeof dshUsageRowSchema>;

export const dshIgnoredProviderSchema = z.strictObject({
  provider: z.string().trim().min(1).max(64),
  sessions: z.number().int().min(0).max(100_000),
});

export type DshIgnoredProvider = z.infer<typeof dshIgnoredProviderSchema>;

export const dshSummarySchema = z.strictObject({
  windowDays: z.number().int().min(1).max(92),
  sessionsScanned: z.number().int().min(0).max(100_000),
  sessionsIncluded: z.number().int().min(0).max(100_000),
  sessionsIgnored: z.number().int().min(0).max(100_000),
  allowedProviders: z.array(z.string().trim().min(1).max(64)).max(20),
  ignoredProviders: z.array(dshIgnoredProviderSchema).max(20).optional().default([]),
  estimatedCostTodayCny: z.number().min(0).max(1_000_000).nullable(),
  estimatedCostWindowCny: z.number().min(0).max(1_000_000).nullable(),
});

export type DshSummary = z.infer<typeof dshSummarySchema>;

export const dshDeviceSchema = z.strictObject({
  hostname: z.string().trim().min(1).max(80),
  platform: z.string().trim().min(1).max(40),
  appVersion: z.string().trim().max(40).nullable().optional().default(null),
});

export const dshReportSchema = z.strictObject({
  version: z.literal(1),
  mode: dshConnectorMode,
  eventId: z.uuidv4(),
  sampledAt: timestamp,
  deviceId: z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/),
  device: dshDeviceSchema.optional(),
  summary: dshSummarySchema,
  usage: z.array(dshUsageRowSchema).max(400).optional(),
});

export type DshReport = z.infer<typeof dshReportSchema>;

export interface DshConnectorState {
  mode: DshConnectorMode;
  expiresAt: string | null;
  report: DshReport | null;
}

export function dshReportIsStale(sampledAt: string, now: number) {
  return now - Date.parse(sampledAt) >= dshFreshnessMs;
}

export function dshConnectorEnabled() {
  return process.env.AIW_DSH_CONNECTOR_ENABLED === "true";
}

export function dshMockEnabled() {
  return process.env.AIW_DSH_CONNECTOR_ALLOW_MOCK === "true";
}

interface DeepSeekModelRate {
  /** Off-peak CNY per 1M uncached input tokens. */
  uncachedPerMillionCny: number;
  /** Off-peak CNY per 1M cache-hit input tokens. */
  cacheReadPerMillionCny: number;
  /** Off-peak CNY per 1M output tokens. */
  outputPerMillionCny: number;
  /** Peak hour multiplier (2x for V4/Flash/Pro, 1x for flat legacy models). */
  peakMultiplier: number;
}

const DEEPSEEK_FLASH_RATE: DeepSeekModelRate = {
  uncachedPerMillionCny: 1.0,
  cacheReadPerMillionCny: 0.02,
  outputPerMillionCny: 4.0,
  peakMultiplier: 2,
};

const DEEPSEEK_PRO_RATE: DeepSeekModelRate = {
  uncachedPerMillionCny: 4.5,
  cacheReadPerMillionCny: 0.15,
  outputPerMillionCny: 13.5,
  peakMultiplier: 2,
};

const DEEPSEEK_LEGACY_RATE: DeepSeekModelRate = {
  uncachedPerMillionCny: 2.0,
  cacheReadPerMillionCny: 0.2,
  outputPerMillionCny: 3.0,
  peakMultiplier: 1,
};

export function resolveDeepSeekOfficialRate(model: string): DeepSeekModelRate | null {
  const normalized = model.trim().toLowerCase();
  if (/^deepseek-(?:v4(?:\.\d+)?-)?flash(?:[-_.\w]*)?$/.test(normalized)) return DEEPSEEK_FLASH_RATE;
  if (/^deepseek-(?:v4(?:\.\d+)?-)?pro(?:[-_.\w]*)?$/.test(normalized)) return DEEPSEEK_PRO_RATE;
  if (/^deepseek-(?:chat|reasoner)(?:[-_.\w]*)?$/.test(normalized)) return DEEPSEEK_LEGACY_RATE;
  return null;
}

/**
 * DeepSeek 官方峰谷时段（北京时间 UTC+8）：
 * 周一至周五 09:00-12:00、14:00-18:00 为高峰（2x），其余及周末为空闲（1x）。
 */
export function isDeepSeekPeakHourBeijing(timestampMs: number): boolean {
  const bj = new Date(timestampMs + 8 * 3_600_000);
  const day = bj.getUTCDay(); // 0 = Sun, 1..5 = Mon..Fri, 6 = Sat
  if (day === 0 || day === 6) return false;
  const hour = bj.getUTCHours();
  return (hour >= 9 && hour < 12) || (hour >= 14 && hour < 18);
}

export function estimateDeepSeekOfficialCostCny(
  provider: string,
  model: string,
  tokens: { uncachedInputTokens: number; cachedInputTokens: number; outputTokens: number },
  timestampMs: number,
): number | null {
  if (provider.trim().toLowerCase() !== "deepseek-official") return null;
  const rate = resolveDeepSeekOfficialRate(model);
  if (!rate) return null;
  const multiplier = isDeepSeekPeakHourBeijing(timestampMs) ? rate.peakMultiplier : 1;
  const cost =
    ((Math.max(0, tokens.uncachedInputTokens) * rate.uncachedPerMillionCny) +
      (Math.max(0, tokens.cachedInputTokens) * rate.cacheReadPerMillionCny) +
      (Math.max(0, tokens.outputTokens) * rate.outputPerMillionCny)) *
    multiplier /
    1_000_000;
  return Math.round(cost * 1_000_000) / 1_000_000;
}

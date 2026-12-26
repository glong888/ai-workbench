import { z } from "zod";
import { fetchJsonExternal } from "@/lib/adapters/http";
import { emptyCapabilities, type Adapter, type AdapterResult } from "@/lib/adapters/types";
import type { Account, GlmCodingSnapshot, GlmQuotaWindow } from "@/lib/types";
import { isCalendarDate } from "@/lib/validation";

const QUOTA_PATH = "/api/monitor/usage/quota/limit";
const MODEL_USAGE_PATH = "/api/monitor/usage/model-usage";
const DEFAULT_URL = `https://open.bigmodel.cn${QUOTA_PATH}`;
const DEFAULT_MODEL_USAGE_URL = `https://open.bigmodel.cn${MODEL_USAGE_PATH}`;
const wrapper = z.object({ code: z.literal(200), success: z.literal(true), data: z.object({ level: z.unknown().optional(), limits: z.array(z.unknown()) }) });
const modelUsageWrapper = z.object({
  code: z.literal(200),
  success: z.literal(true),
  data: z.object({
    x_time: z.array(z.unknown()).optional(),
    modelCallCount: z.array(z.unknown()).optional(),
    tokensUsage: z.array(z.unknown()).optional(),
    totalUsage: z.object({
      totalModelCallCount: z.unknown().optional(),
      totalTokensUsage: z.unknown().optional(),
    }).optional(),
  }),
});
const limitRow = z.object({
  type: z.string(),
  unit: z.number(),
  number: z.number(),
  percentage: z.unknown().optional(),
  nextResetTime: z.unknown().optional(),
  usage: z.unknown().optional(),
  currentValue: z.unknown().optional(),
  remaining: z.unknown().optional(),
});
const count = z.number().int().nonnegative();
const percent = z.number().min(0).max(100);

export interface GlmDailyUsageRow {
  date: string;
  requests: number | null;
  tokens: number | null;
}

function nonNegativeInt(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    const rounded = Math.round(value);
    return Number.isSafeInteger(rounded) ? rounded : null;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

function resolveCalendarDate(raw: unknown, startDate: string, endDate: string): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  const full = text.slice(0, 10);
  if (isCalendarDate(full)) return full;
  const mmdd = text.match(/^(\d{2})-(\d{2})(?:\b|\s|$)/);
  if (!mmdd) return null;
  const candidateEnd = `${endDate.slice(0, 4)}-${mmdd[1]}-${mmdd[2]}`;
  if (isCalendarDate(candidateEnd) && candidateEnd >= startDate && candidateEnd <= endDate) return candidateEnd;
  const candidateStart = `${startDate.slice(0, 4)}-${mmdd[1]}-${mmdd[2]}`;
  if (isCalendarDate(candidateStart) && candidateStart >= startDate && candidateStart <= endDate) return candidateStart;
  return null;
}

export function parseGlmCodingModelUsage(payload: unknown, startDate: string, endDate: string): GlmDailyUsageRow[] | null {
  const parsed = modelUsageWrapper.safeParse(payload);
  if (!parsed.success) return null;
  const { x_time: xTime, modelCallCount, tokensUsage, totalUsage } = parsed.data.data;
  const byDate = new Map<string, { requests: number | null; tokens: number | null }>();
  if (Array.isArray(xTime) && xTime.length > 0) {
    for (let i = 0; i < xTime.length; i++) {
      const date = resolveCalendarDate(xTime[i], startDate, endDate);
      if (!date || date < startDate || date > endDate) continue;
      const reqs = Array.isArray(modelCallCount) ? nonNegativeInt(modelCallCount[i]) : null;
      const toks = Array.isArray(tokensUsage) ? nonNegativeInt(tokensUsage[i]) : null;
      if (reqs === null && toks === null) continue;
      const row = byDate.get(date) ?? { requests: null, tokens: null };
      if (reqs !== null) row.requests = (row.requests ?? 0) + reqs;
      if (toks !== null) row.tokens = (row.tokens ?? 0) + toks;
      byDate.set(date, row);
    }
  }
  if (byDate.size === 0 && startDate === endDate && totalUsage) {
    const reqs = nonNegativeInt(totalUsage.totalModelCallCount);
    const toks = nonNegativeInt(totalUsage.totalTokensUsage);
    if (reqs !== null || toks !== null) byDate.set(startDate, { requests: reqs, tokens: toks });
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, row]) => ({ date, requests: row.requests, tokens: row.tokens }));
}

export async function fetchGlmCodingModelUsage(secret: string, startDate: string, endDate: string): Promise<GlmDailyUsageRow[] | null> {
  if (!/^[\x21-\x7e]+$/.test(secret)) return null;
  const query = new URLSearchParams({
    startTime: `${startDate} 00:00:00`,
    endTime: `${endDate} 23:59:59`,
  });
  const response = await fetchJsonExternal(`${DEFAULT_MODEL_USAGE_URL}?${query}`, {
    headers: { Authorization: secret },
    cache: "no-store",
  });
  if (!response || response.status < 200 || response.status >= 300) return null;
  return parseGlmCodingModelUsage(response.data, startDate, endDate);
}

function resetTime(value: unknown): string | null {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

export function parseGlmCodingQuota(payload: unknown): GlmCodingSnapshot {
  const parsed = wrapper.safeParse(payload);
  if (!parsed.success) throw new Error("智谱未返回有效的 Coding Plan 用量");
  const { limits, level } = parsed.data.data;
  const rows = limits.flatMap((item) => {
    const row = limitRow.safeParse(item);
    return row.success ? [row.data] : [];
  });
  // V2 returns MCP and model windows in the same array, in no meaningful order.
  function find(type: string, unit: number, duration: number) {
    const matches = rows.filter((row) => row.type === type && row.unit === unit && row.number === duration);
    return matches.length === 1 ? matches[0] : null;
  }
  function model(unit: number, duration: number): GlmQuotaWindow | null {
    const row = find("TOKENS_LIMIT", unit, duration);
    const usedPercent = percent.safeParse(row?.percentage).data ?? null;
    return usedPercent === null ? null : { usedPercent, resetAt: resetTime(row?.nextResetTime) };
  }

  const fiveHour = model(3, 5);
  const weekly = model(6, 1);
  const row = find("TIME_LIMIT", 5, 1);
  const total = count.safeParse(row?.usage).data ?? null;
  const used = count.safeParse(row?.currentValue).data ?? null;
  const remaining = count.safeParse(row?.remaining).data ?? null;
  const usedPercent = percent.safeParse(row?.percentage).data ?? null;
  const mcp = row && [total, used, remaining, usedPercent].some((value) => value !== null)
    ? { total, used, remaining, usedPercent, resetAt: resetTime(row.nextResetTime) }
    : null;
  if (!fiveHour && !weekly && !mcp) throw new Error("智谱接口未返回可识别的 5 小时、每周或 MCP 额度");
  const tier = typeof level === "string" && /^(lite|pro|max)$/i.test(level) ? level.toUpperCase() : null;
  return { tier, fiveHour, weekly, mcp };
}

export class GlmCodingAdapter implements Adapter {
  async probe(account: Pick<Account, "baseUrl">, secret: string) {
    const { capabilities } = await this.fetchUsage(account, secret);
    return { capabilities, quotaPerUnit: null };
  }

  async fetchUsage(account: Pick<Account, "baseUrl">, secret: string): Promise<AdapterResult> {
    void account;
    if (!/^[\x21-\x7e]+$/.test(secret)) throw new Error("智谱 API Key 格式无效");
    const options = { headers: { Authorization: secret }, cache: "no-store" } as const;
    const response = await fetchJsonExternal(DEFAULT_URL, options);
    if (response.status === 401 || response.status === 403) throw new Error("智谱 API Key 无效或无 Coding Plan 订阅");
    if (response.status < 200 || response.status >= 300) throw new Error(`智谱用量接口返回 HTTP ${response.status}`);
    const glmCoding = parseGlmCodingQuota(response.data);
    const capabilities = { ...emptyCapabilities(), account: true, plan: true, fiveHour: !!glmCoding.fiveHour, weekly: !!glmCoding.weekly, mcp: !!glmCoding.mcp };
    return { capabilities, glmCoding, quotaPerUnit: null, balanceQuota: null, usedQuota: null, consumedToday: null, planRemainingQuota: null, planResetAt: null };
  }
}

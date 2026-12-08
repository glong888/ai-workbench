import { z } from "zod";

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/**
 * Pi Agent（pi coding agent / PI-Desktop）本机用量同步协议（与 WorkBuddy / DeepSeek Harness 本机同步同构）。
 *
 * 本机脚本只读扫描 pi 写在本地的会话日志
 * (`$PI_CODING_AGENT_DIR/sessions/<项目目录>/*.jsonl`，默认 `~/.pi/agent`)，
 * 逐条读取 assistant 消息自带的 `usage`（input / output / cacheRead / cacheWrite / totalTokens / cost），
 * 按消息时间戳归入北京时间日期，聚合成「按天 × provider × 模型」快照后上报。
 * 默认采集全部 provider；可用白名单只保留指定渠道，避免与已接入的中转站重复统计。
 * Workbench 不接收对话正文、代码、Prompt 或任何 API Key。
 */

export const piConnectorMode = z.enum(["mock", "local"]);
export type PiConnectorMode = z.infer<typeof piConnectorMode>;

export const piReportPath = "/api/pi-connector/snapshots";
export const piTokenPattern = /^aiw_pi_[A-Za-z0-9_-]{43}$/;
export const piFreshnessMs = 24 * 60 * 60 * 1000;
export const piFutureSkewMs = 5 * 60 * 1000;
export const piUsageWindowDays = 31;

const timestamp = z.iso.datetime({ precision: 3 });

export const piUsageRowSchema = z.strictObject({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isCalendarDate, "无效日期"),
  provider: z.string().trim().min(1).max(64).optional().default("unknown"),
  model: z.string().trim().min(1).max(80),
  requests: z.number().int().min(0).max(1_000_000),
  uncachedInputTokens: z.number().int().min(0).max(1_000_000_000_000),
  cachedInputTokens: z.number().int().min(0).max(1_000_000_000_000).optional().default(0),
  cacheWriteTokens: z.number().int().min(0).max(1_000_000_000_000).optional().default(0),
  outputTokens: z.number().int().min(0).max(1_000_000_000_000),
  totalTokens: z.number().int().min(0).max(1_000_000_000_000),
  /** pi 按本地模型定价计算的 USD 花费；模型缺少定价时为 null（未知）。 */
  estimatedCostUsd: z.number().min(0).max(1_000_000).nullable().optional().default(null),
});

export type PiUsageRow = z.infer<typeof piUsageRowSchema>;

export const piIgnoredProviderSchema = z.strictObject({
  provider: z.string().trim().min(1).max(64),
  sessions: z.number().int().min(0).max(100_000),
});

export type PiIgnoredProvider = z.infer<typeof piIgnoredProviderSchema>;

export const piSummarySchema = z.strictObject({
  windowDays: z.number().int().min(1).max(92),
  sessionsScanned: z.number().int().min(0).max(100_000),
  sessionsIncluded: z.number().int().min(0).max(100_000),
  sessionsIgnored: z.number().int().min(0).max(100_000),
  /** 空数组表示采集全部 provider。 */
  allowedProviders: z.array(z.string().trim().min(1).max(64)).max(20),
  ignoredProviders: z.array(piIgnoredProviderSchema).max(20).optional().default([]),
  estimatedCostTodayUsd: z.number().min(0).max(1_000_000).nullable(),
  estimatedCostWindowUsd: z.number().min(0).max(1_000_000).nullable(),
});

export type PiSummary = z.infer<typeof piSummarySchema>;

export const piDeviceSchema = z.strictObject({
  hostname: z.string().trim().min(1).max(80),
  platform: z.string().trim().min(1).max(40),
  appVersion: z.string().trim().max(40).nullable().optional().default(null),
});

export const piReplaceWindowSchema = z.strictObject({
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isCalendarDate, "无效开始日期"),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isCalendarDate, "无效结束日期"),
}).refine((value) => value.startDate <= value.endDate, "窗口起止日期无效");

export type PiReplaceWindow = z.infer<typeof piReplaceWindowSchema>;

export const piReportSchema = z.strictObject({
  version: z.literal(1),
  mode: piConnectorMode,
  eventId: z.uuidv4(),
  sampledAt: timestamp,
  deviceId: z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/),
  device: piDeviceSchema.optional(),
  summary: piSummarySchema,
  replaceWindow: piReplaceWindowSchema.optional(),
  usage: z.array(piUsageRowSchema).max(2000).optional(),
}).superRefine((data, ctx) => {
  if (!data.replaceWindow) return;
  if (!Array.isArray(data.usage)) {
    ctx.addIssue({
      code: "custom",
      path: ["usage"],
      message: "replaceWindow 请求必须显式提供 usage 数组",
    });
    return;
  }
  const { startDate, endDate } = data.replaceWindow;
  for (let i = 0; i < data.usage.length; i++) {
    const rowDate = data.usage[i]!.date;
    if (rowDate < startDate || rowDate > endDate) {
      ctx.addIssue({
        code: "custom",
        path: ["usage", i, "date"],
        message: "usage 行日期超出 replaceWindow 范围",
      });
      break;
    }
  }
});

export type PiReport = z.infer<typeof piReportSchema>;

export interface PiConnectorState {
  mode: PiConnectorMode;
  expiresAt: string | null;
  report: PiReport | null;
}

export function piReportIsStale(sampledAt: string, now: number) {
  return now - Date.parse(sampledAt) >= piFreshnessMs;
}

export function piConnectorEnabled() {
  return process.env.AIW_PI_CONNECTOR_ENABLED === "true";
}

export function piMockEnabled() {
  return process.env.AIW_PI_CONNECTOR_ALLOW_MOCK === "true";
}
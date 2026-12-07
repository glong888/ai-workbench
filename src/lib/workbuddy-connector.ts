import { z } from "zod";

/**
 * WorkBuddy 本机用量同步协议。
 *
 * 与 Codex 本机同步同构：成员在自己电脑上运行本机程序，读取 WorkBuddy 桌面端
 * 已经写在本地的会话用量记录（`projects/<项目>/<session>.jsonl` 里的
 * `model-usage` / `credit-usage` 事件），聚合成「按天 × 按模型」的最小快照，
 * 直接上报到 Workbench。Workbench 不接收对话内容、代码、Prompt 或凭据。
 */

export const workbuddyConnectorMode = z.enum(["mock", "local"]);
export type WorkbuddyConnectorMode = z.infer<typeof workbuddyConnectorMode>;

export const workbuddyReportPath = "/api/workbuddy-connector/snapshots";
export const workbuddyTokenPattern = /^aiw_wb_[A-Za-z0-9_-]{43}$/;
export const workbuddyFreshnessMs = 24 * 60 * 60 * 1000;
export const workbuddyFutureSkewMs = 5 * 60 * 1000;
export const workbuddyUsageWindowDays = 31;

const timestamp = z.iso.datetime({ precision: 3 });

export const workbuddyUsageRowSchema = z.strictObject({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  model: z.string().trim().min(1).max(80),
  requests: z.number().int().min(0).max(1_000_000),
  inputTokens: z.number().int().min(0).max(10_000_000_000),
  cachedInputTokens: z.number().int().min(0).max(10_000_000_000).optional().default(0),
  outputTokens: z.number().int().min(0).max(10_000_000_000),
  reasoningOutputTokens: z.number().int().min(0).max(10_000_000_000).optional().default(0),
  totalTokens: z.number().int().min(0).max(10_000_000_000),
  credits: z.number().min(0).max(1_000_000).nullable().optional().default(null),
});

export type WorkbuddyUsageRow = z.infer<typeof workbuddyUsageRowSchema>;

export const workbuddyQuotaSchema = z.strictObject({
  planLabel: z.string().trim().max(60).nullable(),
  creditsToday: z.number().min(0).max(10_000_000).nullable(),
  creditsWindow: z.number().min(0).max(10_000_000).nullable(),
  windowDays: z.number().int().min(1).max(92),
  contextTokens: z.number().int().min(0).max(10_000_000_000).nullable(),
  contextWindow: z.number().int().min(0).max(10_000_000_000).nullable(),
});

export type WorkbuddyQuota = z.infer<typeof workbuddyQuotaSchema>;

export const workbuddyDeviceSchema = z.strictObject({
  hostname: z.string().trim().min(1).max(80),
  platform: z.string().trim().min(1).max(40),
  appVersion: z.string().trim().max(40).nullable().optional().default(null),
});

export const workbuddyReportSchema = z.strictObject({
  version: z.literal(1),
  mode: workbuddyConnectorMode,
  eventId: z.uuidv4(),
  sampledAt: timestamp,
  deviceId: z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/),
  device: workbuddyDeviceSchema.optional(),
  quota: workbuddyQuotaSchema,
  usage: z.array(workbuddyUsageRowSchema).max(400).optional(),
});

export type WorkbuddyReport = z.infer<typeof workbuddyReportSchema>;

export interface WorkbuddyConnectorState {
  mode: WorkbuddyConnectorMode;
  expiresAt: string | null;
  report: WorkbuddyReport | null;
}

export function workbuddyReportIsStale(sampledAt: string, now: number) {
  return now - Date.parse(sampledAt) >= workbuddyFreshnessMs;
}

export function workbuddyConnectorEnabled() {
  return process.env.AIW_WORKBUDDY_CONNECTOR_ENABLED === "true";
}

export function workbuddyMockEnabled() {
  return process.env.AIW_WORKBUDDY_CONNECTOR_ALLOW_MOCK === "true";
}

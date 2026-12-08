import { createReadStream, existsSync, readdirSync, statSync } from "node:fs";
import { homedir, hostname, platform, release } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import {
  piUsageWindowDays,
  type PiIgnoredProvider,
  type PiSummary,
  type PiUsageRow,
} from "@/lib/pi-connector";
import { dateInTimezone } from "@/lib/time";
import { ANALYTICS_TIMEZONE, shiftUsageDate } from "@/lib/usage-analytics";

/**
 * 只读扫描 Pi Agent 的会话日志 `<agentDir>/sessions/<项目目录>/*.jsonl`。
 * 仅读取 assistant 消息的 usage 计数（tokens / cost / provider / model / 时间戳），
 * 不读取、不缓存、不上报任何消息正文。每次全窗口重扫并按天聚合，
 * 服务端按 (user, device, date, provider, model) 覆盖写入，天然幂等、跨天不重算。
 */

export interface PiScanOptions {
  now?: Date;
  windowDays?: number;
  /** 空数组或未提供表示采集全部 provider。 */
  allowedProviders?: readonly string[];
}

export interface PiScanResult {
  rows: PiUsageRow[];
  windowStart: string;
  windowEnd: string;
  summary: PiSummary;
  firstDate: string | null;
}

interface AssistantUsage {
  input?: unknown;
  output?: unknown;
  cacheRead?: unknown;
  cacheWrite?: unknown;
  totalTokens?: unknown;
  cost?: { total?: unknown } | null;
}

interface SessionEntry {
  type?: string;
  timestamp?: string;
  message?: {
    role?: string;
    provider?: unknown;
    model?: unknown;
    timestamp?: unknown;
    usage?: AssistantUsage | null;
  } | null;
}

function safeNonNegInt(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.trunc(value);
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed) && parsed > 0) return Math.trunc(parsed);
  }
  return 0;
}

function cleanLabel(value: unknown, fallback: string, maxLen: number): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim().replace(/[\p{Cc}\p{Cf}]/gu, "");
  if (!trimmed) return fallback;
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

function normalizeAllowedProviders(input?: readonly string[]): string[] {
  const unique = new Set<string>();
  for (const item of input ?? []) {
    const clean = item.trim().toLowerCase().replace(/[\p{Cc}\p{Cf}]/gu, "");
    if (clean) unique.add(clean.slice(0, 64));
  }
  return [...unique].slice(0, 20);
}

function roundUsd(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function dailyBucketKey(date: string, provider: string, model: string): string {
  return `${date}\t${provider}\t${model}`;
}

/** 解析 pi agent 数据目录：显式路径 > PI_CODING_AGENT_DIR > ~/.pi/agent。 */
export function resolvePiAgentDir(explicit?: string): string {
  const candidate = explicit?.trim() || process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
  if (!existsSync(candidate)) throw new Error(`找不到 Pi Agent 数据目录：${candidate}`);
  // 兼容直接传入 ~/.pi 的写法：自动落到 agent 子目录。
  if (!existsSync(join(candidate, "sessions")) && existsSync(join(candidate, "agent", "sessions"))) {
    return join(candidate, "agent");
  }
  return candidate;
}

export function piDevice() {
  const name = hostname().replace(/[^a-zA-Z0-9._-]/g, "-").slice(0, 60) || "unknown-host";
  return {
    deviceId: `pi-${name}`.slice(0, 63),
    hostname: hostname().slice(0, 80),
    platform: `${platform()}-${release()}`.slice(0, 40),
  };
}

function listSessionFiles(agentDir: string): string[] {
  const sessions = join(agentDir, "sessions");
  if (!existsSync(sessions)) return [];
  const files: string[] = [];
  for (const project of readdirSync(sessions, { withFileTypes: true })) {
    if (!project.isDirectory()) continue;
    const directory = join(sessions, project.name);
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
      const path = join(directory, entry.name);
      try {
        if (statSync(path).size > 512 * 1024 * 1024) continue;
        files.push(path);
      } catch {
        continue;
      }
    }
  }
  return files;
}

function entryTimestampMs(entry: SessionEntry): number {
  const messageTs = entry.message?.timestamp;
  if (typeof messageTs === "number" && Number.isFinite(messageTs) && messageTs > 0) return messageTs;
  if (typeof entry.timestamp === "string") {
    const parsed = Date.parse(entry.timestamp);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Number.NaN;
}

export async function scanPiDirectory(agentDir: string, options: PiScanOptions = {}): Promise<PiScanResult> {
  const now = options.now ?? new Date();
  const nowMs = now.getTime();
  const windowDays = Math.max(1, Math.min(92, Math.trunc(options.windowDays ?? piUsageWindowDays)));
  const today = dateInTimezone(now, ANALYTICS_TIMEZONE);
  const minDate = shiftUsageDate(today, -(windowDays - 1));
  const allowedProviders = normalizeAllowedProviders(options.allowedProviders);
  const allowedSet = new Set(allowedProviders);

  const dailyMap = new Map<string, PiUsageRow>();
  let sessionsScanned = 0;
  let sessionsIncluded = 0;
  let sessionsIgnored = 0;
  const ignoredCounts = new Map<string, number>();
  let firstDate: string | null = null;

  for (const file of listSessionFiles(agentDir)) {
    sessionsScanned++;
    let fileIncluded = false;
    let fileHadUsage = false;
    const fileIgnoredProviders = new Set<string>();
    const reader = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
    for await (const line of reader) {
      if (!line.includes('"assistant"') || !line.includes('"usage"')) continue;
      let entry: SessionEntry;
      try {
        entry = JSON.parse(line) as SessionEntry;
      } catch {
        continue;
      }
      if (entry.type !== "message" || entry.message?.role !== "assistant") continue;
      const usage = entry.message.usage;
      if (!usage || typeof usage !== "object") continue;
      fileHadUsage = true;

      const timestampMs = entryTimestampMs(entry);
      if (!Number.isFinite(timestampMs) || timestampMs <= 0 || timestampMs > nowMs + 300_000) continue;
      const date = dateInTimezone(new Date(timestampMs), ANALYTICS_TIMEZONE);
      if (date < minDate || date > today) continue;

      const provider = cleanLabel(entry.message.provider, "unknown", 64).toLowerCase();
      const model = cleanLabel(entry.message.model, "unknown", 80);
      if (allowedSet.size > 0 && !allowedSet.has(provider)) {
        fileIgnoredProviders.add(provider);
        continue;
      }

      const uncachedInputTokens = safeNonNegInt(usage.input);
      const cachedInputTokens = safeNonNegInt(usage.cacheRead);
      const cacheWriteTokens = safeNonNegInt(usage.cacheWrite);
      const outputTokens = safeNonNegInt(usage.output);
      const totalTokens = Math.max(
        safeNonNegInt(usage.totalTokens),
        uncachedInputTokens + cachedInputTokens + cacheWriteTokens + outputTokens,
      );
      const rawCost = usage.cost?.total;
      const costUsd = typeof rawCost === "number" && Number.isFinite(rawCost) && rawCost > 0 ? rawCost : null;

      fileIncluded = true;
      if (firstDate === null || date < firstDate) firstDate = date;
      const key = dailyBucketKey(date, provider, model);
      const existing = dailyMap.get(key) ?? {
        date,
        provider,
        model,
        requests: 0,
        uncachedInputTokens: 0,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: null,
      };
      existing.requests += 1;
      existing.uncachedInputTokens += uncachedInputTokens;
      existing.cachedInputTokens += cachedInputTokens;
      existing.cacheWriteTokens += cacheWriteTokens;
      existing.outputTokens += outputTokens;
      existing.totalTokens += totalTokens;
      if (costUsd !== null) {
        existing.estimatedCostUsd = (existing.estimatedCostUsd ?? 0) + costUsd;
      }
      dailyMap.set(key, existing);
    }

    if (fileIncluded) {
      sessionsIncluded++;
    } else if (fileHadUsage) {
      sessionsIgnored++;
      for (const provider of fileIgnoredProviders) {
        ignoredCounts.set(provider, (ignoredCounts.get(provider) ?? 0) + 1);
      }
    }
  }

  const unroundedRows = [...dailyMap.values()]
    .filter((row) => row.requests > 0 || row.totalTokens > 0)
    .sort((a, b) => a.date.localeCompare(b.date) || a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model));

  let costToday = 0;
  let hasCostToday = false;
  let costWindow = 0;
  let hasCostWindow = false;
  const rows: PiUsageRow[] = unroundedRows.map((row) => {
    if (row.estimatedCostUsd !== null) {
      costWindow += row.estimatedCostUsd;
      hasCostWindow = true;
      if (row.date === today) {
        costToday += row.estimatedCostUsd;
        hasCostToday = true;
      }
    }
    return {
      ...row,
      estimatedCostUsd: row.estimatedCostUsd === null ? null : roundUsd(row.estimatedCostUsd),
    };
  });

  const ignoredProviders: PiIgnoredProvider[] = [...ignoredCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 20)
    .map(([provider, sessions]) => ({ provider, sessions }));

  return {
    rows,
    windowStart: minDate,
    windowEnd: today,
    summary: {
      windowDays,
      sessionsScanned,
      sessionsIncluded,
      sessionsIgnored,
      allowedProviders,
      ignoredProviders,
      estimatedCostTodayUsd: hasCostToday ? roundUsd(costToday) : null,
      estimatedCostWindowUsd: hasCostWindow ? roundUsd(costWindow) : null,
    },
    firstDate,
  };
}
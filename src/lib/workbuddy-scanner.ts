import { createReadStream, existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { hostname, platform, release } from "node:os";
import {
  workbuddyUsageWindowDays,
  type WorkbuddyQuota,
  type WorkbuddyUsageRow,
} from "@/lib/workbuddy-connector";

/**
 * 只读扫描本机 WorkBuddy 用量。读取范围严格限定在用量事件：
 * `model-usage`（每次模型请求的 Token 与积分）、`credit-usage`（工具型任务积分）
 * 与 `context-usage`（当前上下文占用）。不读取、不缓存、不上报任何消息正文。
 */

export const WORKBUDDY_TIMEZONE = "Asia/Shanghai";

export interface WorkbuddyScanResult {
  rows: WorkbuddyUsageRow[];
  quota: WorkbuddyQuota;
  filesScanned: number;
  eventsScanned: number;
  firstDate: string | null;
}

interface Aggregate {
  date: string;
  model: string;
  requests: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  totalTokens: number;
  credits: number;
}

interface UsageEvent {
  id?: string;
  type?: string;
  timestamp?: number;
  contextTokens?: number;
  providerData?: {
    conversationRequestId?: string;
    stepSeq?: number;
    messageId?: string;
    traceId?: string;
    model?: string;
    requestModelName?: string;
    credit?: number;
    usage?: {
      requests?: number;
      inputTokens?: number;
      outputTokens?: number;
      totalTokens?: number;
      inputTokensDetails?: { cached_tokens?: number }[];
      outputTokensDetails?: { reasoning_tokens?: number }[];
    };
    rawUsage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
      credit?: number;
      prompt_cache_hit_tokens?: number;
      completion_thinking_tokens?: number;
      completion_tokens_details?: { reasoning_tokens?: number };
    };
  };
}

const dateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: WORKBUDDY_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function workbuddyDate(timestampMs: number): string {
  return dateFormatter.format(new Date(timestampMs));
}

export function resolveWorkbuddyHome(explicit?: string): string {
  const candidate = explicit?.trim() || process.env.WORKBUDDY_HOME?.trim() || join(homedir(), ".workbuddy");
  if (!existsSync(candidate)) throw new Error(`找不到 WorkBuddy 数据目录：${candidate}`);
  return candidate;
}

export function workbuddyDevice() {
  const name = hostname().replace(/[^a-zA-Z0-9._-]/g, "-").slice(0, 60) || "unknown-host";
  return {
    deviceId: `wb-${name}`.slice(0, 63),
    hostname: hostname().slice(0, 80),
    platform: `${platform()}-${release()}`.slice(0, 40),
  };
}

function normModel(event: UsageEvent): string {
  const raw = event.providerData?.model?.trim() || event.providerData?.requestModelName?.trim() || "unknown";
  return raw.replace(/[\p{Cc}\p{Cf}]/gu, "").slice(0, 80) || "unknown";
}

function usageOf(event: UsageEvent) {
  const usage = event.providerData?.usage;
  const raw = event.providerData?.rawUsage;
  const inputTokens = Math.max(0, Math.trunc(usage?.inputTokens ?? raw?.prompt_tokens ?? 0));
  const outputTokens = Math.max(0, Math.trunc(usage?.outputTokens ?? raw?.completion_tokens ?? 0));
  const totalTokens = Math.max(
    Math.max(0, Math.trunc(usage?.totalTokens ?? raw?.total_tokens ?? 0)),
    inputTokens + outputTokens,
  );
  const cachedInputTokens = Math.max(0, Math.trunc(
    usage?.inputTokensDetails?.reduce((sum, item) => sum + (item?.cached_tokens ?? 0), 0)
      || raw?.prompt_cache_hit_tokens
      || 0,
  ));
  const reasoningOutputTokens = Math.max(0, Math.trunc(
    usage?.outputTokensDetails?.reduce((sum, item) => sum + (item?.reasoning_tokens ?? 0), 0)
      || raw?.completion_tokens_details?.reasoning_tokens
      || raw?.completion_thinking_tokens
      || 0,
  ));
  const credits = event.providerData?.credit ?? raw?.credit ?? 0;
  return {
    requests: Math.max(0, Math.trunc(usage?.requests ?? 1)),
    inputTokens,
    cachedInputTokens: Math.min(cachedInputTokens, inputTokens),
    outputTokens,
    reasoningOutputTokens: Math.min(reasoningOutputTokens, outputTokens || reasoningOutputTokens),
    totalTokens,
    credits: Number.isFinite(credits) ? Math.max(0, Number(credits)) : 0,
  };
}

function listSessionFiles(home: string): string[] {
  const projects = join(home, "projects");
  if (!existsSync(projects)) return [];
  const files: string[] = [];
  for (const project of readdirSync(projects, { withFileTypes: true })) {
    if (!project.isDirectory()) continue;
    const directory = join(projects, project.name);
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

export async function scanWorkbuddyUsage(
  home: string,
  options?: { now?: number; windowDays?: number },
): Promise<WorkbuddyScanResult> {
  const now = options?.now ?? Date.now();
  const windowDays = options?.windowDays ?? workbuddyUsageWindowDays;
  const today = workbuddyDate(now);
  const earliest = workbuddyDate(now - (windowDays - 1) * 86_400_000);

  const aggregates = new Map<string, Aggregate>();
  const creditsByDate = new Map<string, number>();
  const seenRequests = new Set<string>();
  let eventSeq = 0;
  let filesScanned = 0;
  let eventsScanned = 0;
  let contextTokens: number | null = null;
  let firstDate: string | null = null;

  for (const file of listSessionFiles(home)) {
    filesScanned++;
    const reader = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
    for await (const line of reader) {
      if (!line.includes('"type"')) continue;
      let event: UsageEvent;
      try {
        event = JSON.parse(line) as UsageEvent;
      } catch {
        continue;
      }
      const type = event.type;
      if (type !== "model-usage" && type !== "credit-usage" && type !== "context-usage"
        && type !== "message" && type !== "function_call") continue;
      if (!event.providerData?.usage && !event.providerData?.rawUsage
        && type !== "credit-usage" && type !== "context-usage") continue;
      eventSeq++;
      const timestampMs = typeof event.timestamp === "number" ? event.timestamp : Number.NaN;
      if (!Number.isFinite(timestampMs) || timestampMs <= 0 || timestampMs > now + 300_000) continue;
      const date = workbuddyDate(timestampMs);
      if (date < earliest || date > today) continue;
      eventsScanned++;
      if (!firstDate || date < firstDate) firstDate = date;

      if (type === "context-usage") {
        if (typeof event.contextTokens === "number" && event.contextTokens >= 0) contextTokens = Math.trunc(event.contextTokens);
        continue;
      }

      if (type === "credit-usage") {
        const extra = usageOf(event).credits;
        creditsByDate.set(date, (creditsByDate.get(date) ?? 0) + extra);
        continue;
      }

      // 同一请求的同一 step 只可能落在一个事件里（message / function_call / model-usage），
      // 用请求号 + step 去重，避免多轮工具调用被重复累计。
      const provider = event.providerData;
      const dedupeKey = provider?.conversationRequestId
        ? `${provider.conversationRequestId}|${provider.stepSeq ?? 0}`
        : `${provider?.traceId ?? ""}|${provider?.messageId ?? event.id ?? `line-${eventSeq}`}`;
      if (seenRequests.has(dedupeKey)) continue;
      seenRequests.add(dedupeKey);

      const usage = usageOf(event);
      creditsByDate.set(date, (creditsByDate.get(date) ?? 0) + usage.credits);

      const model = normModel(event);
      const key = `${date}|${model}`;
      const aggregate = aggregates.get(key) ?? {
        date,
        model,
        requests: 0,
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        reasoningOutputTokens: 0,
        totalTokens: 0,
        credits: 0,
      };
      aggregate.requests += usage.requests;
      aggregate.inputTokens += usage.inputTokens;
      aggregate.cachedInputTokens += usage.cachedInputTokens;
      aggregate.outputTokens += usage.outputTokens;
      aggregate.reasoningOutputTokens += usage.reasoningOutputTokens;
      aggregate.totalTokens += usage.totalTokens;
      aggregate.credits += usage.credits;
      aggregates.set(key, aggregate);
    }
  }

  const rows: WorkbuddyUsageRow[] = [...aggregates.values()]
    .filter((row) => row.requests > 0 || row.totalTokens > 0)
    .sort((a, b) => (a.date === b.date ? b.totalTokens - a.totalTokens : a.date.localeCompare(b.date)))
    .map((row) => ({
      date: row.date,
      model: row.model,
      requests: row.requests,
      inputTokens: Math.min(row.inputTokens, 10_000_000_000),
      cachedInputTokens: Math.min(row.cachedInputTokens, 10_000_000_000),
      outputTokens: Math.min(row.outputTokens, 10_000_000_000),
      reasoningOutputTokens: Math.min(row.reasoningOutputTokens, 10_000_000_000),
      totalTokens: Math.min(row.totalTokens, 10_000_000_000),
      credits: row.credits > 0 ? Number(row.credits.toFixed(4)) : null,
    }))
    .slice(0, 400);

  const windowCredits = [...creditsByDate.values()].reduce((sum, value) => sum + value, 0);
  return {
    rows,
    quota: {
      planLabel: null,
      creditsToday: creditsByDate.has(today) ? Number((creditsByDate.get(today) ?? 0).toFixed(4)) : null,
      creditsWindow: windowCredits > 0 ? Number(windowCredits.toFixed(4)) : null,
      windowDays,
      contextTokens,
      contextWindow: null,
    },
    filesScanned,
    eventsScanned,
    firstDate,
  };
}

export function describeWorkbuddyHome(home: string) {
  return basename(home) || home;
}

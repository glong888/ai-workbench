import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_DSH_ALLOWED_PROVIDERS,
  dshUsageWindowDays,
  estimateDeepSeekOfficialCostCny,
  type DshIgnoredProvider,
  type DshSummary,
  type DshUsageRow,
} from "@/lib/dsh-connector";
import { dateInTimezone } from "@/lib/time";
import { ANALYTICS_TIMEZONE, shiftUsageDate } from "@/lib/usage-analytics";

export interface DshSessionWatermark {
  steps: number;
  uncachedInputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  provider: string;
  model: string;
  lastSeenAt: string;
}

export interface DshWatermarkState {
  version: 1;
  sessions: Record<string, DshSessionWatermark>;
  daily: Record<string, DshUsageRow>;
}

export interface DshScanOptions {
  now?: Date;
  windowDays?: number;
  allowedProviders?: readonly string[];
  previousState?: DshWatermarkState | null;
}

export interface DshScanResult {
  rows: DshUsageRow[];
  summary: DshSummary;
  nextState: DshWatermarkState;
  firstDate: string | null;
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
  const raw = input && input.length > 0 ? input : DEFAULT_DSH_ALLOWED_PROVIDERS;
  const unique = new Set<string>();
  for (const item of raw) {
    const clean = item.trim().toLowerCase();
    if (clean) unique.add(clean);
  }
  return unique.size > 0 ? [...unique] : [...DEFAULT_DSH_ALLOWED_PROVIDERS];
}

function roundCny(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function dailyBucketKey(date: string, provider: string, model: string): string {
  return `${date}\t${provider}\t${model}`;
}

function addIntoDaily(
  daily: Map<string, DshUsageRow>,
  date: string,
  provider: string,
  model: string,
  delta: {
    requests: number;
    uncachedInputTokens: number;
    cachedInputTokens: number;
    cacheWriteTokens: number;
    outputTokens: number;
    estimatedCostCny: number | null;
  },
) {
  const totalTokens = delta.uncachedInputTokens + delta.cachedInputTokens + delta.cacheWriteTokens + delta.outputTokens;
  if (delta.requests <= 0 && totalTokens <= 0) return;
  const key = dailyBucketKey(date, provider, model);
  const existing = daily.get(key) ?? {
    date,
    provider,
    model,
    requests: 0,
    uncachedInputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    estimatedCostCny: null,
  };
  existing.requests += delta.requests;
  existing.uncachedInputTokens += delta.uncachedInputTokens;
  existing.cachedInputTokens += delta.cachedInputTokens;
  existing.cacheWriteTokens += delta.cacheWriteTokens;
  existing.outputTokens += delta.outputTokens;
  existing.totalTokens += totalTokens;
  if (delta.estimatedCostCny !== null) {
    existing.estimatedCostCny = roundCny((existing.estimatedCostCny ?? 0) + delta.estimatedCostCny);
  }
  daily.set(key, existing);
}

/**
 * 只读扫描 DeepSeek Harness (`dsh`) 的 `storages/session_projcache/sessions/session-*.json`，
 * 配合本机水位表实现跨天长会话的增量拆分与 provider 白名单过滤。
 */
export function scanDshDirectory(dshHome: string, options: DshScanOptions = {}): DshScanResult {
  const now = options.now ?? new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const windowDays = Math.max(1, Math.min(92, Math.trunc(options.windowDays ?? dshUsageWindowDays)));
  const today = dateInTimezone(now, ANALYTICS_TIMEZONE);
  const minDate = shiftUsageDate(today, -(windowDays - 1));
  const allowedProviders = normalizeAllowedProviders(options.allowedProviders);
  const allowedSet = new Set(allowedProviders);

  const prevSessions: Record<string, DshSessionWatermark> = { ...(options.previousState?.sessions ?? {}) };
  const dailyMap = new Map<string, DshUsageRow>();
  for (const row of Object.values(options.previousState?.daily ?? {})) {
    if (!row || row.date < minDate || row.date > today) continue;
    const prov = row.provider.trim().toLowerCase();
    if (!allowedSet.has(prov)) continue;
    dailyMap.set(dailyBucketKey(row.date, prov, row.model), { ...row, provider: prov });
  }

  const sessionsDir = join(dshHome, "storages", "session_projcache", "sessions");
  let entries: string[] = [];
  try {
    entries = readdirSync(sessionsDir).filter((name) => name.endsWith(".json"));
  } catch {
    entries = [];
  }

  let sessionsScanned = 0;
  let sessionsIncluded = 0;
  let sessionsIgnored = 0;
  const ignoredCounts = new Map<string, number>();

  for (const fileName of entries) {
    const filePath = join(sessionsDir, fileName);
    let parsed: Record<string, unknown>;
    let mtimeMs = nowMs;
    try {
      const stat = statSync(filePath);
      if (!stat.isFile()) continue;
      mtimeMs = stat.mtimeMs;
      parsed = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
    } catch {
      continue;
    }

    sessionsScanned++;
    const record = (parsed.record && typeof parsed.record === "object" ? parsed.record : null) as Record<string, unknown> | null;
    const rows = (record?.rows && typeof record.rows === "object" ? record.rows : null) as Record<string, unknown> | null;
    const identity = (record?.identity && typeof record.identity === "object" ? record.identity : null) as Record<string, unknown> | null;
    if (!rows) continue;

    const tokenVal = ((rows.tokenUsage as Record<string, unknown> | undefined)?.val ?? null) as Record<string, unknown> | null;
    const totals = (tokenVal?.totals && typeof tokenVal.totals === "object" ? tokenVal.totals : null) as Record<string, unknown> | null;
    const statsVal = ((rows.sessionStats as Record<string, unknown> | undefined)?.val ?? null) as Record<string, unknown> | null;
    const modelVal = ((rows.modelSelection as Record<string, unknown> | undefined)?.val ?? null) as Record<string, unknown> | null;
    const lastUsed = (modelVal?.lastUsed && typeof modelVal.lastUsed === "object" ? modelVal.lastUsed : null) as Record<string, unknown> | null;
    const metaVal = ((rows.sessionListMetadata as Record<string, unknown> | undefined)?.val ?? null) as Record<string, unknown> | null;

    const steps = safeNonNegInt(statsVal?.steps);
    const uncachedInputTokens = safeNonNegInt(totals?.uncachedInputTokens);
    const cachedInputTokens = safeNonNegInt(totals?.cacheReadTokens);
    const cacheWriteTokens = safeNonNegInt(totals?.cacheWriteTokens);
    const outputTokens = safeNonNegInt(totals?.outputTokens);
    const totalTokens = uncachedInputTokens + cachedInputTokens + cacheWriteTokens + outputTokens;

    if (steps <= 0 && totalTokens <= 0) continue;

    const provider = cleanLabel(lastUsed?.provider, "unknown", 64).toLowerCase();
    const model = cleanLabel(lastUsed?.model, "unknown", 80);
    const sessionId = fileName.replace(/\.json$/i, "");
    const prev = prevSessions[sessionId];

    // Always advance the watermark even for ignored providers so a later switch back
    // to an allowed provider never retroactively counts relay usage.
    const nextWatermark: DshSessionWatermark = {
      steps,
      uncachedInputTokens,
      cachedInputTokens,
      cacheWriteTokens,
      outputTokens,
      provider,
      model,
      lastSeenAt: nowIso,
    };

    if (!allowedSet.has(provider)) {
      sessionsIgnored++;
      ignoredCounts.set(provider, (ignoredCounts.get(provider) ?? 0) + 1);
      prevSessions[sessionId] = nextWatermark;
      continue;
    }

    sessionsIncluded++;

    if (!prev) {
      const lastPromptMs = safeNonNegInt(metaVal?.lastPromptAt);
      const createdAtMs = safeNonNegInt(identity?.createdAt);
      const eventMs = lastPromptMs > 0 ? lastPromptMs : (createdAtMs > 0 ? createdAtMs : mtimeMs);
      const sessionDate = dateInTimezone(new Date(eventMs), ANALYTICS_TIMEZONE);
      if (sessionDate >= minDate && sessionDate <= today) {
        const estimatedCostCny = estimateDeepSeekOfficialCostCny(
          provider,
          model,
          { uncachedInputTokens, cachedInputTokens, outputTokens },
          eventMs,
        );
        addIntoDaily(dailyMap, sessionDate, provider, model, {
          requests: steps,
          uncachedInputTokens,
          cachedInputTokens,
          cacheWriteTokens,
          outputTokens,
          estimatedCostCny,
        });
      }
      prevSessions[sessionId] = nextWatermark;
      continue;
    }

    const dSteps = Math.max(0, steps - prev.steps);
    const dUncached = Math.max(0, uncachedInputTokens - prev.uncachedInputTokens);
    const dCacheRead = Math.max(0, cachedInputTokens - prev.cachedInputTokens);
    const dCacheWrite = Math.max(0, cacheWriteTokens - prev.cacheWriteTokens);
    const dOutput = Math.max(0, outputTokens - prev.outputTokens);

    if (dSteps > 0 || dUncached > 0 || dCacheRead > 0 || dCacheWrite > 0 || dOutput > 0) {
      const estimatedCostCny = estimateDeepSeekOfficialCostCny(
        provider,
        model,
        { uncachedInputTokens: dUncached, cachedInputTokens: dCacheRead, outputTokens: dOutput },
        nowMs,
      );
      addIntoDaily(dailyMap, today, provider, model, {
        requests: dSteps,
        uncachedInputTokens: dUncached,
        cachedInputTokens: dCacheRead,
        cacheWriteTokens: dCacheWrite,
        outputTokens: dOutput,
        estimatedCostCny,
      });
    }

    prevSessions[sessionId] = nextWatermark;
  }

  const allRows = [...dailyMap.values()]
    .filter((row) => row.date >= minDate && row.date <= today && (row.requests > 0 || row.totalTokens > 0))
    .sort((a, b) => a.date.localeCompare(b.date) || a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model));
  const rows = allRows.length > 400 ? allRows.slice(allRows.length - 400) : allRows;

  const nextDaily: Record<string, DshUsageRow> = {};
  let costToday = 0;
  let hasCostToday = false;
  let costWindow = 0;
  let hasCostWindow = false;
  let firstDate: string | null = null;

  for (const row of allRows) {
    nextDaily[dailyBucketKey(row.date, row.provider, row.model)] = row;
  }
  for (const row of rows) {
    if (firstDate === null || row.date < firstDate) firstDate = row.date;
    if (row.estimatedCostCny !== null) {
      costWindow += row.estimatedCostCny;
      hasCostWindow = true;
      if (row.date === today) {
        costToday += row.estimatedCostCny;
        hasCostToday = true;
      }
    }
  }

  const ignoredProviders: DshIgnoredProvider[] = [...ignoredCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 20)
    .map(([provider, sessions]) => ({ provider, sessions }));

  return {
    rows,
    summary: {
      windowDays,
      sessionsScanned,
      sessionsIncluded,
      sessionsIgnored,
      allowedProviders,
      ignoredProviders,
      estimatedCostTodayCny: hasCostToday ? roundCny(costToday) : null,
      estimatedCostWindowCny: hasCostWindow ? roundCny(costWindow) : null,
    },
    nextState: {
      version: 1,
      sessions: prevSessions,
      daily: nextDaily,
    },
    firstDate,
  };
}

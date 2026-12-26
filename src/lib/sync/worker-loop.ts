import { ANALYTICS_TIMEZONE } from "@/lib/usage-analytics";
import { hasWorkspaceDb } from "@/db/client";
import { findPendingChampionNotificationDate, workspaceIds } from "@/db/identity";
import { pruneNewsItems } from "@/db/news";
import { pruneSharedQuotaHistory } from "@/db/shared-quota";
import { pruneSiteAiCache } from "@/db/site-ai";
import {
  claimSyncRequest,
  failInterruptedSyncRuns,
  finishSyncRequest,
  getSyncIntervalMinutes,
  listAccounts,
  pendingSyncRequests,
  pruneSyncHistory,
  requeueInterruptedSyncRequests,
  requeueSyncRequest,
} from "@/db/repositories";
import { hasCodexLogin } from "@/lib/adapters/codex";
import { syncAccount } from "@/lib/sync/runner";
import { inWorkspace, workspaceId } from "@/lib/workspace";
import { checkAndNotifyDailyChampion } from "@/lib/sync/daily-champion";
import { dateInTimezone } from "@/lib/time";
import type { RadarSyncSummary } from "@/lib/ai-radar-sync";
import type { RadarSyncKey } from "@/lib/ai-radar";

export interface WorkerLoopOptions {
  sync?: typeof syncAccount;
  syncNews?: () => Promise<unknown>;
  newsIntervalMs?: number;
  syncRadar?: (scope: RadarSyncKey | "all") => Promise<RadarSyncSummary | void>;
  radarIntervalMs?: number;
  checkDailyChampion?: (timezone: string, baseUrl: string, targetDate?: string) => Promise<boolean | void>;
  now?: () => number;
  isShuttingDown?: () => boolean;
  onError?: (message: string, error: unknown) => void;
}

const MANUAL_BATCH_SIZE = 10;
const MANUAL_CONCURRENCY = 4;
const MANUAL_PER_SITE = 2;
const PRUNE_INTERVAL_MS = 24 * 60 * 60_000;

function defaultNewsIntervalMs(): number {
  const envMinutes = Number(process.env.AIW_FEED_SYNC_INTERVAL_MINUTES);
  const minutes = Number.isFinite(envMinutes) && envMinutes >= 10 && envMinutes <= 1440 ? envMinutes : 60;
  return minutes * 60_000;
}

function radarIntervals(override?: number): Record<RadarSyncKey, number> {
  const envMinutes = Number(process.env.AIW_RADAR_SYNC_INTERVAL_MINUTES);
  const interval = override ?? (envMinutes >= 30 && envMinutes <= 1440 ? envMinutes * 60_000 : null);
  return { releases: interval ?? 3600_000, leaderboard: interval ?? 7200_000, priceai: interval ?? 14400_000 };
}

export function createWorkerLoop(options: WorkerLoopOptions = {}) {
  const sync = options.sync ?? syncAccount;
  const syncNews = options.syncNews;
  const newsIntervalMs = options.newsIntervalMs ?? defaultNewsIntervalMs();
  const syncRadar = options.syncRadar;
  const radarPeriod = radarIntervals(options.radarIntervalMs);
  const checkDailyChampion = options.checkDailyChampion ?? checkAndNotifyDailyChampion;
  const now = options.now ?? (() => Date.now());
  const isShuttingDown = options.isShuttingDown ?? (() => false);
  const onError = options.onError ?? ((message: string, error: unknown) => console.error(message, error));

  const lastSyncAt = new Map<string, number>();
  const backoffUntil = new Map<string, number>();
  const failures = new Map<string, number>();
  const initialized = new Set<number>();
  const lastPrunedAt = new Map<number, number>();
  let lastSharedQuotaPrunedAt = 0;
  let lastNewsSyncAt = 0;
  const radarDue = { releases: 0, leaderboard: 0, priceai: 0 };
  const radarFailures = { releases: 0, leaderboard: 0, priceai: 0 };
  let lastChampionCheckDate = "";
  const championRetryState = new Map<string, { retries: number; retryAfter: number }>();
  let recoveredPendingChampion = false;
  const exhaustedChampionDates = new Set<string>();
  let tickRunning = false;
  const manualSites = new Map<string, string>();
  const manualBatches = new Set<Promise<void>>();
  let lastWorkspace = 0;

  const syncKey = (accountId: number) => `${workspaceId()}:${accountId}`;

  async function syncDueRadar(current: number) {
    if (!syncRadar) return;
    const keys: RadarSyncKey[] = ["releases", "leaderboard", "priceai"];
    const due = keys.filter(key => current >= radarDue[key]);
    const batches: (RadarSyncKey | "all")[] = due.length === keys.length ? ["all"] : due;
    await Promise.all(batches.map(async scope => {
      let summary: RadarSyncSummary | void;
      try {
        summary = await syncRadar(scope);
      } catch (error) {
        onError(`worker ai radar ${scope} sync failed`, error);
        summary = {};
      }
      for (const key of scope === "all" ? keys : [scope]) {
        const failed = summary && (!summary[key]?.ok || (key === "leaderboard" && summary.leaderboard?.partial));
        radarFailures[key] = failed ? radarFailures[key] + 1 : 0;
        const retry = 10 * 60_000 * 2 ** Math.min(radarFailures[key] - 1, 5);
        radarDue[key] = current + (failed ? Math.min(retry, radarPeriod[key]) : radarPeriod[key]);
      }
    }));
  }

  async function processRequest(id: number, accountId: number): Promise<void> {
    if (!claimSyncRequest(id)) return;
    try {
      const outcome = await sync(accountId, "manual");
      if (outcome.status === "busy") {
        requeueSyncRequest(id);
        return;
      }
      const key = syncKey(accountId);
      failures.set(key, 0);
      backoffUntil.delete(key);
      lastSyncAt.set(key, now());
      finishSyncRequest(id, outcome.status === "error" ? "error" : "done", outcome.message);
    } catch (error) {
      onError(`worker request ${id} for account ${accountId} failed`, error);
      backoffUntil.set(syncKey(accountId), now() + 5_000);
      try {
        finishSyncRequest(id, "error", "同步任务异常中断");
      } catch (finishError) {
        onError(`worker failed to finalize request ${id}`, finishError);
      }
    }
  }

  async function processAutomaticSync(): Promise<void> {
    const interval = getSyncIntervalMinutes() * 60_000;
    for (const account of listAccounts()) {
      if (isShuttingDown()) return;
      if (account.kind !== "relay" || account.adapter === "manual") continue;
      if (account.adapter === "codex" && !hasCodexLogin(account.id)) continue;
      const key = syncKey(account.id);
      if (manualSites.has(key)) continue;
      const currentNow = now();
      const last = lastSyncAt.get(key);
      const dueAt = Math.max(backoffUntil.get(key) ?? 0, last === undefined ? 0 : last + interval);
      if (currentNow < dueAt) continue;
      let outcome;
      try {
        outcome = await sync(account.id, "worker");
      } catch (error) {
        onError(`worker automatic sync for account ${account.id} failed`, error);
        outcome = { status: "error" as const, message: "同步任务异常中断" };
      }
      const doneAt = now();
      if (outcome.status === "busy") {
        backoffUntil.set(key, doneAt + 5_000);
      } else if (outcome.status === "error") {
        const count = (failures.get(key) || 0) + 1;
        failures.set(key, count);
        const backoff = Math.min(interval * 2 ** count, 6 * 60 * 60_000);
        lastSyncAt.set(key, doneAt);
        backoffUntil.set(key, doneAt + backoff + Math.floor(Math.random() * 30_000));
      } else {
        failures.set(key, 0);
        backoffUntil.delete(key);
        lastSyncAt.set(key, doneAt);
      }
    }
  }

  function activeWorkspaceIds(): number[] {
    return [...new Set([1, ...workspaceIds()])].filter((id) => inWorkspace(id, () => hasWorkspaceDb()));
  }

  // Both passes can reach a workspace first, so recovery must run once before any sync there.
  function recoverInterrupted(id: number): void {
    if (initialized.has(id)) return;
    requeueInterruptedSyncRequests();
    failInterruptedSyncRuns();
    initialized.add(id);
  }

  function syncSite(baseUrl: unknown, adapter: unknown) {
    if (typeof baseUrl === "string") {
      try { return new URL(baseUrl).hostname; } catch { /* The adapter reports the invalid address. */ }
    }
    return String(adapter);
  }

  // Interleave workspaces before filling the available slots. A later poll may use
  // free slots while a slow manual request from an earlier poll is still running.
  async function drainBatch(): Promise<void> {
    if (isShuttingDown() || manualSites.size >= MANUAL_CONCURRENCY) return;
    const ids = activeWorkspaceIds();
    const offset = ids.indexOf(lastWorkspace) + 1;
    const queues = [...ids.slice(offset), ...ids.slice(0, offset)].map(id => {
      try {
        return inWorkspace(id, () => {
          recoverInterrupted(id);
          return pendingSyncRequests(MANUAL_BATCH_SIZE).map(row => ({
            workspace: id, id: Number(row.id), accountId: Number(row.account_id),
            key: syncKey(Number(row.account_id)),
            site: syncSite(row.base_url, row.adapter),
          }));
        });
      } catch (error) {
        onError(`worker workspace ${id} manual requests failed`, error);
        return [];
      }
    });
    const pending: (typeof queues)[number] = [];
    for (let index = 0; index < MANUAL_BATCH_SIZE; index++) {
      for (const queue of queues) if (queue[index]) pending.push(queue[index]);
    }

    async function runSlot() {
      while (!isShuttingDown() && manualSites.size < MANUAL_CONCURRENCY) {
        const sites = [...manualSites.values()];
        const next = pending.findIndex(job => !manualSites.has(job.key)
          && sites.filter(site => site === job.site).length < MANUAL_PER_SITE);
        if (next < 0) return;
        const [job] = pending.splice(next, 1);
        lastWorkspace = job.workspace;
        manualSites.set(job.key, job.site);
        try {
          await inWorkspace(job.workspace, () => processRequest(job.id, job.accountId));
        } catch (error) {
          onError(`worker workspace ${job.workspace} manual request failed`, error);
        } finally {
          manualSites.delete(job.key);
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(MANUAL_CONCURRENCY, pending.length) }, runSlot));
  }

  function drainRequests(): Promise<void> {
    const batch = drainBatch().finally(() => manualBatches.delete(batch));
    manualBatches.add(batch);
    return batch;
  }

  async function waitForManualRequests(): Promise<void> {
    await Promise.allSettled([...manualBatches]);
  }

  async function tick(): Promise<void> {
    if (tickRunning || isShuttingDown()) return;
    tickRunning = true;
    try {
      // Pass 1: recover interrupted state and drain manual refresh queues across all workspaces first.
      await drainRequests();
      // Pass 2: run periodic automatic syncs and daily history pruning.
      for (const id of activeWorkspaceIds()) {
        if (isShuttingDown()) break;
        try {
          await inWorkspace(id, async () => {
            recoverInterrupted(id);
            await processAutomaticSync();
            const currentNow = now();
            if (currentNow - (lastPrunedAt.get(id) ?? 0) >= PRUNE_INTERVAL_MS) {
              pruneSyncHistory(currentNow);
              lastPrunedAt.set(id, currentNow);
            }
          });
        } catch (error) {
          onError(`worker workspace ${id} automatic sync failed`, error);
        }
      }
      if (!isShuttingDown()) {
        const currentNow = now();
        if (syncNews && currentNow - lastNewsSyncAt >= newsIntervalMs) {
          lastNewsSyncAt = currentNow;
          try {
            await syncNews();
          } catch (error) {
            onError("worker news feed sync failed", error);
          }
        }
        await syncDueRadar(currentNow);
        if (currentNow - lastSharedQuotaPrunedAt >= PRUNE_INTERVAL_MS) {
          try {
            pruneSharedQuotaHistory(currentNow);
            pruneNewsItems(currentNow);
            pruneSiteAiCache(currentNow);
            lastSharedQuotaPrunedAt = currentNow;
          } catch (error) {
            onError("worker global pruning failed", error);
          }
        }
        // 每日冠军检查：在新闻/雷达/清理完成后重新取当前时间，避免跨午夜错判日期
        let championTargetDate = "";
        let championCurrentDate = "";
        try {
          const timezone = ANALYTICS_TIMEZONE;
          const championNow = now();
          championCurrentDate = dateInTimezone(new Date(championNow), timezone);
          const timeParts = new Intl.DateTimeFormat("en-CA", {
            timeZone: timezone,
            hour: "2-digit",
            minute: "2-digit",
            hourCycle: "h23",
          }).formatToParts(new Date(championNow));
          const hour = Number(timeParts.find((part) => part.type === "hour")?.value ?? -1);
          const minute = Number(timeParts.find((part) => part.type === "minute")?.value ?? -1);

          const isDue = (date: string) => {
            const state = championRetryState.get(date);
            return !state || championNow >= state.retryAfter;
          };

          // 1) 23:50-23:59 窗口内优先启动当天尚未完成的评选（不被昨日恢复任务或退避阻塞）
          const inWindow = hour === 23 && minute >= 50 && lastChampionCheckDate !== championCurrentDate;
          if (inWindow && isDue(championCurrentDate)) {
            championTargetDate = championCurrentDate;
          } else {
            // 2) 优先推进已处于跨午夜重试队列中且到期的前序日期
            for (const [date] of championRetryState) {
              if (date !== championCurrentDate && isDue(date)) {
                championTargetDate = date;
                break;
              }
            }
            // 3) 若暂无到期重试任务，则从身份库逐条恢复昨日起未完成通知的历史记录
            if (!championTargetDate && !recoveredPendingChampion) {
              const yesterdayDate = new Date(`${championCurrentDate}T12:00:00Z`);
              yesterdayDate.setUTCDate(yesterdayDate.getUTCDate() - 1);
              const skipDates = [...new Set([...exhaustedChampionDates, ...championRetryState.keys()])];
              const pendingFromDb = findPendingChampionNotificationDate(
                yesterdayDate.toISOString().slice(0, 10),
                skipDates,
              );
              if (pendingFromDb) {
                championTargetDate = pendingFromDb;
              } else if (championRetryState.size === 0) {
                recoveredPendingChampion = true;
              }
            }
          }

          if (championTargetDate) {
            const baseUrl = process.env.AIW_BASE_URL || "";
            const completed = (await checkDailyChampion(timezone, baseUrl, championTargetDate)) !== false;
            if (completed) {
              if (championTargetDate === championCurrentDate) lastChampionCheckDate = championCurrentDate;
              exhaustedChampionDates.add(championTargetDate);
              championRetryState.delete(championTargetDate);
            } else {
              const nextRetries = (championRetryState.get(championTargetDate)?.retries ?? 0) + 1;
              if (nextRetries <= 3) {
                championRetryState.set(championTargetDate, { retries: nextRetries, retryAfter: now() + 60_000 });
              } else {
                if (championTargetDate === championCurrentDate) lastChampionCheckDate = championCurrentDate;
                exhaustedChampionDates.add(championTargetDate);
                championRetryState.delete(championTargetDate);
              }
            }
          }
        } catch (error) {
          if (championTargetDate) {
            const nextRetries = (championRetryState.get(championTargetDate)?.retries ?? 0) + 1;
            if (nextRetries <= 3) {
              championRetryState.set(championTargetDate, { retries: nextRetries, retryAfter: now() + 60_000 });
            } else {
              if (championTargetDate === championCurrentDate) lastChampionCheckDate = championCurrentDate;
              exhaustedChampionDates.add(championTargetDate);
              championRetryState.delete(championTargetDate);
            }
          }
          onError("worker daily champion check failed", error);
        }
      }
    } finally {
      tickRunning = false;
    }
  }

  return { tick, drainRequests, waitForManualRequests };
}

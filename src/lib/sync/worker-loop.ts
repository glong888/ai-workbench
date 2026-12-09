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

export interface WorkerLoopOptions {
  sync?: typeof syncAccount;
  syncNews?: () => Promise<unknown>;
  newsIntervalMs?: number;
  syncRadar?: () => Promise<unknown>;
  radarIntervalMs?: number;
  checkDailyChampion?: (timezone: string, baseUrl: string, targetDate?: string) => Promise<boolean | void>;
  now?: () => number;
  isShuttingDown?: () => boolean;
  onError?: (message: string, error: unknown) => void;
}

const PRUNE_INTERVAL_MS = 24 * 60 * 60_000;

function defaultNewsIntervalMs(): number {
  const envMinutes = Number(process.env.AIW_FEED_SYNC_INTERVAL_MINUTES);
  const minutes = Number.isFinite(envMinutes) && envMinutes >= 10 && envMinutes <= 1440 ? envMinutes : 60;
  return minutes * 60_000;
}

function defaultRadarIntervalMs(): number {
  const envMinutes = Number(process.env.AIW_RADAR_SYNC_INTERVAL_MINUTES);
  const minutes = Number.isFinite(envMinutes) && envMinutes >= 30 && envMinutes <= 1440 ? envMinutes : 240;
  return minutes * 60_000;
}

export function createWorkerLoop(options: WorkerLoopOptions = {}) {
  const sync = options.sync ?? syncAccount;
  const syncNews = options.syncNews;
  const newsIntervalMs = options.newsIntervalMs ?? defaultNewsIntervalMs();
  const syncRadar = options.syncRadar;
  const radarIntervalMs = options.radarIntervalMs ?? defaultRadarIntervalMs();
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
  let lastRadarSyncAt = 0;
  let lastChampionCheckDate = "";
  const championRetryState = new Map<string, { retries: number; retryAfter: number }>();
  let recoveredPendingChampion = false;
  const exhaustedChampionDates = new Set<string>();
  let tickRunning = false;

  const syncKey = (accountId: number) => `${workspaceId()}:${accountId}`;

  async function processRequests(): Promise<void> {
    for (const request of pendingSyncRequests(10)) {
      if (isShuttingDown()) return;
      const id = Number(request.id);
      const accountId = Number(request.account_id);
      if (!claimSyncRequest(id)) continue;
      try {
        const outcome = await sync(accountId, "manual");
        if (outcome.status === "busy") {
          requeueSyncRequest(id);
          continue;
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
  }

  async function processAutomaticSync(): Promise<void> {
    const interval = getSyncIntervalMinutes() * 60_000;
    for (const account of listAccounts()) {
      if (isShuttingDown()) return;
      if (account.kind !== "relay" || account.adapter === "manual") continue;
      if (account.adapter === "codex" && !hasCodexLogin(account.id)) continue;
      const key = syncKey(account.id);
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

  async function tick(): Promise<void> {
    if (tickRunning || isShuttingDown()) return;
    tickRunning = true;
    try {
      const ids = activeWorkspaceIds();
      // Pass 1: recover interrupted state and drain manual refresh queues across all workspaces first.
      for (const id of ids) {
        if (isShuttingDown()) break;
        try {
          await inWorkspace(id, async () => {
            if (!initialized.has(id)) {
              requeueInterruptedSyncRequests();
              failInterruptedSyncRuns();
              initialized.add(id);
            }
            await processRequests();
          });
        } catch (error) {
          onError(`worker workspace ${id} manual requests failed`, error);
        }
      }
      // Pass 2: run periodic automatic syncs and daily history pruning.
      for (const id of ids) {
        if (isShuttingDown()) break;
        try {
          await inWorkspace(id, async () => {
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
        if (syncRadar && currentNow - lastRadarSyncAt >= radarIntervalMs) {
          lastRadarSyncAt = currentNow;
          try {
            await syncRadar();
          } catch (error) {
            onError("worker ai radar sync failed", error);
          }
        }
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
          const timezone = process.env.AIW_TIMEZONE || "Asia/Shanghai";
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

  return { tick };
}

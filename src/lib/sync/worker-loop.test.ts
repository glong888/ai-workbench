import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDb, getDb } from "@/db/client";
import { claimDailyChampionNotification, closeIdentity, getIdentityDb, getPreviousChampionQuote, getTodayChampion, setLogin, updateChampionQuote, updateMemberProfile } from "@/db/identity";
import { POST as signIn } from "@/app/api/auth/login/route";
import { GET as getChampionStatus } from "@/app/api/me/champion-status/route";
import { createSharedQuotaPool, issueSharedQuotaToken, recordSharedQuotaReport } from "@/db/shared-quota";
import { BUCKET_MS } from "@/lib/shared-quota";
import {
  beginSyncRun,
  claimSyncRequest,
  createAccount,
  latestSyncRequest,
  pruneSyncHistory,
  queueSyncRequest,
  recentSyncRuns,
  updateSettings,
} from "@/db/repositories";
import { recordWorkerHeartbeat, workerHeartbeat, workspaceSyncStatus } from "@/lib/sync/worker-status";
import { createWorkerLoop } from "@/lib/sync/worker-loop";
import { checkAndNotifyDailyChampion } from "@/lib/sync/daily-champion";
import { saveUsageScan } from "@/db/usage-analytics";
import * as email from "@/lib/email";
import { inWorkspace, workspaceId } from "@/lib/workspace";

let dir: string;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "aiw-worker-loop-"));
  vi.stubEnv("AIW_DATA_DIR", dir);
  vi.stubEnv("AIW_MASTER_KEY", randomBytes(32).toString("base64"));
  await setLogin("owner", "fixture-password-only");
  await setLogin("member", "fixture-password-only");
  await setLogin("unused", "fixture-password-only");
});

afterEach(() => {
  closeDb();
  closeIdentity();
  rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("Worker loop reliability, ordering, recovery, and pruning", () => {
  it("retries only a degraded leaderboard with backoff, independently of hourly models and four-hour prices", async () => {
    vi.stubEnv("AIW_RADAR_SYNC_INTERVAL_MINUTES", "");
    const start = Date.parse("2026-12-12T02:00:00Z");
    let clock = start;
    const calls: string[] = [];
    const loop = createWorkerLoop({
      now: () => clock,
      syncRadar: async scope => {
        calls.push(scope);
        return { releases: { ok: true, count: 5, newlyAdded: 0 }, priceai: { ok: true, count: 1 },
          leaderboard: { ok: true, count: 20, partial: calls.length < 3 } };
      },
    });
    for (const minute of [0, 9, 10, 20, 30, 60, 120, 150]) {
      clock = start + minute * 60_000;
      await loop.tick();
    }
    expect(calls).toEqual(["all", "leaderboard", "leaderboard", "releases", "releases", "leaderboard"]);
  });

  it("sends champion mail to the member's configured mailbox and skips members without one", async () => {
    const send = vi.spyOn(email, "sendChampionNotification").mockResolvedValue(undefined);
    const date = "2026-12-05";
    const followingDate = "2026-12-06";
    const origin = "https://workbench.example.test";
    updateMemberProfile(2, { notificationEmail: "winner@example.test" });

    inWorkspace(1, () => {
      const account = createAccount({ name: "First champion", kind: "relay", adapter: "sub2api" });
      saveUsageScan(account.id, [{ date, tokens: 100, requests: 1, actualCost: null, currency: null }], date, new Date().toISOString());
    });
    inWorkspace(2, () => {
      const account = createAccount({ name: "Next champion", kind: "relay", adapter: "sub2api" });
      saveUsageScan(account.id, [{ date: followingDate, tokens: 200, requests: 1, actualCost: null, currency: null }], followingDate, new Date().toISOString());
    });

    vi.setSystemTime(new Date(`${date}T15:50:00Z`));
    await checkAndNotifyDailyChampion("Asia/Shanghai", origin);
    expect(getTodayChampion(date)?.userId).toBe(1);
    expect(send).not.toHaveBeenCalled();

    vi.setSystemTime(new Date(`${followingDate}T15:50:00Z`));
    await checkAndNotifyDailyChampion("Asia/Shanghai", origin);
    await checkAndNotifyDailyChampion("Asia/Shanghai", origin);
    expect(send).toHaveBeenCalledExactlyOnceWith("winner@example.test", "成员 02", `${origin}/login?quote=${followingDate}`, {
      awardDate: followingDate,
      idempotencyKey: `daily-champion/${followingDate}/2`,
    });
  });

  it("includes Gemini synced tokens in daily champion ranking and breaks token ties by requests", async () => {
    const send = vi.spyOn(email, "sendChampionNotification").mockResolvedValue(undefined);
    const date = "2026-12-05";
    const origin = "https://workbench.example.test";
    const sampledAt = `${date}T12:00:00.000Z`;
    const sampledMs = Date.parse(sampledAt);
    const bucketStartMs = Math.floor(sampledMs / BUCKET_MS) * BUCKET_MS;
    vi.setSystemTime(new Date(sampledMs));

    updateMemberProfile(2, { notificationEmail: "float@example.test" });

    // User 1 has 80M API relay tokens + 110M Gemini tokens = 190M total
    inWorkspace(1, () => {
      const account = createAccount({ name: "Relay", kind: "relay", adapter: "sub2api" });
      saveUsageScan(account.id, [{ date, tokens: 80_000_000, requests: 300, actualCost: null, currency: null }], date, sampledAt);
    });
    const poolId = createSharedQuotaPool(1, { name: "Gemini", memberUserIds: [2] });
    const u1Tok = issueSharedQuotaToken(1, poolId, sampledMs).token;
    const u2Tok = issueSharedQuotaToken(2, poolId, sampledMs).token;
    recordSharedQuotaReport(u1Tok, {
      version: 1,
      deviceId: "u1-dev",
      sampledAt,
      quota: [],
      buckets: [{
        bucketStartMs,
        modelPool: "gemini",
        model: "Gemini 4 Neon",
        requests: 500,
        inputTokens: 100_000_000,
        cacheReadTokens: 0,
        outputTokens: 10_000_000,
        costUsd: 100,
      }],
    }, sampledMs);

    // User 2 has 0 API relay tokens + 200M Gemini tokens = 200M total -> MUST win!
    recordSharedQuotaReport(u2Tok, {
      version: 1,
      deviceId: "u2-dev",
      sampledAt,
      quota: [],
      buckets: [{
        bucketStartMs,
        modelPool: "gemini",
        model: "Gemini 4 Neon",
        requests: 900,
        inputTokens: 190_000_000,
        cacheReadTokens: 0,
        outputTokens: 10_000_000,
        costUsd: 150,
      }],
    }, sampledMs);

    vi.setSystemTime(new Date(`${date}T15:50:00Z`));
    await checkAndNotifyDailyChampion("Asia/Shanghai", origin);
    expect(getTodayChampion(date)?.userId).toBe(2);
    expect(send).toHaveBeenCalledExactlyOnceWith("float@example.test", "成员 02", `${origin}/login?quote=${date}`, {
      awardDate: date,
      idempotencyKey: `daily-champion/${date}/2`,
    });

    // Tie-break check on next day: equal tokens (1000 each), user 2 has more requests -> user 2 wins
    const nextDate = "2026-12-06";
    inWorkspace(1, () => {
      const account = createAccount({ name: "Relay2", kind: "relay", adapter: "sub2api" });
      saveUsageScan(account.id, [{ date: nextDate, tokens: 1000, requests: 5, actualCost: null, currency: null }], nextDate, `${nextDate}T12:00:00.000Z`);
    });
    inWorkspace(2, () => {
      const account = createAccount({ name: "Relay3", kind: "relay", adapter: "sub2api" });
      saveUsageScan(account.id, [{ date: nextDate, tokens: 1000, requests: 12, actualCost: null, currency: null }], nextDate, `${nextDate}T12:00:00.000Z`);
    });
    vi.setSystemTime(new Date(`${nextDate}T15:50:00Z`));
    await checkAndNotifyDailyChampion("Asia/Shanghai", origin);
    await checkAndNotifyDailyChampion("Asia/Shanghai", origin);
    expect(getTodayChampion(date)?.userId).toBe(2);
    expect(getTodayChampion(nextDate)?.userId).toBe(2);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenNthCalledWith(2, "float@example.test", "成员 02", `${origin}/login?quote=${nextDate}`, {
      awardDate: nextDate,
      idempotencyKey: `daily-champion/${nextDate}/2`,
    });
  });

  it("retains previous champion history and falls back to the member's previous quote on consecutive wins", async () => {
    const send = vi.spyOn(email, "sendChampionNotification").mockResolvedValue(undefined);
    const day1 = "2026-12-08";
    const day2 = "2026-12-09";
    const day3 = "2026-12-10";
    const origin = "https://workbench.example.test";
    updateMemberProfile(2, { notificationEmail: "streak@example.test" });

    inWorkspace(2, () => {
      const account = createAccount({ name: "Streak Relay", kind: "relay", adapter: "sub2api" });
      saveUsageScan(account.id, [
        { date: day1, tokens: 500, requests: 5, actualCost: null, currency: null },
        { date: day2, tokens: 800, requests: 8, actualCost: null, currency: null },
      ], day2, `${day2}T12:00:00.000Z`);
    });

    vi.setSystemTime(new Date(`${day1}T15:50:00Z`));
    await checkAndNotifyDailyChampion("Asia/Shanghai", origin);
    expect(updateChampionQuote(2, day1, "第一天名言")).toBe(true);

    vi.setSystemTime(new Date(`${day2}T15:50:00Z`));
    await checkAndNotifyDailyChampion("Asia/Shanghai", origin);
    expect(send).toHaveBeenCalledTimes(2);
    expect(getTodayChampion(day1)?.quote).toBe("第一天名言");
    expect(getTodayChampion(day2)?.quote).toBeNull();
    expect(getPreviousChampionQuote(2, day2)).toBe("第一天名言");

    // Day 3 morning: day 2 had no new quote -> yesterdayChampion falls back to day 1's quote.
    vi.setSystemTime(new Date(`${day3}T02:00:00Z`));
    const loginRes = await signIn(new Request(`${origin}/api/auth/login`, {
      method: "POST",
      headers: { host: "workbench.example.test", origin, "content-type": "application/json" },
      body: JSON.stringify({ username: "member", password: "fixture-password-only" }),
    }));
    expect(loginRes.status).toBe(200);
    const cookie = loginRes.headers.get("set-cookie")!.split(";")[0];
    const req = new Request(`${origin}/api/me/champion-status`, {
      headers: { cookie },
    });
    const res = await getChampionStatus(req);
    expect(res.status).toBe(200);
    const body = await res.json() as { yesterdayChampion: { name: string; quote: string } | null };
    expect(body.yesterdayChampion).toEqual({ name: "成员 02", quote: "第一天名言" });

    // Even if day 1 row was missing (legacy pre-migration data), current_quote still recovers it.
    getIdentityDb().prepare("DELETE FROM daily_champions WHERE date = ?").run(day1);
    expect(getPreviousChampionQuote(2, day2)).toBe("第一天名言");

    // If a newer quote exists after day 2 and no earlier row exists, don't leak future quote backwards.
    inWorkspace(2, () => {
      const account = createAccount({ name: "Day 3 Relay", kind: "relay", adapter: "sub2api" });
      saveUsageScan(account.id, [
        { date: day3, tokens: 900, requests: 9, actualCost: null, currency: null },
      ], day3, `${day3}T12:00:00.000Z`);
    });
    vi.setSystemTime(new Date(`${day3}T15:50:00Z`));
    await checkAndNotifyDailyChampion("Asia/Shanghai", origin);
    expect(updateChampionQuote(2, day3, "第三天名言")).toBe(true);
    expect(getPreviousChampionQuote(2, day2)).toBeNull();
  });

  it("triggers daily champion check once per day within the 23:50-23:59 window, retries transient mail errors, and uses fresh post-radar time", async () => {
    vi.stubEnv("AIW_TIMEZONE", "America/Los_Angeles");
    // 1. If radar sync runs across midnight (23:59 -> 00:01), champion check must use post-radar clock and skip.
    let clock = Date.parse("2026-12-09T15:59:30Z"); // 23:59:30 Asia/Shanghai
    const checkDailyChampion = vi.fn().mockResolvedValue(true);
    const midnightLoop = createWorkerLoop({
      sync: async () => ({ status: "ok", message: "ok" }),
      syncRadar: async () => { clock += 90_000; }, // crosses into 00:01:00 next day
      checkDailyChampion,
      now: () => clock,
    });
    await midnightLoop.tick();
    expect(checkDailyChampion).not.toHaveBeenCalled();

    // 2. Within 23:50-23:59: retries after 60s even across midnight with the original targetDate, then stops once true.
    clock = Date.parse("2026-12-09T15:59:30Z"); // 23:59:30 Asia/Shanghai
    const retryCheck = vi.fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const retryLoop = createWorkerLoop({
      sync: async () => ({ status: "ok", message: "ok" }),
      checkDailyChampion: retryCheck,
      now: () => clock,
    });
    await retryLoop.tick();
    expect(retryCheck).toHaveBeenCalledTimes(1);
    expect(retryCheck).toHaveBeenCalledWith("Asia/Shanghai", "", "2026-12-09");

    // 30s later (00:00:00 next day): still in backoff -> not retried yet
    clock += 30_000;
    await retryLoop.tick();
    expect(retryCheck).toHaveBeenCalledTimes(1);

    // 60s after failure (00:00:30 next day): retried with original date 2026-12-09 and succeeds
    clock += 30_000;
    await retryLoop.tick();
    expect(retryCheck).toHaveBeenCalledTimes(2);
    expect(retryCheck).toHaveBeenNthCalledWith(2, "Asia/Shanghai", "", "2026-12-09");

    // Next minute: already completed -> not called again
    clock += 60_000;
    await retryLoop.tick();
    expect(retryCheck).toHaveBeenCalledTimes(2);
  });

  it("retries failed champion email delivery and prevents concurrent duplicate sends via atomic claim", async () => {
    const day = "2026-12-11";
    const origin = "https://workbench.example.test";
    updateMemberProfile(2, { notificationEmail: "retry@example.test" });
    inWorkspace(2, () => {
      const account = createAccount({ name: "Retry Relay", kind: "relay", adapter: "sub2api" });
      saveUsageScan(account.id, [
        { date: day, tokens: 1000, requests: 10, actualCost: null, currency: null },
      ], day, `${day}T12:00:00.000Z`);
    });

    const send = vi.spyOn(email, "sendChampionNotification")
      .mockRejectedValueOnce(new Error("SMTP temporary error"))
      .mockResolvedValue(undefined);

    vi.setSystemTime(new Date(`${day}T15:50:00Z`));
    expect(await checkAndNotifyDailyChampion("Asia/Shanghai", origin, day)).toBe(false);
    expect(getTodayChampion(day)?.userId).toBe(2);
    expect(send).toHaveBeenCalledTimes(1);

    // A retry after midnight must link to the original award.
    vi.setSystemTime(new Date(`${day}T16:10:00Z`));
    expect(await checkAndNotifyDailyChampion("Asia/Shanghai", origin, day)).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);

    // Further calls on same day are deduplicated
    expect(await checkAndNotifyDailyChampion("Asia/Shanghai", origin, day)).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);

    // Concurrent claim lease blocks second worker while in-flight and preserves persisted champion even if another user leads later
    const concurrentDay = "2026-12-12";
    const nowMs = Date.parse(`${concurrentDay}T15:50:00Z`);
    const firstClaim = claimDailyChampionNotification(concurrentDay, 2, nowMs);
    expect(firstClaim.status).toBe("claimed");
    expect(claimDailyChampionNotification(concurrentDay, 1, nowMs + 1000)).toEqual({
      status: "in_flight",
      userId: 2,
    });
    expect(getTodayChampion(concurrentDay)?.userId).toBe(2);

    // Without provider idempotency key (SMTP), an expired claim lease transitions to 'uncertain' instead of auto-resending
    expect(claimDailyChampionNotification(concurrentDay, 2, nowMs + 180_000, 120_000, false)).toEqual({
      status: "uncertain",
      userId: 2,
    });

    // Worker restart recovers ALL unnotified 'pending' champion rows from yesterday onward in ascending date order
    const dayYesterday = "2026-12-13";
    const dayToday = "2026-12-14";
    const yClaim = claimDailyChampionNotification(dayYesterday, 2, Date.parse(`${dayYesterday}T15:50:00Z`));
    expect(yClaim.status).toBe("claimed");
    const tClaim = claimDailyChampionNotification(dayToday, 2, Date.parse(`${dayToday}T15:50:00Z`));
    expect(tClaim.status).toBe("claimed");

    const restartCheck = vi.fn().mockResolvedValue(true);
    const restartedLoop = createWorkerLoop({
      sync: async () => ({ status: "ok", message: "ok" }),
      checkDailyChampion: restartCheck,
      now: () => Date.parse(`${dayToday}T10:00:00Z`), // 18:00 on 2026-12-14 Asia/Shanghai
    });
    await restartedLoop.tick();
    await restartedLoop.tick();
    await restartedLoop.tick();
    expect(restartCheck).toHaveBeenCalledTimes(2);
    expect(restartCheck).toHaveBeenNthCalledWith(1, "Asia/Shanghai", "", dayYesterday);
    expect(restartCheck).toHaveBeenNthCalledWith(2, "Asia/Shanghai", "", dayToday);

    // Uncertain SMTP transport error marks the record 'uncertain' instead of auto-resending
    const uncertainDay = "2026-12-15";
    inWorkspace(2, () => {
      const account = createAccount({ name: "Uncertain Relay", kind: "relay", adapter: "sub2api" });
      saveUsageScan(account.id, [
        { date: uncertainDay, tokens: 1200, requests: 12, actualCost: null, currency: null },
      ], uncertainDay, `${uncertainDay}T12:00:00.000Z`);
    });
    send.mockReset();
    send.mockRejectedValueOnce(new email.EmailDeliveryError("QQ 邮箱发送冠军邮件失败", false));
    expect(await checkAndNotifyDailyChampion("Asia/Shanghai", origin, uncertainDay)).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    // Subsequent invocation sees 'uncertain' state and does NOT auto-resend
    expect(await checkAndNotifyDailyChampion("Asia/Shanghai", origin, uncertainDay)).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);

    // At 23:58, today's election runs ahead of yesterday's pending recovery so yesterday's failure cannot starve today
    const lateRestartDay = "2026-12-16";
    const lateRestartPrev = "2026-12-15";
    getIdentityDb().prepare("UPDATE daily_champions SET notify_state = 'pending', notified_at = NULL, notify_lease_until = NULL WHERE date = ?").run(lateRestartPrev);
    const priorityCalls: string[] = [];
    const priorityLoop = createWorkerLoop({
      sync: async () => ({ status: "ok", message: "ok" }),
      checkDailyChampion: async (_tz, _base, targetDate) => {
        priorityCalls.push(targetDate ?? "");
        return targetDate === lateRestartDay;
      },
      now: () => Date.parse(`${lateRestartDay}T15:58:00Z`), // 23:58 on 2026-12-16 Asia/Shanghai
    });
    await priorityLoop.tick();
    await priorityLoop.tick();
    expect(priorityCalls).toEqual([lateRestartDay, lateRestartPrev]);
  });

  it("drains manual requests across all workspaces before automatic syncs, skips uninitialized workspaces, and recovers interrupted runs", async () => {
    const ownerAccount = inWorkspace(1, () => createAccount({ name: "Owner", kind: "relay", adapter: "newapi", baseUrl: "https://a.example", credential: "secret-a" }));
    const memberAccount = inWorkspace(2, () => createAccount({ name: "Member", kind: "relay", adapter: "newapi", baseUrl: "https://b.example", credential: "secret-b" }));
    const memberReq = inWorkspace(2, () => queueSyncRequest(memberAccount.id));

    // Simulate an interrupted sync_run and sync_request from a previous crashed worker.
    const stuckRunId = inWorkspace(1, () => beginSyncRun(ownerAccount.id, "worker"));
    const stuckReqId = inWorkspace(1, () => {
      const id = queueSyncRequest(ownerAccount.id);
      expect(claimSyncRequest(id)).toBe(true);
      return id;
    });

    const events: string[] = [];
    const loop = createWorkerLoop({
      sync: async (accountId, trigger) => {
        events.push(`w${workspaceId()}:${accountId}:${trigger}`);
        return { status: "ok", message: "ok" };
      },
      now: () => 1_700_000_000_000,
    });

    await loop.tick();

    // Workspace 3 ("unused") must NOT have been initialized.
    expect(existsSync(join(dir, "workspaces", "3", "workbench.db"))).toBe(false);

    // Interrupted sync_run was marked error; interrupted sync_request was requeued and finished.
    const runs = inWorkspace(1, () => recentSyncRuns(ownerAccount.id));
    expect(runs.find((r) => r.id === stuckRunId)).toMatchObject({ status: "error", errorMessage: "上次同步进程中断" });
    expect(inWorkspace(1, () => latestSyncRequest(stuckReqId))).toMatchObject({ status: "done" });
    expect(inWorkspace(2, () => latestSyncRequest(memberReq))).toMatchObject({ status: "done" });

    // Manual requests from workspace 1 AND workspace 2 ran BEFORE any automatic worker sync!
    expect(events).toEqual([
      `w1:${ownerAccount.id}:manual`,
      `w2:${memberAccount.id}:manual`,
    ]);
  });

  it("finalizes a sync request as error if sync throws an uncaught exception", async () => {
    const account = inWorkspace(1, () => createAccount({ name: "Crash", kind: "relay", adapter: "newapi", baseUrl: "https://a.example", credential: "secret-a" }));
    const reqId = inWorkspace(1, () => queueSyncRequest(account.id));
    const errors: unknown[] = [];

    const loop = createWorkerLoop({
      sync: async () => { throw new Error("unexpected boom"); },
      onError: (_msg, err) => errors.push(err),
    });

    await loop.tick();
    expect(errors).toHaveLength(1);
    expect(inWorkspace(1, () => latestSyncRequest(reqId))).toMatchObject({ status: "error", result_message: "同步任务异常中断" });
  });

  it("applies a shortened syncIntervalMinutes immediately on the next tick", async () => {
    const account = inWorkspace(1, () => {
      updateSettings({ syncIntervalMinutes: "60" });
      return createAccount({ name: "Interval", kind: "relay", adapter: "newapi", baseUrl: "https://a.example", credential: "secret-a" });
    });

    let clock = 1_700_000_000_000;
    let calls = 0;
    const loop = createWorkerLoop({
      sync: async () => { calls++; return { status: "ok", message: "ok" }; },
      now: () => clock,
    });

    await loop.tick();
    expect(calls).toBe(1);

    // Advance 2 minutes: still under 60 min -> no sync.
    clock += 2 * 60_000;
    await loop.tick();
    expect(calls).toBe(1);

    // Lower syncIntervalMinutes to 1 minute -> immediately due!
    inWorkspace(1, () => updateSettings({ syncIntervalMinutes: "1" }));
    await loop.tick();
    expect(calls).toBe(2);
    expect(account.id).toBeGreaterThan(0);
  });

  it("prunes stale sync_requests, old sync_runs beyond latest 20, and old usage_samples while keeping latest baseline", () => {
    const account = inWorkspace(1, () => createAccount({ name: "Prune", kind: "relay", adapter: "newapi", baseUrl: "https://a.example", credential: "secret-a" }));
    const nowMs = Date.parse("2026-11-30T00:00:00Z");
    const oldIso = "2026-10-01T00:00:00.000Z";
    const recentIso = "2026-11-28T00:00:00.000Z";

    inWorkspace(1, () => {
      const db = getDb();
      db.prepare("INSERT INTO sync_requests(account_id, requested_at, status, finished_at) VALUES (?, ?, 'done', ?)").run(account.id, oldIso, oldIso);
      db.prepare("INSERT INTO sync_requests(account_id, requested_at, status, finished_at) VALUES (?, ?, 'done', ?)").run(account.id, recentIso, recentIso);
      for (let i = 0; i < 25; i++) {
        db.prepare("INSERT INTO sync_runs(account_id, trigger, started_at, finished_at, status) VALUES (?, 'worker', ?, ?, 'ok')").run(account.id, oldIso, oldIso);
      }
      db.prepare("INSERT INTO usage_samples(account_id, sampled_at, balance_quota, used_quota) VALUES (?, ?, 100, 10)").run(account.id, oldIso);
      db.prepare("INSERT INTO usage_samples(account_id, sampled_at, balance_quota, used_quota) VALUES (?, ?, 90, 20)").run(account.id, "2026-10-02T00:00:00.000Z");

      pruneSyncHistory(nowMs);

      expect(db.prepare("SELECT COUNT(*) AS n FROM sync_requests WHERE account_id = ?").get(account.id)?.n).toBe(1);
      expect(db.prepare("SELECT COUNT(*) AS n FROM sync_runs WHERE account_id = ?").get(account.id)?.n).toBe(20);
      // Even though all usage_samples were older than 14 days, the latest sample per account is retained!
      expect(db.prepare("SELECT COUNT(*) AS n FROM usage_samples WHERE account_id = ?").get(account.id)?.n).toBe(1);
      expect(db.prepare("SELECT balance_quota FROM usage_samples WHERE account_id = ?").get(account.id)?.balance_quota).toBe(90);
    });
  });

  it("keeps manual slots available for new work while a previous manual task is blocked", async () => {
    const enqueue = (workspace: number, host: string) => inWorkspace(workspace, () => {
      const account = createAccount({ name: host, kind: "relay", adapter: "newapi", baseUrl: `https://${host}` });
      return queueSyncRequest(account.id);
    });
    const first = enqueue(1, "a.example");
    const barrier = Promise.withResolvers<void>();
    const events: number[] = [];
    const loop = createWorkerLoop({
      sync: async () => {
        const w = workspaceId();
        events.push(w);
        if (w === 1) await barrier.promise;
        return { status: "ok", message: "ok" };
      },
    });
    const initial = loop.drainRequests();
    try {
      expect(inWorkspace(1, () => latestSyncRequest(first)?.status)).toBe("running");
      const second = enqueue(2, "b.example");
      await Promise.all([loop.drainRequests(), loop.drainRequests()]);
      expect(inWorkspace(2, () => latestSyncRequest(second)?.status)).toBe("done");
      expect(events).toEqual([1, 2]);
    } finally {
      barrier.resolve();
      await initial;
      await loop.waitForManualRequests();
    }
    expect(inWorkspace(1, () => latestSyncRequest(first)?.status)).toBe("done");
  });

  it("shares manual slots fairly and limits concurrent work per site across all polls", async () => {
    const barrier = Promise.withResolvers<void>();
    const calls: string[] = [];
    const jobs = new Map<string, string>();
    for (const [w, host] of [[1, "a"], [1, "a"], [1, "a"], [2, "b"], [2, "c"], [3, "d"]] as const) {
      inWorkspace(w, () => {
        const account = createAccount({ name: host, kind: "relay", adapter: "newapi", baseUrl: `https://${host}.example` });
        jobs.set(`${w}:${account.id}`, host);
        queueSyncRequest(account.id);
      });
    }
    const loop = createWorkerLoop({
      sync: async id => {
        calls.push(jobs.get(`${workspaceId()}:${id}`)!);
        await barrier.promise;
        return { status: "ok", message: "ok" };
      },
    });
    const draining = loop.drainRequests();
    try {
      await loop.drainRequests();
      expect(calls).toEqual(["a", "b", "d", "a"]);
    } finally { barrier.resolve(); await draining; }
    expect(calls.sort()).toEqual(["a", "a", "a", "b", "c", "d"]);
  });

  it("distinguishes stopped and live workers and reports the current workspace queue only", () => {
    expect(workerHeartbeat()).toEqual({ online: false, lastSeen: null });
    recordWorkerHeartbeat();
    const lastSeen = Date.parse(workerHeartbeat().lastSeen!);
    expect(workerHeartbeat(lastSeen + 19_000).online).toBe(true);
    expect(workerHeartbeat(lastSeen + 21_000).online).toBe(false);
    inWorkspace(1, () => {
      const account = createAccount({ name: "First", kind: "relay", adapter: "newapi" });
      const request = queueSyncRequest(account.id);
      const requestedAt = Date.parse(String(latestSyncRequest(request)?.requested_at));
      expect(workspaceSyncStatus(requestedAt + 5_000)).toMatchObject({ queued: 1, running: 0, waitSeconds: 5, lastOk: null });
      claimSyncRequest(request);
      expect(workspaceSyncStatus()).toMatchObject({ queued: 0, running: 1 });
    });
    expect(inWorkspace(2, () => workspaceSyncStatus())).toMatchObject({ queued: 0, running: 0 });
  });

  it("serves manual refreshes while an automatic sync is still running", async () => {
    const slow = inWorkspace(1, () => createAccount({ name: "Slow", kind: "relay", adapter: "newapi", baseUrl: "https://a.example", credential: "secret-a" }));
    const wanted = inWorkspace(2, () => createAccount({ name: "Wanted", kind: "relay", adapter: "newapi", baseUrl: "https://b.example", credential: "secret-b" }));
    let finishSlow = () => {};
    const slowSync = new Promise<void>((resolve) => { finishSlow = resolve; });
    const events: string[] = [];
    const loop = createWorkerLoop({
      sync: async (accountId, trigger) => {
        events.push(`w${workspaceId()}:${accountId}:${trigger}`);
        if (workspaceId() === 1 && trigger === "worker") await slowSync;
        return { status: "ok", message: "ok" };
      },
      now: () => 1_700_000_000_000,
    });

    const tick = loop.tick();
    await vi.waitFor(() => expect(events).toEqual([`w1:${slow.id}:worker`]));
    const request = inWorkspace(2, () => queueSyncRequest(wanted.id));
    await Promise.all([loop.drainRequests(), loop.drainRequests()]);
    expect(inWorkspace(2, () => latestSyncRequest(request))).toMatchObject({ status: "done" });

    finishSlow();
    await tick;
    // The refreshed account is not synced a second time by the tick that was already running.
    expect(events).toEqual([`w1:${slow.id}:worker`, `w2:${wanted.id}:manual`]);
  });
});

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as signIn } from "@/app/api/auth/login/route";
import { POST as manageCodexConnector } from "@/app/api/codex-connector/route";
import { POST as postCodexSnapshot } from "@/app/api/codex-connector/snapshots/route";
import { GET as overview } from "@/app/api/overview/route";
import { GET as getTeamUsage } from "@/app/api/team-usage/route";
import { GET as getUsageAnalytics } from "@/app/api/usage-analytics/route";
import { GET as getSharedQuota, POST as mutateSharedQuota } from "@/app/api/shared-quota/route";
import { POST as postReport } from "@/app/api/shared-quota/report/route";
import { GET as downloadReporter } from "@/app/api/shared-quota/download/route";
import { closeDb } from "@/db/client";
import { closeIdentity, getIdentityDb, getTodayChampion, setLogin, updateTeamAlias } from "@/db/identity";
import { createSharedQuotaPool, issueSharedQuotaToken, pruneSharedQuotaHistory, readHomeSharedQuotas, readSharedQuotaPoolsForUser, readTeamGeminiUsageByUser, readUserGeminiAnalyticsDays, recordManualQuotaSnapshot, recordSharedQuotaReport } from "@/db/shared-quota";
import { readSiteModelUsage } from "@/db/site-model-usage";
import { createAccount } from "@/db/repositories";
import { saveUsageScan } from "@/db/usage-analytics";
import { BUCKET_MS, computeCanonicalBucketCostUsd, evaluateMemberSyncStatus, quotaSnapshotStale, quotaSyncLabel, QUOTA_SYNC_LAG_GRACE_MS } from "@/lib/shared-quota";
import { checkAndNotifyDailyChampion } from "@/lib/sync/daily-champion";
import { CODEX_ANALYTICS_ACCOUNT_ID } from "@/lib/usage-analytics";
import { inWorkspace } from "@/lib/workspace";

const origin = "http://127.0.0.1:3100";
const password = "fixture-only-password";
let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "aiw-sq-"));
  vi.stubEnv("AIW_DATA_DIR", directory);
});

afterEach(() => {
  closeIdentity();
  closeDb();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

function req(path: string, options: { method?: string; cookie?: string; body?: object; origin?: string; headers?: Record<string, string> } = {}) {
  return new Request(origin + path, {
    method: options.method,
    headers: {
      host: "127.0.0.1:3100",
      origin: options.origin ?? origin,
      cookie: options.cookie ?? "",
      "content-type": "application/json",
      ...options.headers,
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
}

async function cookieFor(username: string, loginPassword = password) {
  const response = await signIn(req("/api/auth/login", { method: "POST", body: { username, password: loginPassword } }));
  expect(response.status).toBe(200);
  return response.headers.get("set-cookie")!.split(";")[0];
}

function alignBucket(ms: number) {
  return Math.floor(ms / BUCKET_MS) * BUCKET_MS;
}

describe("shared quota pricing & attribution", () => {
  it("compares observations across devices, protects manual readings and only acknowledges live windows", async () => {
    const now = Date.parse("2026-12-16T02:00:00Z");
    vi.setSystemTime(now);
    const owner = await setLogin("quota_reader", password);
    const poolId = createSharedQuotaPool(owner, { name: "Observations" });
    const { token } = issueSharedQuotaToken(owner, poolId);
    const at = (minutes: number) => new Date(now + minutes * 60000).toISOString();
    const snap = (remainingPercent: number, minutes: number, reset = 7200) => ({ modelPool: "gemini", windowKind: "weekly",
      source: "agy-cli-usage", observedAt: at(minutes), resetAt: at(reset), remainingPercent });
    const send = async (quota: object[], deviceId = "new") => {
      const response = await postReport(req("/api/shared-quota/report", { method: "POST", headers: { authorization: `Bearer ${token}` },
        body: { version: 1, deviceId, sampledAt: at(0), quota, buckets: [],
          collection: { cli: "ok", usage: "empty", "5h": "not-returned", weekly: "observed" } } }));
      expect(response.status).toBe(201);
      return response.json();
    };
    const home = () => readHomeSharedQuotas(owner)[0];
    expect(await send([snap(40, -5)])).toMatchObject({ quotaUpdated: 1, quotaResults: [{ status: "active" }] });
    expect(await send([snap(40, -5)])).toMatchObject({ quotaUpdated: 0, quotaResults: [{ status: "unchanged" }] });
    expect(await send([snap(80, -45)], "other")).toMatchObject({ quotaUpdated: 0, quotaResults: [{ status: "ignored" }] });
    expect(home()).toMatchObject({ lastSyncedAt: at(0), collection: { "5h": "not-returned" }, active5h: null,
      activeWeekly: { remainingPercent: 40, sampledAt: at(-5), source: "agy-cli-usage" } });
    recordManualQuotaSnapshot(owner, poolId, { modelPool: "gemini", windowKind: "weekly", resetAt: at(7200), remainingPercent: 22 }, now - 120000);
    expect(await send([snap(76, -30), { ...snap(25, -20, -10), windowKind: "5h" }])).toMatchObject({
      quotaUpdated: 0, quotaResults: [{ status: "ignored" }, { status: "archived" }],
    });
    expect(await send([{ modelPool: "gemini", windowKind: "weekly", resetAt: at(7200), remainingPercent: 99 }], "legacy")).toMatchObject({ quotaUpdated: 0 });
    expect(home()).toMatchObject({ active5h: null, activeWeekly: { remainingPercent: 22, source: "manual", sampledAt: at(-2) } });
    expect(await send([snap(21, 10)])).toMatchObject({ quotaUpdated: 0 });
    expect(await send([snap(20, -1)])).toMatchObject({ quotaUpdated: 1 });
  });

  it("a real deadline replaces the placeholder and an earlier correction cannot resurrect the old cycle", async () => {
    const now = Date.now();
    const owner = await setLogin("corrected", password);
    const id = createSharedQuotaPool(owner, { name: "Earlier reset" });
    const { token } = issueSharedQuotaToken(owner, id);
    const send = (minutes: number, remainingPercent: number, hours: number, resetEstimated = false) => {
      const sampledAt = new Date(now - minutes * 60_000).toISOString();
      return recordSharedQuotaReport(token, { version: 1, deviceId: "fixture", sampledAt, buckets: [], quota: [{
        modelPool: "gemini", windowKind: "weekly", remainingPercent, resetEstimated,
        resetAt: new Date(now + hours * 3600_000).toISOString(), observedAt: sampledAt, source: "agy-cli-usage",
      }] }, now);
    };
    send(10, 100, 167, true);
    send(5, 66, 96);
    expect(readHomeSharedQuotas(owner)[0].activeWeekly).toMatchObject({ remainingPercent: 66, resetEstimated: false });
    send(0, 61, 92);
    expect(readSharedQuotaPoolsForUser(owner)[0].modelPools[0]).toMatchObject({ activeWeekly: { remainingPercent: 61 }, history: [] });
    expect(readHomeSharedQuotas(owner, now + 93 * 3600_000)[0].activeWeekly).toBeNull();
  });

  it("protects complete counts on partial scans and never double-books a reclassified Argon request", async () => {
    const now = Date.now();
    const owner = await setLogin("model_pool", password);
    const poolId = createSharedQuotaPool(owner, { name: "Pool change" });
    const { token } = issueSharedQuotaToken(owner, poolId);
    const send = (offset: number, modelPool: "argon" | "gemini", requests = 2, partial = false) => recordSharedQuotaReport(token, {
      version: 1, deviceId: "fixture", sampledAt: new Date(now + offset).toISOString(), quota: [],
      collection: { usage: partial ? "partial" : "ok", cli: "failed", "5h": "unavailable", weekly: "unavailable" },
      buckets: [{ bucketStartMs: alignBucket(now), modelPool, model: "Gemini 4 Argon", requests, inputTokens: requests, outputTokens: 0, cacheReadTokens: 0, costUsd: 0 }],
    }, now);
    send(-3000, "gemini");
    send(-2000, "argon");
    send(-1000, "gemini");
    expect(send(0, "gemini", 1, true)).toMatchObject({ bucketsStored: 0 });
    expect(getIdentityDb().prepare("SELECT model_pool, requests FROM shared_quota_buckets WHERE pool_id = ?").all(poolId))
      .toEqual([{ model_pool: "argon", requests: 2 }]);
    expect(readHomeSharedQuotas(owner)[0].collection?.usage).toBe("partial");
    const argon = () => readSharedQuotaPoolsForUser(owner)[0].modelPools.find(p => p.modelPool === "argon")?.activeWeekly;
    expect(argon()).toMatchObject({ totalRequests: 2, isComplete: false, members: [{ syncStatus: "partial" }] });
    send(1000, "argon", 3);
    expect(argon()).toMatchObject({ totalRequests: 3, isComplete: true, members: [{ syncStatus: "synced" }] });
  });

  it("keeps usage without snapshots, includes the weekly edge, and ages each quota separately", async () => {
    const now = Date.parse("2026-12-12T04:05:00Z");
    vi.setSystemTime(now);
    const owner = await setLogin("summary_member", password);
    const poolId = createSharedQuotaPool(owner, { name: "Summary" });
    const { token } = issueSharedQuotaToken(owner, poolId);
    const sampledAt = new Date(now).toISOString();
    const send = (hoursAgo: number, windowKind?: "5h" | "weekly", resetHours = 0) => recordSharedQuotaReport(token, {
      version: 1, deviceId: "fixture", sampledAt: new Date(now - hoursAgo * 3600_000).toISOString(),
      quota: windowKind ? [{ windowKind, modelPool: "gemini", remainingPercent: 50, resetAt: new Date(now + resetHours * 3600_000).toISOString() }] : [],
      buckets: [alignBucket(now) - 7 * 86400_000, alignBucket(now)].map(bucketStartMs => ({
        bucketStartMs, requests: 1, modelPool: "gemini", model: "Gemini 4 Neon", inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, costUsd: 0,
      })),
    });
    send(0);
    const onlyUsage = readHomeSharedQuotas(owner)[0];
    expect(onlyUsage).toMatchObject({ active5h: null, activeWeekly: null, lastSyncedAt: sampledAt, myWeeklyRequests: 2 });
    expect(quotaSyncLabel(onlyUsage.lastSyncedAt, onlyUsage.tokenActive, now)).toBe("客户端上报正常");
    send(6, "5h", -2);
    send(4, "weekly", 100);
    send(0, "5h", 4);
    const home = readHomeSharedQuotas(owner)[0];
    const detail = readSharedQuotaPoolsForUser(owner)[0].modelPools[0];
    expect(detail.history).toHaveLength(1);
    expect(home.active5h?.myCostUsd).toBe(detail.active5h?.totalCostUsd);
    expect(home.activeWeekly?.myCostUsd).toBe(detail.activeWeekly?.totalCostUsd);
    expect(quotaSnapshotStale(home.active5h!.sampledAt, now)).toBe(false);
    expect(quotaSnapshotStale(home.activeWeekly!.sampledAt, now)).toBe(true);
    expect(readHomeSharedQuotas(owner, now + 4 * 3600_000)[0].active5h).toBeNull();
  });

  it("keeps the same complete Gemini bucket for personal, team and model totals across overlapping pools", async () => {
    const day = "2026-12-12";
    const now = Date.parse(`${day}T04:00:00Z`);
    vi.setSystemTime(now);
    const owner = await setLogin("cross_pool", password);
    const send = (name: string, inputTokens: number, outputTokens: number, age: number, deviceId = "laptop") => {
      const pool = createSharedQuotaPool(owner, { name });
      const { token } = issueSharedQuotaToken(owner, pool);
      recordSharedQuotaReport(token, {
        version: 1, deviceId, sampledAt: new Date(now - age).toISOString(), quota: [],
        buckets: [{ bucketStartMs: now - BUCKET_MS, requests: 1, model: "Gemini 4 Neon", modelPool: "gemini", inputTokens, outputTokens, cacheReadTokens: 0, costUsd: 0 }],
      });
    };
    send("First", 100, 10, 60000);
    send("Second", 50, 60, 0);
    const personal = () => readUserGeminiAnalyticsDays(owner, day, day)[0];
    const team = () => readTeamGeminiUsageByUser(day, day).get(owner)?.summary;
    const board = () => readSiteModelUsage("day", day, day).rows[0];
    expect(personal()).toMatchObject({ tokens: 110, requests: 1, models: [{ inputTokens: 50, outputTokens: 60 }] });
    expect(team()).toMatchObject({ tokens: 110, requests: 1, costUsd: personal().equivalentCostUsd });
    expect(board()).toMatchObject({ tokens: 110, requests: 1 });
    send("Desktop", 10, 20, 0, "desktop");
    for (const report of [personal(), team(), board()]) expect(report).toMatchObject({ requests: 2, tokens: 140 });
  });

  it("preserves a full bucket when an older client resends only the moving lookback edge", async () => {
    const now = Date.now();
    const edge = alignBucket(now) - 8 * 86_400_000;
    const owner = await setLogin("edge_member", password);
    const pool = createSharedQuotaPool(owner, { name: "Edge" });
    const { token } = issueSharedQuotaToken(owner, pool);
    const send = (at: number, requests: number) => recordSharedQuotaReport(token, {
      version: 1, deviceId: "fixture", sampledAt: new Date(at).toISOString(), quota: [],
      buckets: [edge, edge + BUCKET_MS].map((bucketStartMs) => ({ bucketStartMs, requests, model: "Gemini 4 Neon", modelPool: "gemini", inputTokens: requests * 100, outputTokens: 0, cacheReadTokens: 0, costUsd: 0 })),
    });
    const aligned = alignBucket(now);
    send(aligned, 2);
    send(aligned + 300_000, 1);
    const counts = () => getIdentityDb().prepare("SELECT requests FROM shared_quota_buckets WHERE pool_id = ? ORDER BY bucket_start_ms").all(pool).map(row => row.requests);
    expect(counts()).toEqual([2, 1]);
    send(aligned + 360_000, 3);
    expect(counts()).toEqual([3, 3]);
  });

  it("normalizes pricing to canonical server standard rates and falls back cleanly for unknown models", () => {
    // Gemini 4 Neon standard: input $3, cache $0.15, output $15 per 1M
    const neonCost = computeCanonicalBucketCostUsd({
      model: "Gemini 4 Neon (XHigh)",
      inputTokens: 1_000_000,
      cacheReadTokens: 2_000_000,
      outputTokens: 500_000,
      costUsd: 0.01, // tampered or promo client value must be overridden by server standard rate
    });
    expect(neonCost).toBeCloseTo(3 + 0.3 + 7.5, 6);

    const unknownCost = computeCanonicalBucketCostUsd({
      model: "gemini-9-future-ultra",
      inputTokens: 100_000,
      cacheReadTokens: 0,
      outputTokens: 10_000,
      costUsd: 1.2345,
    });
    expect(unknownCost).toBe(1.2345);
  });

  it("attributes 5h & weekly quota per model pool, handles jitter/resets, detects stale members, and recalculates retroactively", async () => {
    vi.setSystemTime(new Date("2026-12-02T12:00:00.000Z"));
    const aliceId = await setLogin("alice", password);
    const bobId = await setLogin("bob", password);
    const outsiderId = await setLogin("outsider", password);
    updateTeamAlias(aliceId, "星河");
    updateTeamAlias(bobId, "灯塔");
    expect(outsiderId).toBeGreaterThan(bobId);

    const [aliceCookie, bobCookie, outsiderCookie] = await Promise.all([
      cookieFor("alice"),
      cookieFor("bob"),
      cookieFor("outsider"),
    ]);

    // Unauthenticated & cross-origin checks
    expect((await getSharedQuota(req("/api/shared-quota"))).status).toBe(401);
    expect((await mutateSharedQuota(req("/api/shared-quota", {
      method: "POST",
      cookie: aliceCookie,
      origin: "https://evil.example",
      body: { action: "create_pool", name: "Gemini 共享" },
    }))).status).toBe(403);

    // Alice creates pool with Bob
    const createRes = await mutateSharedQuota(req("/api/shared-quota", {
      method: "POST",
      cookie: aliceCookie,
      body: { action: "create_pool", name: "Gemini 共享套餐", memberUserIds: [bobId], cnyRate: 7.0 },
    }));
    expect(createRes.status).toBe(201);
    const { poolId } = await createRes.json();

    // Outsider sees zero pools and cannot issue a token or add themselves
    const outsiderView = await (await getSharedQuota(req("/api/shared-quota", { cookie: outsiderCookie }))).json();
    expect(outsiderView.pools).toEqual([]);
    expect((await mutateSharedQuota(req("/api/shared-quota", {
      method: "POST",
      cookie: outsiderCookie,
      body: { action: "issue_token", poolId },
    }))).status).toBe(403);

    // Bob (non-owner member) cannot remove members or archive, but CAN issue own upload token
    expect((await mutateSharedQuota(req("/api/shared-quota", {
      method: "POST",
      cookie: bobCookie,
      body: { action: "archive_pool", poolId },
    }))).status).toBe(403);

    const aliceTokenRes = await mutateSharedQuota(req("/api/shared-quota", {
      method: "POST",
      cookie: aliceCookie,
      body: { action: "issue_token", poolId },
    }));
    expect(aliceTokenRes.status).toBe(201);
    const aliceToken = (await aliceTokenRes.json()).token as string;

    const bobTokenRes = await mutateSharedQuota(req("/api/shared-quota", {
      method: "POST",
      cookie: bobCookie,
      body: { action: "issue_token", poolId },
    }));
    expect(bobTokenRes.status).toBe(201);
    const bobToken = (await bobTokenRes.json()).token as string;

    // Cycle 1: 5h resets at 15:00Z (started 10:00Z), weekly resets Dec 8 12:00Z (started Dec 1 12:00Z)
    const now1 = Date.parse("2026-12-02T12:00:00.000Z");
    const b1 = alignBucket(Date.parse("2026-12-02T11:30:00.000Z"));

    // Alice uploads $30 Gemini (1M input $3 + 1.8M output $27 on Gemini 4 Neon) + $20 Claude (must NOT pollute Gemini ratio!)
    // plus real-time pool quota: Gemini 5h remaining 60% (used 40%), weekly remaining 50% (used 50%).
    const rep1 = await postReport(req("/api/shared-quota/report", {
      method: "POST",
      headers: { authorization: `Bearer ${aliceToken}` },
      body: {
        version: 1,
        deviceId: "linux-workstation",
        sampledAt: new Date(now1).toISOString(),
        quota: [
          { modelPool: "gemini", windowKind: "5h", remainingPercent: 60, resetAt: "2026-12-02T15:00:00.000Z" },
          { modelPool: "gemini", windowKind: "weekly", remainingPercent: 50, resetAt: "2026-12-08T12:00:00.000Z" },
          { modelPool: "claude", windowKind: "5h", remainingPercent: 80, resetAt: "2026-12-02T15:00:00.000Z" },
        ],
        buckets: [
          {
            bucketStartMs: b1,
            modelPool: "gemini",
            model: "Gemini 4 Neon",
            requests: 10,
            inputTokens: 1_000_000,
            cacheReadTokens: 0,
            outputTokens: 1_800_000,
            costUsd: 1,
          },
          {
            bucketStartMs: b1,
            modelPool: "claude",
            model: "Claude Sonnet 5.5",
            requests: 5,
            inputTokens: 5_000_000,
            cacheReadTokens: 0,
            outputTokens: 1_000_000,
            costUsd: 20,
          },
        ],
      },
    }));
    expect(rep1.status).toBe(201);

    // Before Bob syncs: pool must warn incomplete (pendingMembers includes 灯塔) and withhold estimatedFullCycleUsd
    const midView = await (await getSharedQuota(req("/api/shared-quota", { cookie: aliceCookie }))).json();
    const midGem5h = midView.pools[0].modelPools[0].active5h;
    expect(midGem5h.isComplete).toBe(false);
    expect(midGem5h.pendingMembers).toEqual(["灯塔"]);
    expect(midGem5h.estimatedFullCycleUsd).toBeNull();

    // 2 minutes later: Bob uploads $10 Gemini from Windows desktop (and jittered resetAt +45s must NOT duplicate cycle!)
    const now2 = Date.parse("2026-12-02T12:02:00.000Z");
    const rep2 = await postReport(req("/api/shared-quota/report", {
      method: "POST",
      headers: { authorization: `Bearer ${bobToken}` },
      body: {
        version: 1,
        deviceId: "win-desktop",
        sampledAt: new Date(now2).toISOString(),
        quota: [
          { modelPool: "gemini", windowKind: "5h", remainingPercent: 60, resetAt: "2026-12-02T15:00:45.000Z" },
        ],
        buckets: [
          {
            bucketStartMs: b1,
            modelPool: "gemini",
            model: "Gemini 4 Neon",
            requests: 4,
            inputTokens: 0,
            cacheReadTokens: 0,
            outputTokens: 666_667, // $10.000005 -> ~$10
            costUsd: 10,
          },
        ],
      },
    }));
    expect(rep2.status).toBe(201);

    // Re-uploading the exact same bucket idempotently must NOT double-count
    const rep2Dup = await postReport(req("/api/shared-quota/report", {
      method: "POST",
      headers: { authorization: `Bearer ${bobToken}` },
      body: {
        version: 1,
        deviceId: "win-desktop",
        sampledAt: new Date(now2 + 10_000).toISOString(),
        buckets: [
          {
            bucketStartMs: b1,
            modelPool: "gemini",
            model: "Gemini 4 Neon",
            requests: 4,
            inputTokens: 0,
            cacheReadTokens: 0,
            outputTokens: 666_667,
            costUsd: 10,
          },
        ],
      },
    }));
    expect(rep2Dup.status).toBe(201);

    // Now check attribution: Alice $30 (75%), Bob $10 (25%), total $40 on 40% used -> Alice 30% of pool, Bob 10% of pool, full cycle ~$100!
    vi.setSystemTime(new Date(now2 + 20_000));
    const syncedView = await (await getSharedQuota(req("/api/shared-quota", { cookie: bobCookie }))).json();
    const gemPool = syncedView.pools[0].modelPools.find((p: { modelPool: string }) => p.modelPool === "gemini");
    expect(gemPool.history).toHaveLength(0); // jitter did NOT create duplicate cycle
    expect(gemPool.active5h.isComplete).toBe(true);
    expect(gemPool.active5h.totalCostUsd).toBeCloseTo(40, 2);
    expect(gemPool.active5h.estimatedFullCycleUsd).toBeCloseTo(100, 1);

    const aliceShare = gemPool.active5h.members.find((m: { userId: number }) => m.userId === aliceId);
    const bobShare = gemPool.active5h.members.find((m: { userId: number }) => m.userId === bobId);
    expect(aliceShare.sharePercent).toBeCloseTo(75, 1);
    expect(aliceShare.attributedQuotaPercent).toBeCloseTo(30, 1);
    expect(bobShare.sharePercent).toBeCloseTo(25, 1);
    expect(bobShare.attributedQuotaPercent).toBeCloseTo(10, 1);

    // Claude pool is NOT shared or tracked: incoming legacy Claude items are ignored cleanly without appearing in modelPools
    const claudePool = syncedView.pools[0].modelPools.find((p: { modelPool: string }) => p.modelPool === "claude");
    expect(claudePool).toBeUndefined();

    // Multi-device accumulation: Bob uploads an additional $10 Gemini from a second laptop in the SAME 15-min bucket
    const rep2Laptop = await postReport(req("/api/shared-quota/report", {
      method: "POST",
      headers: { authorization: `Bearer ${bobToken}` },
      body: {
        version: 1,
        deviceId: "mac-laptop",
        sampledAt: new Date(now2 + 15_000).toISOString(),
        buckets: [
          {
            bucketStartMs: b1,
            modelPool: "gemini",
            model: "Gemini 4 Neon",
            requests: 4,
            inputTokens: 0,
            cacheReadTokens: 0,
            outputTokens: 666_667, // +$10 from 2nd device -> Bob total $20, Alice $30, pool $50
            costUsd: 10,
          },
        ],
      },
    }));
    expect(rep2Laptop.status).toBe(201);
    const multiDevView = await (await getSharedQuota(req("/api/shared-quota", { cookie: bobCookie }))).json();
    const multiGem = multiDevView.pools[0].modelPools.find((p: { modelPool: string }) => p.modelPool === "gemini");
    expect(multiGem.active5h.totalCostUsd).toBeCloseTo(50, 2);
    expect(multiGem.active5h.members.find((m: { userId: number }) => m.userId === bobId).costUsd).toBeCloseTo(20, 2);
    expect(multiDevView.pools[0].myToken.devices).toHaveLength(2);

    // Overview API exposes home summary card for Alice & Bob, NOT for outsider
    const aliceOverview = await (await overview(req("/api/overview", { cookie: aliceCookie }))).json();
    expect(aliceOverview.sharedQuotas).toHaveLength(1);
    expect(aliceOverview.sharedQuotas[0].memberCount).toBe(2);
    expect(aliceOverview.sharedQuotas[0].active5h.myAttributedQuotaPercent).toBeCloseTo(24, 1);
    const outsiderOverview = await (await overview(req("/api/overview", { cookie: outsiderCookie }))).json();
    expect(outsiderOverview.sharedQuotas).toEqual([]);

    // Advance past 5h reset to 16:30Z: Alice starts a new 5h cycle (resets 21:00Z, remaining 80% -> used 20%)
    const now3 = Date.parse("2026-12-02T16:30:00.000Z");
    vi.setSystemTime(new Date(now3));
    const b2 = alignBucket(Date.parse("2026-12-02T16:00:00.000Z"));
    await postReport(req("/api/shared-quota/report", {
      method: "POST",
      headers: { authorization: `Bearer ${aliceToken}` },
      body: {
        version: 1,
        deviceId: "linux-workstation",
        sampledAt: new Date(now3).toISOString(),
        quota: [
          { modelPool: "gemini", windowKind: "5h", remainingPercent: 80, resetAt: "2026-12-02T21:00:00.000Z" },
        ],
        buckets: [
          {
            bucketStartMs: b2,
            modelPool: "gemini",
            model: "Gemini 4 Neon",
            requests: 2,
            inputTokens: 0,
            cacheReadTokens: 0,
            outputTokens: 666_667, // $10
            costUsd: 10,
          },
        ],
      },
    }));

    // Old 15:00Z cycle is now archived in history and marked incomplete because Bob hasn't synced since 15:00Z!
    const afterReset = await (await getSharedQuota(req("/api/shared-quota", { cookie: aliceCookie }))).json();
    const gemAfterReset = afterReset.pools[0].modelPools.find((p: { modelPool: string }) => p.modelPool === "gemini");
    expect(gemAfterReset.history).toHaveLength(1);
    expect(gemAfterReset.history[0].isComplete).toBe(false);

    // Bob comes online at 16:35Z and uploads retroactive late bucket at 14:30Z (from old cycle) + nothing in new cycle
    const now4 = Date.parse("2026-12-02T16:35:00.000Z");
    vi.setSystemTime(new Date(now4));
    await postReport(req("/api/shared-quota/report", {
      method: "POST",
      headers: { authorization: `Bearer ${bobToken}` },
      body: {
        version: 1,
        deviceId: "win-desktop",
        sampledAt: new Date(now4).toISOString(),
        buckets: [
          {
            bucketStartMs: alignBucket(Date.parse("2026-12-02T14:30:00.000Z")),
            modelPool: "gemini",
            model: "Gemini 4 Neon",
            requests: 4,
            inputTokens: 0,
            cacheReadTokens: 0,
            outputTokens: 666_667, // +$10 for Bob in Cycle 1 ($10 desktop + $10 laptop + $10 late = $30 -> Alice $30 / Bob $30 = 50/50!)
            costUsd: 10,
          },
        ],
      },
    }));

    const retroView = await (await getSharedQuota(req("/api/shared-quota", { cookie: aliceCookie }))).json();
    const archivedCycle1 = retroView.pools[0].modelPools[0].history[0];
    expect(archivedCycle1.isComplete).toBe(true);
    expect(archivedCycle1.members.find((m: { userId: number }) => m.userId === aliceId).sharePercent).toBeCloseTo(50, 1);
    expect(archivedCycle1.members.find((m: { userId: number }) => m.userId === bobId).sharePercent).toBeCloseTo(50, 1);
  });

  it("revokes upload tokens on manual revoke, password reset, archive, and serves valid ZIP download", async () => {
    vi.setSystemTime(new Date("2026-12-02T12:00:00.000Z"));
    await setLogin("owner", password);
    const cookie = await cookieFor("owner");

    const createRes = await mutateSharedQuota(req("/api/shared-quota", {
      method: "POST",
      cookie,
      body: { action: "create_pool", name: "测试池" },
    }));
    const { poolId } = await createRes.json();

    const tok1 = (await (await mutateSharedQuota(req("/api/shared-quota", {
      method: "POST",
      cookie,
      body: { action: "issue_token", poolId },
    }))).json()).token as string;

    // Rotating token invalidates tok1
    const tok2 = (await (await mutateSharedQuota(req("/api/shared-quota", {
      method: "POST",
      cookie,
      body: { action: "issue_token", poolId },
    }))).json()).token as string;

    const samplePayload = {
      version: 1,
      deviceId: "linux-dev",
      sampledAt: new Date("2026-12-02T12:00:00.000Z").toISOString(),
      buckets: [],
    };
    expect((await postReport(req("/api/shared-quota/report", {
      method: "POST",
      headers: { authorization: `Bearer ${tok1}` },
      body: samplePayload,
    }))).status).toBe(401);

    expect((await postReport(req("/api/shared-quota/report", {
      method: "POST",
      headers: { authorization: `Bearer ${tok2}` },
      body: samplePayload,
    }))).status).toBe(201);

    // Admin password reset revokes tok2
    await setLogin("owner", "new-password-123", true);
    expect((await postReport(req("/api/shared-quota/report", {
      method: "POST",
      headers: { authorization: `Bearer ${tok2}` },
      body: samplePayload,
    }))).status).toBe(401);

    // Re-login and test ZIP download
    const newCookie = await cookieFor("owner", "new-password-123");
    expect((await downloadReporter(req("/api/shared-quota/download"))).status).toBe(401);
    const zipRes = await downloadReporter(req("/api/shared-quota/download", { cookie: newCookie }));
    expect(zipRes.status).toBe(200);
    expect(zipRes.headers.get("content-type")).toBe("application/zip");
    const zipBuf = Buffer.from(await zipRes.arrayBuffer());
    // PKZIP local header magic PK\x03\x04 and expected bundled entries
    expect(zipBuf.subarray(0, 4).toString("hex")).toBe("504b0304");
    expect(zipBuf.includes("ai-workbench-agy-quota-sync/sync.mjs")).toBe(true);
    expect(zipBuf.includes("ai-workbench-agy-quota-sync/sync-win.ps1")).toBe(true);
    expect(zipBuf.includes("ai-workbench-agy-quota-sync/setup-win.bat")).toBe(true);
    expect(zipBuf.includes("ai-workbench-agy-quota-sync/lib/pricing.mjs")).toBe(true);
    expect(zipBuf.includes("ai-workbench-agy-quota-sync/lib/updater.mjs")).toBe(false);
    expect(zipBuf.includes("ai-workbench-agy-quota-sync/lib/uploader.mjs")).toBe(false);

    // Pruning removes buckets & cycles older than 90 days while retaining recent rows
    const idDb = getIdentityDb();
    const ownerId = Number(idDb.prepare("SELECT id FROM users WHERE username = 'owner'").get()?.id);
    const oldMs = Date.parse("2026-08-01T00:00:00.000Z");
    const recentMs = Date.parse("2026-12-01T00:00:00.000Z");
    idDb.prepare(`INSERT INTO shared_quota_buckets
      (pool_id, user_id, device_id, bucket_start_ms, model_pool, model, requests, input_tokens, cache_read_tokens, output_tokens, cost_usd, client_cost_usd, updated_at)
      VALUES (?, ?, 'dev', ?, 'gemini', 'Gemini 4 Neon', 1, 100, 0, 100, 0.01, 0.01, '2026-08-01T00:00:00.000Z')`)
      .run(poolId, ownerId, alignBucket(oldMs));
    idDb.prepare(`INSERT INTO shared_quota_buckets
      (pool_id, user_id, device_id, bucket_start_ms, model_pool, model, requests, input_tokens, cache_read_tokens, output_tokens, cost_usd, client_cost_usd, updated_at)
      VALUES (?, ?, 'dev', ?, 'gemini', 'Gemini 4 Neon', 1, 100, 0, 100, 0.01, 0.01, '2026-12-01T00:00:00.000Z')`)
      .run(poolId, ownerId, alignBucket(recentMs));
    idDb.prepare(`INSERT INTO shared_quota_cycles
      (pool_id, model_pool, window_kind, cycle_start_ms, reset_at_ms, remaining_pct, used_pct, sampled_at, sampled_at_ms)
      VALUES (?, 'gemini', '5h', ?, ?, 50, 50, '2026-08-01T00:00:00.000Z', ?)`)
      .run(poolId, oldMs - 5 * 3600_000, oldMs, oldMs);
    idDb.prepare(`INSERT INTO shared_quota_cycles
      (pool_id, model_pool, window_kind, cycle_start_ms, reset_at_ms, remaining_pct, used_pct, sampled_at, sampled_at_ms)
      VALUES (?, 'gemini', '5h', ?, ?, 50, 50, '2026-12-01T00:00:00.000Z', ?)`)
      .run(poolId, recentMs - 5 * 3600_000, recentMs, recentMs);

    const pruned = pruneSharedQuotaHistory(Date.parse("2026-12-02T12:00:00.000Z"));
    expect(pruned).toEqual({ bucketsDeleted: 1, cyclesDeleted: 1 });
    expect(idDb.prepare("SELECT COUNT(*) AS n FROM shared_quota_buckets WHERE pool_id = ?").get(poolId)?.n).toBe(1);
    expect(idDb.prepare("SELECT COUNT(*) AS n FROM shared_quota_cycles WHERE pool_id = ?").get(poolId)?.n).toBe(1);
  });

  it("supports private solo Gemini pool (memberCount === 1) without family sharing and isolates it from other users", async () => {
    const soloId = await setLogin("solo_user", password);
    updateTeamAlias(soloId, "独享成员");
    await setLogin("other_user", password);
    const soloCookie = await cookieFor("solo_user");
    const otherCookie = await cookieFor("other_user");

    const now = Date.parse("2026-12-05T04:00:00.000Z");
    vi.setSystemTime(new Date(now));

    const createRes = await mutateSharedQuota(req("/api/shared-quota", {
      method: "POST",
      cookie: soloCookie,
      body: { action: "create_pool", name: "我的 Gemini 额度", memberUserIds: [], cnyRate: 6.7 },
    }));
    expect(createRes.status).toBe(201);
    const { poolId } = await createRes.json();

    const tokenRes = await mutateSharedQuota(req("/api/shared-quota", {
      method: "POST",
      cookie: soloCookie,
      body: { action: "issue_token", poolId },
    }));
    expect(tokenRes.status).toBe(201);
    const { token } = await tokenRes.json();

    const bucketMs = alignBucket(Date.parse("2026-12-05T03:30:00.000Z"));
    const repRes = await postReport(req("/api/shared-quota/report", {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: {
        version: 1,
        deviceId: "solo-desktop",
        sampledAt: new Date(now).toISOString(),
        quota: [
          { modelPool: "gemini", windowKind: "5h", remainingPercent: 75, resetAt: "2026-12-05T08:00:00.000Z" },
        ],
        buckets: [
          {
            bucketStartMs: bucketMs,
            modelPool: "gemini",
            model: "Gemini 4 Neon",
            requests: 12,
            inputTokens: 100_000,
            cacheReadTokens: 0,
            outputTokens: 200_000,
            costUsd: 3.3,
          },
        ],
      },
    }));
    expect(repRes.status).toBe(201);

    // Solo user sees memberCount === 1 on both /api/overview and /api/shared-quota
    const soloOverview = await (await overview(req("/api/overview", { cookie: soloCookie }))).json();
    expect(soloOverview.sharedQuotas).toHaveLength(1);
    expect(soloOverview.sharedQuotas[0]).toMatchObject({
      poolId,
      poolName: "我的 Gemini 额度",
      memberCount: 1,
    });
    expect(soloOverview.sharedQuotas[0].active5h.remainingPercent).toBe(75);
    expect(soloOverview.sharedQuotas[0].active5h.isComplete).toBe(true);

    // Personal overview merges Gemini tokens & requests & model ranking without polluting API actualCost
    expect(soloOverview.usage.hasGemini).toBe(true);
    const dayPeriod = soloOverview.usage.periods.find((p: { period: string }) => p.period === "day");
    expect(dayPeriod.requests).toBe(12);
    expect(dayPeriod.tokens).toBe(300_000);
    expect(dayPeriod.costs).toEqual([]);
    expect(dayPeriod.gemini).toMatchObject({ requests: 12, tokens: 300_000 });
    expect(dayPeriod.modelUsage.tokens[0]).toMatchObject({ name: "Gemini 4 Neon", amount: 300_000 });

    // Personal usage analytics (/api/usage-analytics) exposes virtual Gemini source (-1) with daily & model breakdown
    const analyticsRes = await (await getUsageAnalytics(req("/api/usage-analytics?period=day&date=2026-12-05", { cookie: soloCookie }))).json();
    expect(analyticsRes.accountId).toBe(-1);
    expect(analyticsRes.accounts).toEqual([
      expect.objectContaining({ id: -1, name: "Gemini（Antigravity 同步）", canRefresh: false, firstDate: "2026-12-05" }),
    ]);
    expect(analyticsRes.days).toHaveLength(1);
    expect(analyticsRes.days[0]).toMatchObject({ date: "2026-12-05", requests: 12, tokens: 300_000, currency: "USD" });
    expect(analyticsRes.days[0].models[0]).toMatchObject({ model: "Gemini 4 Neon", requests: 12, tokens: 300_000 });

    // Other user cannot see the solo pool at all
    const otherPools = await (await getSharedQuota(req("/api/shared-quota", { cookie: otherCookie }))).json();
    expect(otherPools.pools).toEqual([]);
    const otherOverview = await (await overview(req("/api/overview", { cookie: otherCookie }))).json();
    expect(otherOverview.sharedQuotas).toEqual([]);

    // Team usage API (/api/team-usage) aggregates Gemini usage into the team leaderboard!
    const teamDay = await (await getTeamUsage(req("/api/team-usage?period=day&date=2026-12-05", { cookie: otherCookie }))).json();
    const soloTeamRow = teamDay.users.find((u: { label: string }) => u.label === "独享成员");
    expect(soloTeamRow).toBeDefined();
    expect(soloTeamRow.requests).toBe(12);
    expect(soloTeamRow.tokens).toBe(300_000);
    expect(soloTeamRow.gemini).toMatchObject({
      requests: 12,
      tokens: 300_000,
      activeDays: 1,
    });
    expect(soloTeamRow.gemini.costUsd).toBeGreaterThan(3);

    // Other date outside bucket range must NOT leak Gemini totals
    const prevDay = await (await getTeamUsage(req("/api/team-usage?period=day&date=2026-12-04", { cookie: otherCookie }))).json();
    const soloPrevRow = prevDay.users.find((u: { label: string }) => u.label === "独享成员");
    expect(soloPrevRow.gemini ?? null).toBeNull();
    expect(soloPrevRow.tokens).toBeNull();

    inWorkspace(soloId, () => {
      const relay = createAccount({ name: "Private relay", kind: "relay", adapter: "sub2api" });
      saveUsageScan(relay.id, [
        { date: "2026-12-03", requests: 3, tokens: 120, currency: "USD", actualCost: 300_000_000 },
        { date: "2026-12-04", requests: 5, tokens: 250, currency: "USD", actualCost: 100_000_000 },
      ], "2026-12-05", new Date(now).toISOString());
    });
    const teamWeek = await (await getTeamUsage(req("/api/team-usage?period=week&date=2026-12-05", { cookie: otherCookie }))).json();
    expect(teamWeek.users.find((u: { label: string }) => u.label === "独享成员")).toMatchObject({
      requests: 20, tokens: 300_370, requestDays: 3, tokenDays: 3,
      costs: [{ currency: "CNY", apiCost: 400_000_000, knownTotal: 400_000_000 }],
    });
    const teamMonth = await (await getTeamUsage(req("/api/team-usage?period=month&date=2026-12-05", { cookie: otherCookie }))).json();
    expect(teamMonth.users.find((u: { label: string }) => u.label === "独享成员").gemini).not.toHaveProperty("dates");
  });

  it("parses agy-cost-quota-state.json, agy-powertools accounts/samples, and keeps refreshed 100% windows visible", async () => {
    const syncMod = await import("../../scripts/agy-quota-sync/sync.mjs");
    const nowMs = Date.parse("2026-12-06T02:15:30.000Z");

    // 1. agy-cost-check /tmp/agy-cost-quota-state.json format (including resetTimeMs: 0 untouched 100% bucket)
    const agyCostState = {
      sampledAtMs: nowMs - 10_000,
      buckets: [
        { pool: "claude", window: "5h", bucketId: "3p-5h", remainingFraction: 1.0, resetTimeMs: 0, sampledAtMs: nowMs - 10_000 },
        { pool: "gemini", window: "5h", bucketId: "gemini-5h", remainingFraction: 1.0, resetTimeMs: 0, sampledAtMs: nowMs - 10_000 },
        { pool: "gemini", window: "weekly", bucketId: "gemini-weekly", remainingFraction: 0.875, resetTimeMs: nowMs + 6 * 86_400_000, sampledAtMs: nowMs - 10_000 },
      ],
    };
    const bridgeSnaps = syncMod.parseQuotaSnapshotsFromBridge(agyCostState, nowMs);
    expect(bridgeSnaps).toHaveLength(2);
    expect(bridgeSnaps.find((s: { windowKind: string }) => s.windowKind === "5h")).toMatchObject({
      modelPool: "gemini",
      windowKind: "5h",
      remainingPercent: 100,
    });
    expect(Date.parse(bridgeSnaps.find((s: { windowKind: string }) => s.windowKind === "5h").resetAt)).toBeGreaterThan(nowMs);
    expect(bridgeSnaps.find((s: { windowKind: string }) => s.windowKind === "weekly")).toMatchObject({
      modelPool: "gemini",
      windowKind: "weekly",
      remainingPercent: 87.5,
    });

    // 2. agy-powertools accounts.json + quota-samples.json (with bucketId)
    const ptDir = join(directory, "desktop-data", "plugin_data", "agy-powertools");
    mkdirSync(ptDir, { recursive: true });
    writeFileSync(join(ptDir, "accounts.json"), JSON.stringify({
      activeId: "acc-1",
      accounts: [{
        id: "acc-1",
        syncedAtMs: nowMs - 20_000,
        groups: [{
          displayName: "Gemini",
          buckets: [{
            bucketId: "gemini-5h",
            window: "5h",
            remaining: { case: "remainingFraction", value: 0.65 },
            resetTime: { seconds: Math.floor((nowMs + 3 * 3600_000) / 1000), nanos: 0 },
          }],
        }],
      }],
    }));
    writeFileSync(join(ptDir, "quota-samples.json"), JSON.stringify([
      {
        bucketId: "gemini-weekly",
        active: true,
        remainingFraction: 0.9,
        resetTimeMs: nowMs + 5 * 86_400_000,
        lastAt: nowMs - 15_000,
      },
    ]));
    const ptSnaps = syncMod.collectPowertoolsQuota([{ source: "desktop", dir: join(directory, "desktop-data") }], nowMs);
    expect(ptSnaps).toHaveLength(2);
    expect(ptSnaps.find((s: { windowKind: string }) => s.windowKind === "5h")?.remainingPercent).toBe(65);
    expect(ptSnaps.find((s: { windowKind: string }) => s.windowKind === "weekly")?.remainingPercent).toBe(90);

    // 3. Server upsert: refreshing a consumed or just-expired cycle to 100% within tolerance must keep it active
    vi.setSystemTime(new Date("2026-12-06T02:00:00.000Z"));
    await setLogin("refresh_user", password);
    const cookie = await cookieFor("refresh_user");
    const { poolId } = await (await mutateSharedQuota(req("/api/shared-quota", {
      method: "POST",
      cookie,
      body: { action: "create_pool", name: "Gemini 共享刷新测试" },
    }))).json();
    const { token } = await (await mutateSharedQuota(req("/api/shared-quota", {
      method: "POST",
      cookie,
      body: { action: "issue_token", poolId },
    }))).json();

    // First report: 5h window at 40% remaining, resets at 02:10Z
    await postReport(req("/api/shared-quota/report", {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: {
        version: 1,
        deviceId: "linux-box",
        sampledAt: "2026-12-06T02:00:00.000Z",
        quota: [
          { modelPool: "gemini", windowKind: "5h", remainingPercent: 40, resetAt: "2026-12-06T02:10:00.000Z" },
        ],
        buckets: [],
      },
    }));

    // At 02:12Z (past 02:10Z), user refreshes to 100% with resetAt at 02:20Z (within 15m tolerance of 02:10Z)
    vi.setSystemTime(new Date("2026-12-06T02:12:00.000Z"));
    await postReport(req("/api/shared-quota/report", {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: {
        version: 1,
        deviceId: "linux-box",
        sampledAt: "2026-12-06T02:12:00.000Z",
        quota: [
          { modelPool: "gemini", windowKind: "5h", remainingPercent: 100, resetAt: "2026-12-06T02:20:00.000Z" },
        ],
        buckets: [],
      },
    }));

    const home = await (await overview(req("/api/overview", { cookie }))).json();
    expect(home.sharedQuotas[0].active5h).not.toBeNull();
    expect(home.sharedQuotas[0].active5h.remainingPercent).toBe(100);
    expect(home.sharedQuotas[0].active5h.resetAt).toBe("2026-12-06T02:20:00.000Z");
  });

  it("stores Codex local session usage and merges it into overview, analytics, team leaderboard, and daily champion", async () => {
    vi.stubEnv("AIW_CODEX_CONNECTOR_ENABLED", "true");
    const now = Date.parse("2026-12-06T03:00:00.000Z");
    vi.setSystemTime(new Date(now));

    const codexUserId = await setLogin("codex_member", password);
    updateTeamAlias(codexUserId, "Codex先锋");
    const cookie = await cookieFor("codex_member");

    const issued = await (await manageCodexConnector(req("/api/codex-connector", {
      method: "POST",
      cookie,
      body: { action: "issue", mode: "local" },
    }))).json();
    const token = issued.token as string;

    const snapRes = await postCodexSnapshot(req("/api/codex-connector/snapshots", {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: {
        version: 1,
        mode: "local",
        eventId: "11111111-1111-4111-8111-111111111111",
        sampledAt: "2026-12-06T03:00:00.000Z",
        deviceId: "win-desktop",
        quota: {
          plan: "plus",
          limits: [{
            id: "codex",
            primary: { usedPercent: 18, durationMinutes: 300, resetAt: "2026-12-06T08:00:00.000Z" },
            secondary: { usedPercent: 47, durationMinutes: 10080, resetAt: "2026-12-10T07:39:00.000Z" },
          }],
          credits: { balance: "0", unlimited: false },
        },
        usage: [{
          date: "2026-12-06",
          model: "gpt-5.3-codex",
          requests: 25,
          inputTokens: 1_000_000,
          cachedInputTokens: 600_000,
          outputTokens: 50_000,
          reasoningOutputTokens: 20_000,
          totalTokens: 1_050_000,
        }],
      },
    }));
    expect(snapRes.status).toBe(201);

    // Personal overview merges Codex usage without polluting API cost
    const ov = await (await overview(req("/api/overview", { cookie }))).json();
    expect(ov.usage.hasCodex).toBe(true);
    const dayPeriod = ov.usage.periods.find((p: { period: string }) => p.period === "day");
    expect(dayPeriod.requests).toBe(25);
    expect(dayPeriod.tokens).toBe(1_050_000);
    expect(dayPeriod.codex).toEqual({ requests: 25, tokens: 1_050_000 });
    expect(dayPeriod.modelUsage.tokens[0]).toMatchObject({ name: "gpt-5.3-codex", amount: 1_050_000 });

    // Personal usage analytics exposes virtual Codex account (-2)
    const analytics = await (await getUsageAnalytics(req("/api/usage-analytics?period=day&date=2026-12-06", { cookie }))).json();
    expect(analytics.accountId).toBe(CODEX_ANALYTICS_ACCOUNT_ID);
    expect(analytics.accounts).toEqual([
      expect.objectContaining({ id: CODEX_ANALYTICS_ACCOUNT_ID, name: "Codex（本机同步）", canRefresh: false, firstDate: "2026-12-06" }),
    ]);
    expect(analytics.days[0].models[0]).toMatchObject({
      model: "gpt-5.3-codex",
      requests: 25,
      tokens: 1_050_000,
      inputTokens: 400_000,
      cacheReadTokens: 600_000,
      outputTokens: 50_000,
    });

    // Team leaderboard and daily champion both include Codex synced usage
    const team = await (await getTeamUsage(req("/api/team-usage?period=day&date=2026-12-06", { cookie }))).json();
    expect(team.users[0]).toMatchObject({ label: "Codex先锋", requests: 25, tokens: 1_050_000 });

    vi.setSystemTime(new Date("2026-12-06T15:50:00.000Z"));
    await checkAndNotifyDailyChampion("Asia/Shanghai", "https://ai.ximulong.cn");
    expect(getTodayChampion("2026-12-06")?.userId).toBe(codexUserId);
  });

  it("allows 8-minute shared-quota sync lag grace and enforces 5-minute staggered silent client defaults", async () => {
    expect(QUOTA_SYNC_LAG_GRACE_MS).toBe(8 * 60 * 1000);
    const cycleSampledAtMs = Date.parse("2026-12-07T10:10:00.000Z");
    const nowMs = Date.parse("2026-12-07T10:11:00.000Z");

    expect(
      evaluateMemberSyncStatus(
        { lastSyncedAt: new Date(cycleSampledAtMs - 6 * 60 * 1000).toISOString() },
        { isActive: true, nowMs, cycleResetAtMs: null, cycleSampledAtMs },
      ),
    ).toBe("synced");
    expect(
      evaluateMemberSyncStatus(
        { lastSyncedAt: new Date(cycleSampledAtMs - 9 * 60 * 1000).toISOString() },
        { isActive: true, nowMs, cycleResetAtMs: null, cycleSampledAtMs },
      ),
    ).toBe("stale");

    // Verify agy-quota-sync scan cache gracefully handles corrupt JSON, validates cached event rows, and preserves role-based pricing
    const syncMod = await import("../../scripts/agy-quota-sync/sync.mjs");
    const pricingMod = await import("../../scripts/agy-quota-sync/lib/pricing.mjs");
    const fakeTarget = join(directory, "agy-cache-test");
    const convDir = join(fakeTarget, "conversations");
    mkdirSync(convDir, { recursive: true });
    const cachePath = join(directory, "scan-cache.json");
    writeFileSync(cachePath, "{corrupt-json", "utf8");
    const res = syncMod.collectUsageBuckets([{ source: "cli", dir: fakeTarget }], {
      minTimestampMs: nowMs - 8 * 86_400_000,
      maxTimestampMs: nowMs,
      rates: {},
      cachePath,
    });
    expect(res).toMatchObject({ buckets: [], scannedDbs: 0, cachedDbs: 0, eventsCount: 0 });
    expect(JSON.parse(readFileSync(cachePath, "utf8"))).toEqual({ version: 2, files: {} });

    // Role preservation & corrupt row rejection in cache
    const fakeDbPath = join(convDir, "conv-role-test.db");
    writeFileSync(fakeDbPath, "", "utf8");
    const st = (await import("node:fs")).statSync(fakeDbPath);
    const cacheKey = process.platform === "win32" ? fakeDbPath.toLowerCase() : fakeDbPath;
    const rates = pricingMod.createPricingStore(join(directory, "pricing")).get().rates;
    const billedAt = nowMs - 60_000;
    const expectedExecCost = pricingMod.estimateCost(
      { model: "Orchestrator", role: "execution", inputTokens: 1_000_000, cacheReadTokens: 0, outputTokens: 0 },
      rates,
      { pricingMode: "standard" },
    );
    const expectedPlannerCost = pricingMod.estimateCost(
      { model: "Orchestrator", role: "planner", inputTokens: 1_000_000, cacheReadTokens: 0, outputTokens: 0 },
      rates,
      { pricingMode: "standard" },
    );
    expect(expectedExecCost).not.toBeNull();
    expect(expectedExecCost).not.toBe(expectedPlannerCost);

    writeFileSync(cachePath, JSON.stringify({
      version: 2,
      files: {
        [cacheKey]: {
          dbMtimeMs: Math.trunc(st.mtimeMs),
          dbSize: st.size,
          walMtimeMs: 0,
          walSize: 0,
          minCachedMs: nowMs - 8 * 86_400_000,
          events: [["req-exec-1", billedAt, "Orchestrator", "execution", 1_000_000, 0, 0]],
        },
      },
    }), "utf8");
    const cachedHit = syncMod.collectUsageBuckets([{ source: "cli", dir: fakeTarget }], {
      minTimestampMs: nowMs - 8 * 86_400_000,
      maxTimestampMs: nowMs,
      rates,
      cachePath,
    });
    expect(cachedHit.cachedDbs).toBe(1);
    expect(cachedHit.scannedDbs).toBe(0);
    expect(cachedHit.buckets).toHaveLength(1);
    expect(cachedHit.buckets[0].costUsd).toBeCloseTo(expectedExecCost!, 5);

    // Corrupt token field ("bad") in cached entry must be rejected as cache miss (never emit NaN)
    writeFileSync(cachePath, JSON.stringify({
      version: 2,
      files: {
        [cacheKey]: {
          dbMtimeMs: Math.trunc(st.mtimeMs),
          dbSize: st.size,
          walMtimeMs: 0,
          walSize: 0,
          minCachedMs: nowMs - 8 * 86_400_000,
          events: [["req-bad-1", billedAt, "Gemini 4 Neon", "", "bad", 0, 0]],
        },
      },
    }), "utf8");
    const badRes = syncMod.collectUsageBuckets([{ source: "cli", dir: fakeTarget }], {
      minTimestampMs: nowMs - 8 * 86_400_000,
      maxTimestampMs: nowMs,
      rates,
      cachePath,
    });
    expect(badRes.cachedDbs).toBe(0);
    expect(badRes.scannedDbs).toBe(1);
    expect(badRes.buckets).toEqual([]);

    // Verify all 4 Windows connector scripts default to 5 minutes, stagger slots 0..3, probe WSH, and forward VBS exit code
    const checks = [
      { file: "scripts/agy-quota-sync/sync-win.ps1", slot: "-SlotOffsetMins 0", intervalRe: /\$IntervalMinutes\s*=\s*5\b/ },
      { file: "scripts/codex-connector.windows.ps1", slot: "Get-StaggeredStartTime $clamped 1", intervalRe: /\$IntervalMinutes\s*=\s*5\b/ },
      { file: "scripts/workbuddy-connector.windows.ps1", slot: "Get-StaggeredStartTime $clamped 2", intervalRe: /\$IntervalMinutes\s*=\s*5\b/ },
      { file: "scripts/dsh-connector.windows.ps1", slot: "Get-StaggeredStartTime $clamped 3", intervalRe: /\$IntervalMinutes\s*=\s*5\b/ },
    ];
    for (const item of checks) {
      const text = readFileSync(join(process.cwd(), item.file), "utf8");
      expect(text).toMatch(item.intervalRe);
      expect(text).toContain(item.slot);
      expect(text).toContain("wscript.exe");
      expect(text).toContain("WScript.Quit code");
      expect(text).toContain("Test-WscriptVbscriptAvailable");
      expect(text).toContain("[Text.Encoding]::Unicode");
      expect(text).toContain("ExecutionTimeLimit = 'PT4M'");
    }

    // Verify GET /api/shared-quota/download requires auth and serves both agy-cost plugin bundle and legacy zip
    const downloadRoute = await import("@/app/api/shared-quota/download/route");
    expect((await downloadRoute.GET(req("/api/shared-quota/download?package=agy-cost"))).status).toBe(401);
    await setLogin("zip_user", password);
    const zipCookie = await cookieFor("zip_user");
    const pluginRes = await downloadRoute.GET(req("/api/shared-quota/download?package=agy-cost", { cookie: zipCookie }));
    expect(pluginRes.status).toBe(200);
    expect(pluginRes.headers.get("content-disposition")).toContain("ai-workbench-agy-cost-plugin.zip");
    expect(pluginRes.headers.get("cache-control")).toBe("private, no-store");
    const pluginZip = Buffer.from(await pluginRes.arrayBuffer());
    expect(pluginRes.headers.get("content-length")).toBe(String(pluginZip.byteLength));
    expect(pluginZip.readUInt32LE(0)).toBe(0x04034b50);
    const eocdOffset = pluginZip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    expect(eocdOffset).toBeGreaterThan(0);
    const cdSize = pluginZip.readUInt32LE(eocdOffset + 12);
    const cdOffset = pluginZip.readUInt32LE(eocdOffset + 16);
    const cdNames: string[] = [];
    let cursor = cdOffset;
    while (cursor < cdOffset + cdSize) {
      expect(pluginZip.readUInt32LE(cursor)).toBe(0x02014b50);
      const nameLen = pluginZip.readUInt16LE(cursor + 28);
      const extraLen = pluginZip.readUInt16LE(cursor + 30);
      const commentLen = pluginZip.readUInt16LE(cursor + 32);
      cdNames.push(pluginZip.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8"));
      cursor += 46 + nameLen + extraLen + commentLen;
    }
    expect(cdNames).toContain("agy-cost/install-win.bat");
    expect(cdNames).toContain("agy-cost/install-plugin.mjs");
    expect(cdNames).toContain("agy-cost/plugin/ui/app.html");
    expect(cdNames).toContain("agy-cost/plugin/server/mcp-server.mjs");
    expect(cdNames).toContain("agy-cost/lib/win-scheduler.ps1");
    expect(cdNames).toContain("agy-cost/lib/workbench-sync.mjs");
    expect(cdNames).toContain("agy-cost/lib/official-quota.mjs");

    const legacyRes = await downloadRoute.GET(req("/api/shared-quota/download", { cookie: zipCookie }));
    expect(legacyRes.status).toBe(200);
    expect(legacyRes.headers.get("content-disposition")).toContain("ai-workbench-agy-quota-sync.zip");
    const legacyZipText = Buffer.from(await legacyRes.arrayBuffer()).toString("latin1");
    expect(legacyZipText).toContain("ai-workbench-agy-quota-sync/sync-win.ps1");
  });

  it("prices unversioned Gemini 1.6+ labels (Neon, Carbon, Helium, Hydrogen) canonically on the server", async () => {
    const { computeCanonicalBucketCostUsd, resolveStandardRate } = await import("@/lib/shared-quota");
    expect(resolveStandardRate("Gemini Neon (XHigh)")?.model).toBe("gemini-4-neon");
    expect(resolveStandardRate("Gemini Carbon (High)")?.model).toBe("gemini-4-carbon");
    expect(resolveStandardRate("Gemini Helium (XHigh)")?.model).toBe("gemini-4-helium");
    expect(resolveStandardRate("Gemini Hydrogen (High)")?.model).toBe("gemini-4-hydrogen");
    expect(resolveStandardRate("Orchestrator (Helium)")?.model).toBe("gemini-4-helium");
    expect(computeCanonicalBucketCostUsd({
      model: "Gemini Helium (XHigh)",
      inputTokens: 1_000_000,
      cacheReadTokens: 1_000_000,
      outputTokens: 1_000_000,
      costUsd: 0,
    })).toBe(9.075);
    expect(computeCanonicalBucketCostUsd({
      model: "Gemini Neon (XHigh)",
      inputTokens: 1_000_000,
      cacheReadTokens: 0,
      outputTokens: 0,
      costUsd: 0,
    })).toBe(3);
  });
});

it("allows a member to leave only their own membership and keeps the owner", async () => {
  const owner = await setLogin("leave-owner", password);
  const member = await setLogin("leave-member", password);
  const poolId = createSharedQuotaPool(owner, { name: "Shared", memberUserIds: [member] });
  issueSharedQuotaToken(member, poolId);
  const leave = async (name: string, extra = {}) => mutateSharedQuota(req("/api/shared-quota", {
    method: "POST", cookie: await cookieFor(name), body: { action: "leave_pool", poolId, ...extra },
  }));
  expect((await leave("leave-owner")).ok).toBe(false);
  expect((await leave("leave-member", { userId: owner })).ok).toBe(false);
  expect((await leave("leave-member")).ok).toBe(true);
  expect(readSharedQuotaPoolsForUser(member)).toEqual([]);
  expect(readSharedQuotaPoolsForUser(owner)[0].members).toHaveLength(1);
  expect(getIdentityDb().prepare("SELECT 1 FROM shared_quota_members WHERE pool_id=? AND user_id=?").get(poolId, member)).toBeUndefined();
});

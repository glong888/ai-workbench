import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  closeIdentity,
  hasActivePiToken,
  issuePiConnector,
  readPiConnectors,
  recordPiReport,
  revokePiConnector,
  setLogin,
  setUserDisabled,
} from "@/db/identity";
import {
  readTeamPiUsageByUser,
  readUserPiAnalyticsDays,
  readUserPiAnalyticsMeta,
} from "@/db/pi-usage";
import { readSiteModelUsage } from "@/db/site-model-usage";
import { closeDb } from "@/db/client";
import { piReportSchema, piTokenPattern, type PiReport } from "@/lib/pi-connector";
import { SUB2API_MONEY_SCALE } from "@/lib/sub2api";
import { dateInTimezone } from "@/lib/time";
import { ANALYTICS_TIMEZONE, shiftUsageDate } from "@/lib/usage-analytics";
import { summarizeModelEfficiency } from "@/lib/usage-efficiency";
import { summarizeUsage } from "@/lib/usage-overview";

let dataDir = "";

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "aiw-pi-db-"));
  process.env.AIW_DATA_DIR = dataDir;
  process.env.AIW_PI_CONNECTOR_ENABLED = "true";
  closeDb();
  closeIdentity();
});

afterEach(() => {
  closeDb();
  closeIdentity();
  delete process.env.AIW_DATA_DIR;
  delete process.env.AIW_PI_CONNECTOR_ENABLED;
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
});

function sampleReport(sampledAt: string, eventId: string, usageDate: string): PiReport {
  return {
    version: 1,
    mode: "local",
    eventId,
    sampledAt,
    deviceId: "pi-win11-pc",
    device: { hostname: "WIN11-PC", platform: "win32-10.0", appVersion: null },
    summary: {
      windowDays: 31,
      sessionsScanned: 4,
      sessionsIncluded: 3,
      sessionsIgnored: 1,
      allowedProviders: [],
      ignoredProviders: [{ provider: "my-relay", sessions: 1 }],
      estimatedCostTodayUsd: 0.42,
      estimatedCostWindowUsd: 1.25,
    },
    usage: [
      {
        date: usageDate,
        provider: "anthropic",
        model: "claude-sonnet-4-5",
        requests: 20,
        uncachedInputTokens: 250_000,
        cachedInputTokens: 25_000_000,
        cacheWriteTokens: 40_000,
        outputTokens: 125_000,
        totalTokens: 25_415_000,
        estimatedCostUsd: 0.42,
      },
    ],
  };
}

describe("Pi Agent connector storage and site analytics", () => {
  it("stores snapshots, feeds analytics/overview/team/model board, and revokes on disable", async () => {
    const userId = await setLogin("piuser", "StrongPass123!", false);
    const { token } = issuePiConnector(userId, "local");
    expect(token).toMatch(piTokenPattern);

    const now = Date.now();
    const today = dateInTimezone(new Date(now), ANALYTICS_TIMEZONE);
    const sampled1 = new Date(now - 60_000).toISOString();
    expect(hasActivePiToken(token, now)).toBe(true);

    const report = sampleReport(sampled1, "11111111-1111-4111-8111-111111111111", today);
    expect(recordPiReport(token, report, now)).toBe("stored");
    // Replaying the same eventId / timestamp is ignored
    expect(recordPiReport(token, report, now + 1000)).toBe("ignored");

    const connectors = readPiConnectors(userId);
    expect(connectors[0].report?.usage).toHaveLength(1);
    expect(connectors[0].report?.summary.ignoredProviders).toEqual([{ provider: "my-relay", sessions: 1 }]);

    const meta = readUserPiAnalyticsMeta(userId, new Date(now));
    expect(meta.hasData).toBe(true);
    expect(meta.firstDate).toBe(today);

    const days = readUserPiAnalyticsDays(userId, today, today);
    expect(days).toHaveLength(1);
    expect(days[0].requests).toBe(20);
    expect(days[0].tokens).toBe(25_415_000);
    expect(days[0].currency).toBe("USD");
    expect(days[0].actualCost).toBe(Math.round(0.42 * SUB2API_MONEY_SCALE));
    expect(days[0].models[0]).toMatchObject({
      model: "claude-sonnet-4-5",
      cacheReadTokens: 25_000_000,
      outputTokens: 125_000,
    });

    const overview = summarizeUsage(today, [], [], [], [], [], [], days);
    expect(overview.hasPi).toBe(true);
    const dayPeriod = overview.periods.find((p) => p.period === "day")!;
    expect(dayPeriod.requests).toBe(20);
    expect(dayPeriod.tokens).toBe(25_415_000);
    expect(dayPeriod.pi).toEqual({ requests: 20, tokens: 25_415_000, costUsd: 0.42 });
    expect(dayPeriod.activeSources).toContain("Pi Agent");

    const team = readTeamPiUsageByUser(today, today);
    expect(team.get(userId)).toEqual({
      requests: 20,
      tokens: 25_415_000,
      costUsd: 0.42,
      dates: [today],
    });

    const siteBoard = readSiteModelUsage("day", today, today);
    expect(siteBoard.rows).toHaveLength(1);
    expect(siteBoard.rows[0]).toMatchObject({
      model: "claude-sonnet-4-5",
      requests: 20,
      tokens: 25_415_000,
      sources: ["pi"],
    });
    // Pi local pricing estimate must not mix into Sub2API actual spend on site model board
    expect(siteBoard.rows[0].costs).toEqual({});
    expect(siteBoard.rows[0].estimatedCosts.USD).toBe(Math.round(0.42 * SUB2API_MONEY_SCALE));

    // Disabling feature flag hides Pi records from site model board
    process.env.AIW_PI_CONNECTOR_ENABLED = "false";
    expect(readSiteModelUsage("day", today, today).rows).toHaveLength(0);
    process.env.AIW_PI_CONNECTOR_ENABLED = "true";

    // Disabling user (non-admin id > 1) revokes Pi token and hides from team & model board
    const user2 = await setLogin("pimember2", "StrongPass123!", false);
    const issued2 = issuePiConnector(user2, "local");
    expect(recordPiReport(issued2.token, sampleReport(new Date(now - 30_000).toISOString(), "22222222-2222-4222-8222-222222222222", today), now)).toBe("stored");
    expect(hasActivePiToken(issued2.token, now)).toBe(true);
    setUserDisabled(user2, true);
    expect(hasActivePiToken(issued2.token, now)).toBe(false);
    expect(readTeamPiUsageByUser(today, today).has(user2)).toBe(false);

    revokePiConnector(userId, "local");
    expect(hasActivePiToken(token, now)).toBe(false);
  });

  it("overwrites daily rows idempotently per device and aggregates across devices", async () => {
    const userId = await setLogin("pimulti", "StrongPass123!", false);
    const { token } = issuePiConnector(userId, "local");
    const now = Date.now();
    const today = dateInTimezone(new Date(now), ANALYTICS_TIMEZONE);

    const first = sampleReport(new Date(now - 180_000).toISOString(), "33333333-3333-4333-8333-333333333333", today);
    expect(recordPiReport(token, first, now)).toBe("stored");
    // Same device re-uploads a corrected full-window snapshot: rows are replaced, not added.
    const corrected = sampleReport(new Date(now - 120_000).toISOString(), "44444444-4444-4444-8444-444444444444", today);
    corrected.usage![0].requests = 30;
    corrected.usage![0].totalTokens = 30_000_000;
    expect(recordPiReport(token, corrected, now + 60_000)).toBe("stored");
    expect(readUserPiAnalyticsDays(userId, today, today)[0].requests).toBe(30);

    // A second device adds its own rows for the same day.
    const otherDevice = sampleReport(new Date(now - 60_000).toISOString(), "55555555-5555-4555-8555-555555555555", today);
    otherDevice.deviceId = "pi-laptop";
    otherDevice.usage![0].requests = 5;
    otherDevice.usage![0].uncachedInputTokens = 500_000;
    otherDevice.usage![0].cachedInputTokens = 400_000;
    otherDevice.usage![0].cacheWriteTokens = 0;
    otherDevice.usage![0].outputTokens = 100_000;
    otherDevice.usage![0].totalTokens = 1_000_000;
    otherDevice.usage![0].estimatedCostUsd = null;
    expect(recordPiReport(token, otherDevice, now + 120_000)).toBe("stored");
    const days = readUserPiAnalyticsDays(userId, today, today);
    expect(days[0].requests).toBe(35);
    expect(days[0].tokens).toBe(31_000_000);
    const model = summarizeModelEfficiency(days).models[0];
    expect(model.costIncomplete).toBe(true);
    expect(model.perMillion[0].pairedDays).toBe(0);
    expect(readSiteModelUsage("day", today, today).rows[0]).toMatchObject({ costIncomplete: true });
    expect(days[0]).toMatchObject({ estimatedCostUsd: 0.42, costIncomplete: true });
    expect(readTeamPiUsageByUser(today, today).get(userId)).toMatchObject({ costUsd: 0.42, costIncomplete: true });
  });

  it.each([0, null, 0.42])("keeps reported cost %s distinct from missing prices", async cost => {
    const id = await setLogin("pizero", "StrongPass123!", false);
    const { token } = issuePiConnector(id, "local");
    const now = Date.now();
    const today = dateInTimezone(new Date(now), ANALYTICS_TIMEZONE);
    const report = sampleReport(new Date(now).toISOString(), "33333333-3333-4333-8333-333333333333", today);
    report.usage![0].estimatedCostUsd = cost;
    expect(recordPiReport(token, report, now)).toBe("stored");
    expect(readTeamPiUsageByUser(today, today).get(id)?.costUsd).toBe(cost);
    expect(readUserPiAnalyticsDays(id, today, today)[0].estimatedCostUsd).toBe(cost);
  });

  it("replaces full window atomically when allowlist narrows or clears, preserving older history", async () => {
    const userId = await setLogin("pireplace", "StrongPass123!", false);
    const { token } = issuePiConnector(userId, "local");
    const now = Date.now();
    const today = dateInTimezone(new Date(now), ANALYTICS_TIMEZONE);
    const yesterday = shiftUsageDate(today, -1);
    const windowStart = shiftUsageDate(today, -30);

    const initial = sampleReport(new Date(now - 180_000).toISOString(), "66666666-6666-4666-8666-666666666666", today);
    initial.replaceWindow = { startDate: windowStart, endDate: today };
    initial.usage = [
      {
        date: yesterday,
        provider: "anthropic",
        model: "claude-sonnet-4-5",
        requests: 4,
        uncachedInputTokens: 100,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 50,
        totalTokens: 150,
        estimatedCostUsd: 0.05,
      },
      {
        date: today,
        provider: "my-relay",
        model: "relay-model",
        requests: 10,
        uncachedInputTokens: 1000,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 200,
        totalTokens: 1200,
        estimatedCostUsd: 0.2,
      },
      {
        date: today,
        provider: "anthropic",
        model: "claude-sonnet-4-5",
        requests: 5,
        uncachedInputTokens: 500,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 100,
        totalTokens: 600,
        estimatedCostUsd: 0.1,
      },
    ];
    expect(recordPiReport(token, initial, now)).toBe("stored");
    expect(readUserPiAnalyticsDays(userId, yesterday, today)).toHaveLength(2);

    // Narrow allowlist to exclude "my-relay" and restrict replaceWindow to today only:
    // yesterday stays untouched, today's "my-relay" is removed.
    const narrowed = sampleReport(new Date(now - 120_000).toISOString(), "77777777-7777-4777-8777-777777777777", today);
    narrowed.replaceWindow = { startDate: today, endDate: today };
    narrowed.summary.allowedProviders = ["anthropic"];
    narrowed.usage = [
      {
        date: today,
        provider: "anthropic",
        model: "claude-sonnet-4-5",
        requests: 5,
        uncachedInputTokens: 500,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 100,
        totalTokens: 600,
        estimatedCostUsd: 0.1,
      },
    ];
    expect(recordPiReport(token, narrowed, now)).toBe("stored");
    const afterNarrow = readUserPiAnalyticsDays(userId, yesterday, today);
    expect(afterNarrow).toHaveLength(2);
    expect(afterNarrow.find((d) => d.date === yesterday)?.requests).toBe(4);
    expect(afterNarrow.find((d) => d.date === today)?.requests).toBe(5);
    expect(afterNarrow.find((d) => d.date === today)?.models.map((m) => m.model)).toEqual(["claude-sonnet-4-5"]);

    // Stale out-of-order replaceWindow snapshot must not wipe newer rows.
    const stale = sampleReport(new Date(now - 150_000).toISOString(), "88888888-8888-4888-8888-888888888888", today);
    stale.replaceWindow = { startDate: today, endDate: today };
    stale.usage = [];
    expect(recordPiReport(token, stale, now)).toBe("ignored");
    expect(readUserPiAnalyticsDays(userId, today, today)[0].requests).toBe(5);

    // Newer empty snapshot clears the replacement window cleanly.
    const cleared = sampleReport(new Date(now - 60_000).toISOString(), "99999999-9999-4999-8999-999999999999", today);
    cleared.replaceWindow = { startDate: today, endDate: today };
    cleared.usage = [];
    expect(recordPiReport(token, cleared, now)).toBe("stored");
    expect(readUserPiAnalyticsDays(userId, today, today)).toHaveLength(0);
    // Out-of-window yesterday row is still preserved.
    expect(readUserPiAnalyticsDays(userId, yesterday, yesterday)[0].requests).toBe(4);

    // Delayed older snapshots (both replaceWindow and incremental) must NOT resurrect cleared rows.
    const delayedReplace = sampleReport(new Date(now - 90_000).toISOString(), "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", today);
    delayedReplace.replaceWindow = { startDate: today, endDate: today };
    expect(recordPiReport(token, delayedReplace, now)).toBe("ignored");
    expect(readUserPiAnalyticsDays(userId, today, today)).toHaveLength(0);

    const delayedIncremental = sampleReport(new Date(now - 80_000).toISOString(), "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", today);
    expect(recordPiReport(token, delayedIncremental, now)).toBe("ignored");
    expect(readUserPiAnalyticsDays(userId, today, today)).toHaveLength(0);

    // Tomorrow rows are ignored (upper bound is Beijing today) and replaceWindow requires explicit usage inside bounds.
    const tomorrow = shiftUsageDate(today, 1);
    const tomorrowIncremental = sampleReport(new Date(now - 10_000).toISOString(), "cccccccc-cccc-4ccc-8ccc-cccccccccccc", tomorrow);
    expect(recordPiReport(token, tomorrowIncremental, now)).toBe("stored"); // connector metadata updates, but tomorrow usage is dropped
    expect(readUserPiAnalyticsDays(userId, tomorrow, tomorrow)).toHaveLength(0);

    expect(piReportSchema.safeParse({
      ...cleared,
      usage: undefined,
    }).success).toBe(false);
    expect(piReportSchema.safeParse({
      ...cleared,
      replaceWindow: { startDate: today, endDate: today },
      usage: initial.usage, // includes yesterday outside replaceWindow
    }).success).toBe(false);

    // Multi-device: Device A submitting a valid empty-window replace while Device B already has a newer connector summary still returns "stored" because A's watermark advances.
    const devB = sampleReport(new Date(now - 5_000).toISOString(), "dddddddd-dddd-4ddd-8ddd-dddddddddddd", today);
    devB.deviceId = "pi-dev-b";
    expect(recordPiReport(token, devB, now)).toBe("stored");
    const devAEmpty = sampleReport(new Date(now - 20_000).toISOString(), "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", today);
    devAEmpty.deviceId = "pi-dev-a";
    devAEmpty.replaceWindow = { startDate: today, endDate: today };
    devAEmpty.usage = [];
    expect(recordPiReport(token, devAEmpty, now)).toBe("stored");
  });
});

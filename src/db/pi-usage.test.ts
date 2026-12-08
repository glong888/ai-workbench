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
import { piTokenPattern, type PiReport } from "@/lib/pi-connector";
import { SUB2API_MONEY_SCALE } from "@/lib/sub2api";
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

function sampleReport(sampledAt: string, eventId: string): PiReport {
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
        date: "2026-12-07",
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

    const now = Date.parse("2026-12-07T22:00:00+08:00");
    expect(hasActivePiToken(token, now)).toBe(true);

    const report = sampleReport("2026-12-07T13:59:00.000Z", "11111111-1111-4111-8111-111111111111");
    expect(recordPiReport(token, report, now)).toBe("stored");
    // Replaying the same eventId / timestamp is ignored
    expect(recordPiReport(token, report, now + 1000)).toBe("ignored");

    const connectors = readPiConnectors(userId);
    expect(connectors[0].report?.usage).toHaveLength(1);
    expect(connectors[0].report?.summary.ignoredProviders).toEqual([{ provider: "my-relay", sessions: 1 }]);

    const meta = readUserPiAnalyticsMeta(userId);
    expect(meta.hasData).toBe(true);
    expect(meta.firstDate).toBe("2026-12-07");

    const days = readUserPiAnalyticsDays(userId, "2026-12-07", "2026-12-07");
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

    const overview = summarizeUsage("2026-12-07", [], [], [], [], [], [], days);
    expect(overview.hasPi).toBe(true);
    const dayPeriod = overview.periods.find((p) => p.period === "day")!;
    expect(dayPeriod.requests).toBe(20);
    expect(dayPeriod.tokens).toBe(25_415_000);
    expect(dayPeriod.pi).toEqual({ requests: 20, tokens: 25_415_000, costUsd: 0.42 });
    expect(dayPeriod.activeSources).toContain("Pi Agent");

    const team = readTeamPiUsageByUser("2026-12-07", "2026-12-07");
    expect(team.get(userId)).toEqual({
      requests: 20,
      tokens: 25_415_000,
      costUsd: 0.42,
      dates: ["2026-12-07"],
    });

    const siteBoard = readSiteModelUsage("day", "2026-12-07", "2026-12-07");
    expect(siteBoard.rows).toHaveLength(1);
    expect(siteBoard.rows[0]).toMatchObject({
      model: "claude-sonnet-4-5",
      requests: 20,
      tokens: 25_415_000,
      sources: ["pi"],
    });
    expect(siteBoard.rows[0].costs.USD).toBe(Math.round(0.42 * SUB2API_MONEY_SCALE));

    // Disabling user (non-admin id > 1) revokes Pi token and hides from team & model board
    const user2 = await setLogin("pimember2", "StrongPass123!", false);
    const issued2 = issuePiConnector(user2, "local");
    expect(recordPiReport(issued2.token, sampleReport("2026-12-07T14:00:00.000Z", "22222222-2222-4222-8222-222222222222"), now)).toBe("stored");
    expect(hasActivePiToken(issued2.token, now)).toBe(true);
    setUserDisabled(user2, true);
    expect(hasActivePiToken(issued2.token, now)).toBe(false);
    expect(readTeamPiUsageByUser("2026-12-07", "2026-12-07").has(user2)).toBe(false);

    revokePiConnector(userId, "local");
    expect(hasActivePiToken(token, now)).toBe(false);
  });

  it("overwrites daily rows idempotently per device and aggregates across devices", async () => {
    const userId = await setLogin("pimulti", "StrongPass123!", false);
    const { token } = issuePiConnector(userId, "local");
    const now = Date.parse("2026-12-07T22:00:00+08:00");

    const first = sampleReport("2026-12-07T13:59:00.000Z", "33333333-3333-4333-8333-333333333333");
    expect(recordPiReport(token, first, now)).toBe("stored");
    // Same device re-uploads a corrected full-window snapshot: rows are replaced, not added.
    const corrected = sampleReport("2026-12-07T14:05:00.000Z", "44444444-4444-4444-8444-444444444444");
    corrected.usage![0].requests = 30;
    corrected.usage![0].totalTokens = 30_000_000;
    expect(recordPiReport(token, corrected, now + 60_000)).toBe("stored");
    expect(readUserPiAnalyticsDays(userId, "2026-12-07", "2026-12-07")[0].requests).toBe(30);

    // A second device adds its own rows for the same day.
    const otherDevice = sampleReport("2026-12-07T14:10:00.000Z", "55555555-5555-4555-8555-555555555555");
    otherDevice.deviceId = "pi-laptop";
    otherDevice.usage![0].requests = 5;
    otherDevice.usage![0].uncachedInputTokens = 500_000;
    otherDevice.usage![0].cachedInputTokens = 400_000;
    otherDevice.usage![0].cacheWriteTokens = 0;
    otherDevice.usage![0].outputTokens = 100_000;
    otherDevice.usage![0].totalTokens = 1_000_000;
    otherDevice.usage![0].estimatedCostUsd = null;
    expect(recordPiReport(token, otherDevice, now + 120_000)).toBe("stored");
    const days = readUserPiAnalyticsDays(userId, "2026-12-07", "2026-12-07");
    expect(days[0].requests).toBe(35);
    expect(days[0].tokens).toBe(31_000_000);
  });
});
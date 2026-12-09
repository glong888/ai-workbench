import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  closeIdentity,
  hasActiveDshToken,
  issueDshConnector,
  readDshConnectors,
  recordDshReport,
  revokeDshConnector,
  setLogin,
  setUserDisabled,
} from "@/db/identity";
import {
  readTeamDshUsageByUser,
  readUserDshAnalyticsDays,
  readUserDshAnalyticsMeta,
} from "@/db/dsh-usage";
import { readSiteModelUsage } from "@/db/site-model-usage";
import { closeDb } from "@/db/client";
import { dshTokenPattern, type DshReport } from "@/lib/dsh-connector";
import { SUB2API_MONEY_SCALE } from "@/lib/sub2api";
import { summarizeUsage } from "@/lib/usage-overview";

let dataDir = "";

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "aiw-dsh-db-"));
  process.env.AIW_DATA_DIR = dataDir;
  process.env.AIW_DSH_CONNECTOR_ENABLED = "true";
  closeDb();
  closeIdentity();
});

afterEach(() => {
  closeDb();
  closeIdentity();
  delete process.env.AIW_DATA_DIR;
  delete process.env.AIW_DSH_CONNECTOR_ENABLED;
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
});

function sampleReport(sampledAt: string, eventId: string): DshReport {
  return {
    version: 1,
    mode: "local",
    eventId,
    sampledAt,
    deviceId: "dsh-win11-pc",
    device: { hostname: "WIN11-PC", platform: "win32-10.0", appVersion: null },
    summary: {
      windowDays: 31,
      sessionsScanned: 5,
      sessionsIncluded: 3,
      sessionsIgnored: 2,
      allowedProviders: ["deepseek-official"],
      ignoredProviders: [{ provider: "sub2api-relay", sessions: 2 }],
      estimatedCostTodayCny: 1.25,
      estimatedCostWindowCny: 3.75,
    },
    usage: [
      {
        date: "2026-12-07",
        provider: "deepseek-official",
        model: "deepseek-flash",
        requests: 20,
        uncachedInputTokens: 250_000,
        cachedInputTokens: 25_000_000,
        cacheWriteTokens: 0,
        outputTokens: 125_000,
        totalTokens: 25_375_000,
        estimatedCostCny: 1.25,
      },
    ],
  };
}

describe("DeepSeek Harness connector storage and site analytics", () => {
  it("stores snapshots, feeds analytics/overview/team/model board, and revokes on disable", async () => {
    const userId = await setLogin("dshuser", "StrongPass123!", false);
    const { token } = issueDshConnector(userId, "local");
    expect(token).toMatch(dshTokenPattern);

    const now = Date.parse("2026-12-07T22:00:00+08:00");
    expect(hasActiveDshToken(token, now)).toBe(true);

    const report = sampleReport("2026-12-07T13:59:00.000Z", "11111111-1111-4111-8111-111111111111");
    expect(recordDshReport(token, report, now)).toBe("stored");
    // Replaying the same eventId / timestamp is ignored
    expect(recordDshReport(token, report, now + 1000)).toBe("ignored");

    const connectors = readDshConnectors(userId);
    expect(connectors[0].report?.usage).toHaveLength(1);
    expect(connectors[0].report?.summary.ignoredProviders).toEqual([{ provider: "sub2api-relay", sessions: 2 }]);

    const meta = readUserDshAnalyticsMeta(userId);
    expect(meta.hasData).toBe(true);
    expect(meta.firstDate).toBe("2026-12-07");

    const days = readUserDshAnalyticsDays(userId, "2026-12-07", "2026-12-07");
    expect(days).toHaveLength(1);
    expect(days[0].requests).toBe(20);
    expect(days[0].tokens).toBe(25_375_000);
    expect(days[0].currency).toBe("CNY");
    expect(days[0].actualCost).toBe(Math.round(1.25 * SUB2API_MONEY_SCALE));
    expect(days[0].models[0]).toMatchObject({
      model: "deepseek-flash",
      cacheReadTokens: 25_000_000,
      outputTokens: 125_000,
    });

    const overview = summarizeUsage("2026-12-07", [], [], [], [], [], days);
    expect(overview.hasDsh).toBe(true);
    const dayPeriod = overview.periods.find((p) => p.period === "day")!;
    expect(dayPeriod.requests).toBe(20);
    expect(dayPeriod.tokens).toBe(25_375_000);
    expect(dayPeriod.dsh).toEqual({ requests: 20, tokens: 25_375_000, costCny: 1.25 });
    expect(dayPeriod.activeSources).toContain("DeepSeek Harness");

    const team = readTeamDshUsageByUser("2026-12-07", "2026-12-07");
    expect(team.get(userId)).toEqual({
      requests: 20,
      tokens: 25_375_000,
      costCny: 1.25,
      dates: ["2026-12-07"],
    });

    const siteBoard = readSiteModelUsage("day", "2026-12-07", "2026-12-07");
    expect(siteBoard.rows).toHaveLength(1);
    expect(siteBoard.rows[0]).toMatchObject({
      model: "deepseek-flash",
      requests: 20,
      tokens: 25_375_000,
      sources: ["dsh"],
    });
    expect(siteBoard.rows[0].costs).toEqual({});
    expect(siteBoard.rows[0].estimatedCosts.CNY).toBe(Math.round(1.25 * SUB2API_MONEY_SCALE));

    // Disabling user (non-admin id > 1) revokes DSH token and hides from team & model board
    const user2 = await setLogin("dshmember2", "StrongPass123!", false);
    const issued2 = issueDshConnector(user2, "local");
    expect(recordDshReport(issued2.token, sampleReport("2026-12-07T14:00:00.000Z", "22222222-2222-4222-8222-222222222222"), now)).toBe("stored");
    expect(hasActiveDshToken(issued2.token, now)).toBe(true);
    setUserDisabled(user2, true);
    expect(hasActiveDshToken(issued2.token, now)).toBe(false);
    expect(readTeamDshUsageByUser("2026-12-07", "2026-12-07").has(user2)).toBe(false);

    revokeDshConnector(userId, "local");
    expect(hasActiveDshToken(token, now)).toBe(false);
  });
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  closeIdentity,
  issueWorkbuddyConnector,
  readWorkbuddyConnectors,
  recordWorkbuddyReport,
  revokeWorkbuddyConnector,
  setLogin,
} from "@/db/identity";
import {
  readTeamWorkbuddyUsageByUser,
  readUserWorkbuddyAnalyticsDays,
  readUserWorkbuddyAnalyticsMeta,
  readWorkbuddySnapshotRows,
} from "@/db/workbuddy-usage";
import { summarizeUsage } from "@/lib/usage-overview";
import { dateInTimezone } from "@/lib/time";
import { ANALYTICS_TIMEZONE } from "@/lib/usage-analytics";

let tempDir: string | null = null;
const originalDataDir = process.env.AIW_DATA_DIR;

afterEach(() => {
  closeIdentity();
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
    tempDir = null;
  }
  if (originalDataDir === undefined) delete process.env.AIW_DATA_DIR;
  else process.env.AIW_DATA_DIR = originalDataDir;
});

describe("workbuddy connector storage and aggregation", () => {
  it("merges multi-device rows by (date, model), enforces revocation, and feeds overview/team stats", async () => {
    tempDir = mkdtempSync(join(tmpdir(), "aiw-wb-test-"));
    process.env.AIW_DATA_DIR = tempDir;

    const userId = await setLogin("wbuser", "secret123");
    const { token } = issueWorkbuddyConnector(userId, "local");
    const now = Date.now();
    const today = dateInTimezone(new Date(now), ANALYTICS_TIMEZONE);
    const t1 = new Date(now - 5_000).toISOString();
    const t2 = new Date(now - 1_000).toISOString();

    const r1 = recordWorkbuddyReport(token, {
      version: 1,
      mode: "local",
      eventId: randomUUID(),
      sampledAt: t1,
      deviceId: "wb-laptop",
      device: { hostname: "laptop", platform: "win32-10.0", appVersion: null },
      quota: { planLabel: null, creditsToday: 1.5, creditsWindow: 1.5, windowDays: 31, contextTokens: 50_000, contextWindow: null },
      usage: [{
        date: today,
        model: "deepseek-v4.1-flash",
        requests: 4,
        inputTokens: 1000,
        cachedInputTokens: 400,
        outputTokens: 200,
        reasoningOutputTokens: 50,
        totalTokens: 1200,
        credits: 1.5,
      }],
    }, now);
    expect(r1).toBe("stored");

    // Second device reports the same day & model.
    const r2 = recordWorkbuddyReport(token, {
      version: 1,
      mode: "local",
      eventId: randomUUID(),
      sampledAt: t2,
      deviceId: "wb-desktop",
      device: { hostname: "desktop", platform: "win32-10.0", appVersion: null },
      quota: { planLabel: null, creditsToday: 2.0, creditsWindow: 2.0, windowDays: 31, contextTokens: 60_000, contextWindow: null },
      usage: [{
        date: today,
        model: "deepseek-v4.1-flash",
        requests: 6,
        inputTokens: 2000,
        cachedInputTokens: 600,
        outputTokens: 400,
        reasoningOutputTokens: 100,
        totalTokens: 2400,
        credits: 2.0,
      }],
    }, now);
    expect(r2).toBe("stored");

    // Snapshot backfill must aggregate across devices without duplicate (date, model) rows.
    const snapshotRows = readWorkbuddySnapshotRows(userId);
    expect(snapshotRows).toHaveLength(1);
    expect(snapshotRows[0]).toMatchObject({
      date: today,
      model: "deepseek-v4.1-flash",
      requests: 10,
      inputTokens: 3000,
      cachedInputTokens: 1000,
      outputTokens: 600,
      reasoningOutputTokens: 150,
      totalTokens: 3600,
      credits: 3.5,
    });

    const connectors = readWorkbuddyConnectors(userId);
    expect(connectors[0]?.report?.usage).toHaveLength(1);

    const meta = readUserWorkbuddyAnalyticsMeta(userId);
    expect(meta.hasData).toBe(true);
    expect(meta.firstDate).toBe(today);

    const team = readTeamWorkbuddyUsageByUser(today, today).get(userId);
    expect(team).toMatchObject({ requests: 10, tokens: 3600, dates: [today] });

    const wbDays = readUserWorkbuddyAnalyticsDays(userId, today, today);
    const overview = summarizeUsage(today, [], [], [], [], wbDays);
    expect(overview.hasWorkbuddy).toBe(true);
    const dayPeriod = overview.periods.find((p) => p.period === "day")!;
    expect(dayPeriod.requests).toBe(10);
    expect(dayPeriod.tokens).toBe(3600);
    expect(dayPeriod.activeSources).toContain("WorkBuddy");
    expect(dayPeriod.modelUsage.tokens[0]).toMatchObject({ name: "deepseek-v4.1-flash", amount: 3600 });

    // Revoking token immediately rejects further uploads.
    revokeWorkbuddyConnector(userId, "local");
    const afterRevoke = recordWorkbuddyReport(token, {
      version: 1,
      mode: "local",
      eventId: randomUUID(),
      sampledAt: new Date(now + 1000).toISOString(),
      deviceId: "wb-laptop",
      quota: { planLabel: null, creditsToday: null, creditsWindow: null, windowDays: 31, contextTokens: null, contextWindow: null },
      usage: [],
    }, now + 1000);
    expect(afterRevoke).toBe("unauthorized");
  });
});

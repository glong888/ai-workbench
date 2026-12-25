import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDb, getDb } from "@/db/client";
import { createAccount, getAccount } from "@/db/repositories";
import { syncAccount } from "@/lib/sync/runner";
import { inWorkspace } from "@/lib/workspace";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aiw-runner-"));
  vi.stubEnv("AIW_DATA_DIR", dir);
  vi.stubEnv("AIW_MASTER_KEY", randomBytes(32).toString("base64"));
  vi.stubEnv("AIW_ALLOW_PRIVATE_HOSTS", "true");
  vi.stubEnv("AIW_TIMEZONE", "Asia/Shanghai");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-10T10:00:00+08:00"));
});

afterEach(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** A relay whose daily statistics endpoint is unavailable, so usage has to be estimated. */
function relayReports(quota: number, used: number | undefined) {
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.includes("/api/status")) return Response.json({ success: true, data: { quota_per_unit: 500_000 } });
    if (url.includes("/api/user/self")) return Response.json({ success: true, data: { quota, used_quota: used } });
    return Response.json({ success: false }, { status: 404 });
  });
}

function accountWithSample(sampledAt: string, balance = 100, used = 1000) {
  const { id } = createAccount({ name: "Relay", kind: "relay", adapter: "newapi", baseUrl: "http://127.0.0.1:9", credential: "fixture-key" });
  getDb().prepare("INSERT INTO usage_samples(account_id, sampled_at, balance_quota, used_quota) VALUES (?, ?, ?, ?)")
    .run(id, new Date(sampledAt).toISOString(), balance, used);
  return id;
}

async function syncedUsage(id: number) {
  expect(await syncAccount(id)).toMatchObject({ status: "partial" });
  return getAccount(id)!.usage;
}

describe("estimated daily usage", () => {
  it("uses the cumulative counter so a same-day top-up does not hide spending", () => inWorkspace(1, async () => {
    const id = accountWithSample("2026-12-09T23:55:00+08:00");
    relayReports(70, 1080); // spent 80, topped up 50
    expect(await syncedUsage(id)).toMatchObject({ consumedQuota: 80, source: "estimate" });
  }));

  it("falls back to the balance when the site reports no counter", () => inWorkspace(1, async () => {
    const id = accountWithSample("2026-12-09T23:55:00+08:00");
    relayReports(70, undefined);
    expect(await syncedUsage(id)).toMatchObject({ consumedQuota: 30, source: "estimate" });
  }));

  it("does not charge a multi-day sync gap to today and counts from today's first sample", () => inWorkspace(1, async () => {
    const id = accountWithSample("2026-12-05T10:00:00+08:00");
    relayReports(20, 1080);
    expect(await syncedUsage(id)).toMatchObject({ consumedQuota: null, source: "unknown" });

    vi.setSystemTime(new Date("2026-12-10T12:00:00+08:00"));
    relayReports(15, 1085);
    expect(await syncedUsage(id)).toMatchObject({ consumedQuota: 5, source: "estimate" });
  }));

  it("still accepts the previous sample when the account syncs once a day", () => inWorkspace(1, async () => {
    getDb().prepare("INSERT INTO settings(key, value) VALUES ('syncIntervalMinutes', '1440')").run();
    const id = accountWithSample("2026-12-09T10:00:00+08:00");
    relayReports(60, 1040);
    expect(await syncedUsage(id)).toMatchObject({ consumedQuota: 40, source: "estimate" });
  }));
});

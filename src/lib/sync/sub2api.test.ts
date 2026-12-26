import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as createAccount } from "@/app/api/accounts/route";
import { PATCH as editAccount } from "@/app/api/accounts/[id]/route";
import { POST as probeAccount } from "@/app/api/accounts/[id]/probe/route";
import { closeDb, getDb } from "@/db/client";
import { acquireSyncLock, archiveAccount, claimSyncRequest, createAccount as insertAccount, getAccount, getCredential, latestSyncRequest, pendingSyncRequests, queueSyncRequest, releaseSyncLock, requeueSyncRequest } from "@/db/repositories";
import { GET as getAnalytics } from "@/app/api/usage-analytics/route";
import { readAnalyticsDays } from "@/db/usage-analytics";
import { closeIdentity, login, setLogin } from "@/db/identity";
import { fetchJson, fetchJsonExternal } from "@/lib/adapters/http";
import { syncAccount } from "@/lib/sync/runner";
import { todayInTimezone } from "@/lib/time";
import { ANALYTICS_TIMEZONE, shiftUsageDate } from "@/lib/usage-analytics";

const sandbox = vi.hoisted(() => ({ dir: "" }));
vi.mock("@/lib/paths", () => ({
  dataDirectory: () => sandbox.dir,
  dataRoot: () => sandbox.dir,
  hardenSqlitePermissions: () => {},
}));
vi.mock("@/lib/adapters/http", { spy: true });
const fetchMock = vi.mocked(fetchJson);

const origin = "http://localhost:3100";
let cookie: string;
function request(method: string, body?: unknown) {
  return new Request(`${origin}/api/accounts`, { method, headers: { origin, host: "localhost:3100", cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
}

async function createRelay() {
  const response = await createAccount(request("POST", { name: "Relay fixture", kind: "relay", adapter: "sub2api", baseUrl: "https://relay.example/v1", credential: "sk-fixture-1234" }));
  expect(response.status).toBe(201);
  return (await response.json()).account.id as number;
}

beforeEach(async () => {
  sandbox.dir = mkdtempSync(join(tmpdir(), "aiw-sub2api-test-"));
  vi.stubEnv("AIW_MASTER_KEY", randomBytes(32).toString("base64"));
  await setLogin("tester", "fixture-password-only");
  const result = await login("tester", "fixture-password-only");
  if (result.status !== "ok") throw new Error("Fixture login failed");
  cookie = `aiw_session=${result.token}`;
});

afterEach(() => {
  closeDb();
  closeIdentity();
  rmSync(sandbox.dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe("Sub2API sync and account routes", () => {
  it("encrypts the Key, schedules the first sync, probes, and retains the last snapshot on failure", async () => {
    const id = await createRelay();
    expect(pendingSyncRequests()).toEqual([expect.objectContaining({ account_id: id, status: "queued" })]);
    expect(getAccount(id)).toMatchObject({ baseUrl: "https://relay.example", credentialHint: "1234", credentialKind: "model_key" });
    expect(getDb().prepare("SELECT ciphertext FROM credentials").get()?.ciphertext).not.toContain("sk-fixture-1234");

    const data = { isValid: true, mode: "unrestricted", unit: "USD", balance: 17.5, usage: { today: { actual_cost: 0.03 } }, daily_usage: [] };
    fetchMock.mockResolvedValue({ status: 200, data });
    const probe = await probeAccount(request("POST"), { params: Promise.resolve({ id: String(id) }) });
    expect(probe.status).toBe(200);
    expect(getAccount(id)?.sub2apiUsage).toBeNull();
    expect((await syncAccount(id, "worker")).status).toBe("ok");
    const last = getAccount(id)?.sub2apiUsage;
    expect(last).toMatchObject({ snapshot: { walletBalance: 1750000000, today: { actualCost: 3000000 } }, status: "ok" });
    expect(getAccount(id)?.usage).toBeNull();

    fetchMock.mockResolvedValue({ status: 503, data: null });
    expect((await syncAccount(id)).status).toBe("error");
    expect(getAccount(id)?.sub2apiUsage).toEqual({ ...last, status: "error" });
  });

  it("requires a new credential when switching destination and clears a replaced Key's snapshot", async () => {
    const id = await createRelay();
    const context = { params: Promise.resolve({ id: String(id) }) };
    fetchMock.mockResolvedValue({ status: 200, data: { isValid: true, usage: { total: { requests: 3 } } } });
    expect((await syncAccount(id)).status).toBe("partial");

    const rename = await editAccount(request("PATCH", { name: "Renamed" }), context);
    expect(rename.status).toBe(200);
    expect(getAccount(id)?.sub2apiUsage?.snapshot?.total?.requests).toBe(3);

    const blocked = await editAccount(request("PATCH", { baseUrl: "https://second.example/v1" }), context);
    expect(blocked.status).toBe(400);
    expect(getAccount(id)?.baseUrl).toBe("https://relay.example");

    const changed = await editAccount(request("PATCH", { baseUrl: "https://second.example/v1", credential: "sk-fixture-5678", replaceSource: true }), context);
    expect(changed.status).toBe(200);
    const newId = (await changed.json()).account.id;
    expect(getAccount(id)).toBeNull();
    expect(getAccount(newId)).toMatchObject({ baseUrl: "https://second.example", sub2apiUsage: null });
    expect(getCredential(newId)?.secret).toBe("sk-fixture-5678");
  });

  it("backfills daily totals and verified single-day models, then retains history and isolates accounts", async () => {
    const id = await createRelay();
    const otherId = await createRelay();
    const glm = insertAccount({ name: "GLM fixture", kind: "relay", adapter: "glmcoding" });
    const today = todayInTimezone(ANALYTICS_TIMEZONE);
    const old = shiftUsageDate(today, -65);
    const snapshot = { isValid: true, unit: "USD", usage: { today: { requests: 2 } } };
    const oldDay = { date: old, requests: 1, total_tokens: 20, actual_cost: 0.00000123 };
    const todayRow = { date: today, requests: 2, total_tokens: 60, cost: 10 };
    const queries: string[] = [];
    let firstRun = true;
    let matches = true;
    fetchMock.mockImplementation(async (url) => {
      const q = new URL(url).searchParams;
      const start = q.get("start_date");
      const end = q.get("end_date");
      if (!start) return { status: 200, data: snapshot };
      expect(q.get("timezone")).toBe(ANALYTICS_TIMEZONE);
      queries.push(`${q.get("days")}:${start}:${end}`);
      const data = { ...snapshot, daily_usage: firstRun ? [oldDay, todayRow] : [{ ...todayRow, requests: 3 }] };
      const model_stats = start !== end ? [{ model: "range-total", requests: 3 }] : start === old
        ? [{ model: "historic", requests: 1, total_tokens: 20, actual_cost: 0.00000123, cache_read_tokens: 4 }]
        : [{ model: "current", requests: matches ? 2 : 999, total_tokens: 60, cost: 10, output_tokens: 0 }];
      return { status: 200, data: { ...data, model_stats } };
    });
    expect((await syncAccount(id)).status).toBe("ok");
    expect(queries).toEqual(expect.arrayContaining([`90:${shiftUsageDate(today, -89)}:${today}`, `90:${old}:${old}`, `90:${today}:${today}`]));
    expect(readAnalyticsDays(id, old, today)).toEqual([
      expect.objectContaining({ date: old, actualCost: 123, modelsCurrent: true, modelsCheckedOn: today, models: [expect.objectContaining({ model: "historic", actualCost: 123, cacheReadTokens: 4 })] }),
      expect.objectContaining({ date: today, actualCost: null, modelsCurrent: true, models: [expect.objectContaining({ model: "current", actualCost: null, outputTokens: 0, inputTokens: null })] }),
    ]);
    queries.length = 0;
    firstRun = false;
    matches = false;
    expect(await syncAccount(id)).toMatchObject({ status: "partial", message: expect.stringContaining("部分模型明细") });
    expect(queries).toEqual([`7:${shiftUsageDate(today, -6)}:${today}`, `90:${today}:${today}`]);
    expect(readAnalyticsDays(id, old, today)).toMatchObject([{ date: old, modelsCurrent: true }, { date: today, requests: 3, modelsCurrent: false, modelsCheckedOn: today, models: [{ model: "current", requests: 2 }] }]);
    expect(getAccount(id)?.sub2apiUsage?.status).toBe("ok");
    archiveAccount(id);
    const report = (id: number, date: string) => getAnalytics(new Request(`${origin}/api/usage-analytics?account=${id}&period=day&date=${date}`, { headers: { cookie } }));
    const archived = await (await report(id, old)).json();
    expect(archived.accounts).toEqual(expect.arrayContaining([expect.objectContaining({ id, archived: true, canRefresh: false })]));
    expect(archived.days).toMatchObject([{ date: old, models: [{ model: "historic" }] }]);
    expect(JSON.stringify(archived)).not.toContain("sk-fixture");
    expect((await (await report(otherId, old)).json()).days).toEqual([]);
    expect((await report(glm.id, old)).status).toBe(404);
    expect((await report(id, "2026-02-30")).status).toBe(400);
    expect((await getAnalytics(new Request(`${origin}/api/usage-analytics?period=constructor`, { headers: { cookie } }))).status).toBe(400);
  });
});

describe("GLM quota sync", () => {
  it("ignores legacy snapshots, preserves a valid snapshot on failure, and clears absent windows on success", async () => {
    const { id } = insertAccount({ name: "GLM fixture", kind: "relay", adapter: "glmcoding", credential: "glm-fixture-1234" });
    getDb().prepare("INSERT INTO usage_daily(account_id, usage_date, rolling_percent, updated_at) VALUES (?, ?, 99, ?)").run(id, todayInTimezone(), new Date().toISOString());
    expect(getAccount(id)).toMatchObject({ usage: null, glmCodingUsage: null });

    const fiveHour = { type: "TOKENS_LIMIT", unit: 3, number: 5, percentage: 4 };
    const weekly = { type: "TOKENS_LIMIT", unit: 6, number: 1, percentage: 1 };
    const mcp = { type: "TIME_LIMIT", unit: 5, number: 1, usage: 1000, remaining: 873 };
    // Each successful quota fetch also requests optional model history. Keep
    // that follow-up offline and exercise the non-fatal history error path.
    vi.mocked(fetchJsonExternal).mockResolvedValue({ status: 503, data: null });
    const respond = (...limits: unknown[]) => vi.mocked(fetchJsonExternal).mockResolvedValueOnce({ status: 200, data: { code: 200, success: true, data: { limits } } });
    respond(mcp, fiveHour, weekly);
    expect((await syncAccount(id)).status).toBe("ok");
    const last = getAccount(id)?.glmCodingUsage;
    expect(last).toMatchObject({ status: "ok", snapshot: { fiveHour: { usedPercent: 4 }, weekly: { usedPercent: 1 }, mcp: { remaining: 873 } } });
    expect(getAccount(id)?.usage).toBeNull();

    vi.mocked(fetchJsonExternal).mockResolvedValueOnce({ status: 503, data: null });
    expect((await syncAccount(id)).status).toBe("error");
    expect(getAccount(id)?.glmCodingUsage).toEqual({ ...last, status: "error" });

    respond(fiveHour);
    expect((await syncAccount(id)).status).toBe("partial");
    expect(getAccount(id)?.glmCodingUsage).toMatchObject({ status: "partial", snapshot: { weekly: null, mcp: null } });
    expect(getDb().prepare("SELECT count(*) AS total FROM usage_daily WHERE account_id = ?").get(id)?.total).toBe(1);

    const changed = await editAccount(request("PATCH", { credential: "glm-fixture-5678" }), { params: Promise.resolve({ id: String(id) }) });
    expect(changed.status).toBe(200);
    expect(getAccount(id)?.glmCodingUsage).toBeNull();
    expect(pendingSyncRequests()).toEqual([expect.objectContaining({ account_id: id, status: "queued" })]);
  });

  it("can return a busy manual refresh to the queue without marking it done", async () => {
    const { id } = insertAccount({ name: "GLM fixture", kind: "relay", adapter: "glmcoding" });
    const requestId = queueSyncRequest(id);
    expect(claimSyncRequest(requestId)).toBe(true);
    expect(acquireSyncLock(id)).toBe(true);
    expect((await syncAccount(id)).status).toBe("busy");
    requeueSyncRequest(requestId);
    expect(latestSyncRequest(requestId)).toMatchObject({ status: "queued", finished_at: null });
    releaseSyncLock(id);
    expect(claimSyncRequest(requestId)).toBe(true);
  });
});

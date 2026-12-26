import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as createAccount } from "@/app/api/accounts/route";
import { GET as getAccountRoute, PATCH as editAccount, DELETE as deleteAccount } from "@/app/api/accounts/[id]/route";
import { POST as probeAccount } from "@/app/api/accounts/[id]/probe/route";
import { POST as probeDraftAccount } from "@/app/api/accounts/probe-draft/route";
import { POST as refreshAccount } from "@/app/api/accounts/[id]/refresh/route";
import { POST as createSubscriptionRoute } from "@/app/api/subscriptions/route";
import { PATCH as editSubscriptionRoute } from "@/app/api/subscriptions/[id]/route";
import { closeDb, getDb } from "@/db/client";
import { closeIdentity, login, setLogin } from "@/db/identity";
import {
  acquireSyncLock,
  addUsageSample,
  createSubscription,
  listAccounts,
  listSubscriptions,
  saveManualAccountUsage,
  getAccount,
  getCredential,
  pendingSyncRequests,
  releaseSyncLock,
  upsertDailyUsage,
} from "@/db/repositories";
import { readMonthBill } from "@/db/finance";
import { lastUsageScan, readAnalyticsDays, saveUsageScan, saveUsageModels } from "@/db/usage-analytics";
import { fetchJson } from "@/lib/adapters/http";
import { sanitizeAdapterError } from "@/lib/adapters/newapi";
import { syncAccount } from "@/lib/sync/runner";
import { inWorkspace } from "@/lib/workspace";

vi.mock("@/lib/adapters/http", { spy: true });
const fetchMock = vi.mocked(fetchJson);

const origin = "http://localhost:3100";
let dir: string;
let cookie: string;

function req(path: string, method: string, body?: unknown, customOrigin = origin) {
  return new Request(`${origin}${path}`, {
    method,
    headers: { origin: customOrigin, host: "localhost:3100", cookie, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "aiw-accounts-sec-"));
  vi.stubEnv("AIW_DATA_DIR", dir);
  vi.stubEnv("AIW_MASTER_KEY", randomBytes(32).toString("base64"));
  await setLogin("tester", "fixture-password-only");
  const result = await login("tester", "fixture-password-only");
  if (result.status !== "ok") throw new Error("login failed");
  cookie = `aiw_session=${result.token}`;
});

afterEach(() => {
  closeDb();
  closeIdentity();
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe("Account credential boundaries, switching, locks, and API hardening", () => {
  it("rejects custom baseUrl for fixed/manual adapters, official kind bypass, short credentials, and cross-origin", async () => {
    expect((await createAccount(req("/api/accounts", "POST", { name: "Bad origin", kind: "relay", adapter: "manual" }, "https://evil.example"))).status).toBe(403);
    expect((await createAccount(req("/api/accounts", "POST", { name: "GLM evil", kind: "relay", adapter: "glmcoding", baseUrl: "https://evil.example", credential: "glm-secret-1234" }))).status).toBe(400);
    expect((await createAccount(req("/api/accounts", "POST", { name: "Go evil", kind: "relay", adapter: "opencodego", baseUrl: "https://evil.example", credential: "go-secret-1234" }))).status).toBe(400);
    expect((await createAccount(req("/api/accounts", "POST", { name: "Manual URL", kind: "relay", adapter: "manual", baseUrl: "https://evil.example" }))).status).toBe(400);
    expect((await createAccount(req("/api/accounts", "POST", { name: "Manual key", kind: "relay", adapter: "manual", credential: "secret-1234" }))).status).toBe(400);
    expect((await createAccount(req("/api/accounts", "POST", { name: "Official bypass", kind: "official", adapter: "newapi" }))).status).toBe(400);
    expect((await createAccount(req("/api/accounts", "POST", { name: "Short key", kind: "relay", adapter: "newapi", baseUrl: "https://relay.example", credential: "abc" }))).status).toBe(400);

    const oversized = await createAccount(req("/api/accounts", "POST", { name: "Big", kind: "relay", adapter: "manual", extra: "x".repeat(20_000) }));
    expect(oversized.status).toBe(400);

    const badZod = await createAccount(req("/api/accounts", "POST", { name: "", kind: "invalid" }));
    expect(badZod.status).toBe(400);
    const badZodJson = await badZod.json() as { error: string };
    expect(badZodJson.error).not.toContain('"code"');
  });

  it("requires fresh credentials on newapi/oneapi baseUrl change, isolates samples/usage, and purges credentials when switching to manual", async () => {
    const created = await createAccount(req("/api/accounts", "POST", {
      name: "NewAPI Relay",
      kind: "relay",
      adapter: "newapi",
      baseUrl: "https://old.example",
      credential: "newapi-secret-old",
    }));
    expect(created.status).toBe(201);
    const id = (await created.json()).account.id as number;
    const ctx = { params: Promise.resolve({ id: String(id) }) };

    inWorkspace(1, () => {
      addUsageSample(id, 100_000, 10_000);
      upsertDailyUsage({
        accountId: id, usageDate: "2026-11-20", consumedQuota: 500, balanceQuota: 99_500,
        planRemainingQuota: null, planResetAt: null, rollingPercent: null, rollingResetAt: null,
        weeklyPercent: null, weeklyResetAt: null, planTier: null, source: "stat", status: "ok",
      });
    });

    // Updating credentialKind alone persists without requiring re-entering secret.
    const kindChange = await editAccount(req(`/api/accounts/${id}`, "PATCH", { credentialKind: "model_key" }), ctx);
    expect(kindChange.status).toBe(200);
    expect(inWorkspace(1, () => getCredential(id)?.kind)).toBe("model_key");

    const move = { baseUrl: "https://new.example", credential: "newapi-secret-new" };
    expect((await editAccount(req(`/api/accounts/${id}`, "PATCH", move), ctx)).status).toBe(409);
    expect(inWorkspace(1, () => getAccount(id)?.baseUrl)).toBe("https://old.example");
    const moved = await editAccount(req(`/api/accounts/${id}`, "PATCH", { ...move, replaceSource: true }), ctx);
    expect(moved.status).toBe(200);
    const movedId = (await moved.json()).account.id;
    const movedCtx = { params: Promise.resolve({ id: String(movedId) }) };
    inWorkspace(1, () => {
      expect(getAccount(id)).toBeNull();
      expect(getCredential(id)).toBeNull();
      expect(getAccount(movedId)?.baseUrl).toBe("https://new.example");
      expect(getCredential(movedId)?.secret).toBe("newapi-secret-new");
      for (const table of ["usage_samples", "usage_daily"]) {
        const count = getDb().prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE account_id = ?`);
        expect(count.get(id)?.n).toBe(1);
        expect(count.get(movedId)?.n).toBe(0);
      }
    });
    const glm = { adapter: "glmcoding", credential: "glm-secret-1111", replaceSource: true };
    expect((await editAccount(req(`/api/accounts/${movedId}`, "PATCH", { ...glm, baseUrl: "https://evil.example" }), movedCtx)).status).toBe(400);
    const toGlm = await editAccount(req(`/api/accounts/${movedId}`, "PATCH", glm), movedCtx);
    expect(toGlm.status).toBe(200);
    const glmId = (await toGlm.json()).account.id;
    expect(inWorkspace(1, () => getAccount(glmId))).toMatchObject({ adapter: "glmcoding", baseUrl: null, credentialHint: "1111" });
    const toManual = await editAccount(req(`/api/accounts/${glmId}`, "PATCH", { adapter: "manual", replaceSource: true }), { params: Promise.resolve({ id: String(glmId) }) });
    expect(toManual.status).toBe(200);
    expect((await toManual.json()).account).toMatchObject({ adapter: "manual", baseUrl: null, credentialHint: null });
    expect(inWorkspace(1, () => getCredential(glmId))).toBeNull();
    expect(inWorkspace(1, () => getDb().prepare("SELECT COUNT(*) AS n FROM credentials").get()?.n)).toBe(0);
  });

  it("resets Sub2API sync cursor on key rotation, isolates history on baseUrl change, and allows switching Sub2API to manual", async () => {
    const created = await createAccount(req("/api/accounts", "POST", {
      name: "Sub2API Site A",
      kind: "relay",
      adapter: "sub2api",
      baseUrl: "https://site-a.example/v1",
      credential: "sk-site-a-1234",
    }));
    expect(created.status).toBe(201);
    const id = (await created.json()).account.id as number;
    const ctx = { params: Promise.resolve({ id: String(id) }) };

    inWorkspace(1, () => {
      saveUsageScan(id, [{ date: "2026-11-19", requests: 5, tokens: 100, actualCost: 500, currency: "USD" }], "2026-11-20", "2026-11-20T00:00:00Z");
      expect(lastUsageScan(id)).toBe("2026-11-20");
    });

    // Rotating key on SAME site clears sync cursor (triggers 90-day rescan) while keeping older history.
    const rotated = await editAccount(req(`/api/accounts/${id}`, "PATCH", { credential: "sk-site-a-5678" }), ctx);
    expect(rotated.status).toBe(200);
    inWorkspace(1, () => {
      expect(lastUsageScan(id)).toBeUndefined();
      expect(readAnalyticsDays(id, "2026-11-01", "2026-11-30")).toHaveLength(1);
    });

    const bill = () => inWorkspace(1, () => readMonthBill("2026-11", "2026-11-30").currencies);
    inWorkspace(1, () => {
      const day = { date: "2026-11-19", requests: 5, tokens: 100, actualCost: 500, currency: "USD" };
      saveUsageModels(id, day.date, day, [{ ...day, model: "original", inputTokens: 80, outputTokens: 20, cacheCreationTokens: 0, cacheReadTokens: 0 }], day.date, "2026-11-20T00:00:00Z");
    });
    inWorkspace(1, () => {
      createSubscription({ name: "Linked", accountId: id, autoRenew: true, priceMinor: 100, currency: "USD", billingCycle: "monthly", renewDate: null, manualUsed: "", notes: "" });
      expect(getAccount(id)).toEqual(listAccounts()[0]);
    });
    const original = bill();
    const { impact } = await (await getAccountRoute(req(`/api/accounts/${id}?impact=1`, "GET"), ctx)).json();
    expect(impact).toMatchObject({ subscriptions: 1, days: 1, firstDate: "2026-11-19", lastDate: "2026-11-19" });
    const move = () => editAccount(req(`/api/accounts/${id}`, "PATCH", { baseUrl: "https://site-b.example/v1", credential: "sk-site-b-9999", replaceSource: true }), ctx);
    inWorkspace(1, () => getDb().exec("CREATE TRIGGER simulate_failure BEFORE INSERT ON accounts BEGIN SELECT RAISE(ABORT, 'failed'); END;"));
    expect((await move()).status).toBe(400);
    expect(inWorkspace(1, () => getCredential(id)?.secret)).toBe("sk-site-a-5678");
    expect(inWorkspace(1, () => getAccount(id))).not.toBeNull();
    inWorkspace(1, () => getDb().exec("DROP TRIGGER simulate_failure"));
    const switchedSite = await move();
    expect(switchedSite.status).toBe(200);
    const newId = (await switchedSite.json()).account.id;
    expect(newId).not.toBe(id);
    expect((await move()).status).toBe(404);
    expect(bill()).toEqual(original);
    inWorkspace(1, () => {
      expect(getCredential(id)).toBeNull();
      expect(lastUsageScan(newId)).toBeUndefined();
      expect(listSubscriptions()).toMatchObject([{ name: "Linked", accountId: id }]);
      expect(readAnalyticsDays(newId, "2026-11-01", "2026-11-30")).toEqual([]);
      expect(readAnalyticsDays(id, "2026-11-01", "2026-11-30")).toMatchObject([{ models: [{ model: "original" }] }]);
      expect(pendingSyncRequests()).toMatchObject([{ account_id: newId }]);
    });
    const toManual = await editAccount(req(`/api/accounts/${newId}`, "PATCH", { adapter: "manual", replaceSource: true }), { params: Promise.resolve({ id: String(newId) }) });
    expect(toManual.status).toBe(200);
    expect((await toManual.json()).account).toMatchObject({ adapter: "manual", baseUrl: null, credentialHint: null });
    expect(inWorkspace(1, () => getCredential(newId))).toBeNull();
  });

  it("protects sync locks by owner token, redacts secrets on probe errors, deduplicates refreshes, and blocks manual refresh", async () => {
    const created = await createAccount(req("/api/accounts", "POST", {
      name: "Probe target",
      kind: "relay",
      adapter: "newapi",
      baseUrl: "https://relay.example",
      credential: "sk-super-secret-value-9999",
    }));
    const id = (await created.json()).account.id as number;
    const ctx = { params: Promise.resolve({ id: String(id) }) };

    // Lock owner isolation: wrong owner cannot release another owner's lock!
    expect(inWorkspace(1, () => acquireSyncLock(id, 90, "owner-a"))).toBe(true);
    expect(inWorkspace(1, () => acquireSyncLock(id, 90, "owner-b"))).toBe(false);
    inWorkspace(1, () => releaseSyncLock(id, "owner-b"));
    expect((await editAccount(req(`/api/accounts/${id}`, "PATCH", { credential: "sk-new-secret-8888" }), ctx)).status).toBe(409);
    inWorkspace(1, () => releaseSyncLock(id, "owner-a"));

    // Probe error redaction: secret and Bearer/sk- tokens are never returned to client.
    fetchMock.mockRejectedValueOnce(new Error("Upstream rejected Bearer sk-super-secret-value-9999 on https://relay.example"));
    const probed = await probeAccount(req(`/api/accounts/${id}/probe`, "POST"), ctx);
    expect(probed.status).toBe(400);
    const probeJson = await probed.json() as { error: string };
    expect(probeJson.error).not.toContain("sk-super-secret-value-9999");
    expect(probeJson.error).toContain("[已隐藏]");

    // Refresh deduplication: multiple refresh requests reuse existing queued request.
    const firstRefresh = await refreshAccount(req(`/api/accounts/${id}/refresh`, "POST"), ctx);
    const secondRefresh = await refreshAccount(req(`/api/accounts/${id}/refresh`, "POST"), ctx);
    expect(firstRefresh.status).toBe(200);
    expect(secondRefresh.status).toBe(200);
    const firstId = (await firstRefresh.json()).requestId as number;
    const secondId = (await secondRefresh.json()).requestId as number;
    expect(secondId).toBe(firstId);
    expect(inWorkspace(1, () => pendingSyncRequests(10)).filter((row) => Number(row.account_id) === id)).toHaveLength(1);

    // Manual account rejects both refresh and probe; cross-origin DELETE returns 403.
    const manualRes = await createAccount(req("/api/accounts", "POST", { name: "Manual", kind: "relay", adapter: "manual" }));
    const manualId = (await manualRes.json()).account.id as number;
    const manualCtx = { params: Promise.resolve({ id: String(manualId) }) };
    expect((await refreshAccount(req(`/api/accounts/${manualId}/refresh`, "POST"), manualCtx)).status).toBe(400);
    expect((await probeAccount(req(`/api/accounts/${manualId}/probe`, "POST"), manualCtx)).status).toBe(400);
    expect((await deleteAccount(req(`/api/accounts/${manualId}`, "DELETE", undefined, "https://evil.example"), manualCtx)).status).toBe(403);
  });

  it("returns friendly validation errors and 403 on cross-origin for subscriptions without leaking SQLite FK messages", async () => {
    expect((await createSubscriptionRoute(req("/api/subscriptions", "POST", { name: "Plan" }, "https://evil.example"))).status).toBe(403);

    const badFk = await createSubscriptionRoute(req("/api/subscriptions", "POST", { name: "Plan", accountId: 999999 }));
    expect(badFk.status).toBe(400);
    const badFkJson = await badFk.json() as { error: string };
    expect(badFkJson.error).not.toContain("FOREIGN KEY");
    expect(badFkJson.error).toContain("关联额度账户");

    const ok = await createSubscriptionRoute(req("/api/subscriptions", "POST", { name: "Plan" }));
    expect(ok.status).toBe(201);
    const subId = (await ok.json()).subscription.id as number;
    const badPatch = await editSubscriptionRoute(req(`/api/subscriptions/${subId}`, "PATCH", { accountId: 999999 }), { params: Promise.resolve({ id: String(subId) }) });
    expect(badPatch.status).toBe(400);
    expect((await badPatch.json() as { error: string }).error).not.toContain("FOREIGN KEY");
  });

  it("cancels queued syncs when switching to manual, prevents runner from corrupting manual usage status, and redacts secrets across 300-char boundary", async () => {
    const created = await createAccount(req("/api/accounts", "POST", {
      name: "Switch Target",
      kind: "relay",
      adapter: "newapi",
      baseUrl: "https://relay.example",
      credential: "zhipu-key-prefix.suffix-9876543210",
    }));
    const id = (await created.json()).account.id as number;
    const ctx = { params: Promise.resolve({ id: String(id) }) };
    expect(inWorkspace(1, () => pendingSyncRequests(10)).filter((r) => Number(r.account_id) === id)).toHaveLength(1);

    // A same-site credential rotation resets the estimation baseline but retains manual history.
    inWorkspace(1, () => addUsageSample(id, 900, 100));
    inWorkspace(1, () => {
      upsertDailyUsage({
        accountId: id, usageDate: new Date().toISOString().slice(0, 10), consumedQuota: 100, balanceQuota: 900,
        planRemainingQuota: null, planResetAt: null, rollingPercent: null, rollingResetAt: null,
        weeklyPercent: null, weeklyResetAt: null, planTier: null, source: "manual", status: "ok",
      });
    });
    expect((await editAccount(req(`/api/accounts/${id}`, "PATCH", { credential: "fixture-rotated" }), ctx)).status).toBe(200);
    expect(inWorkspace(1, () => getDb().prepare("SELECT COUNT(*) AS n FROM usage_samples").get()?.n)).toBe(0);
    expect(inWorkspace(1, () => getDb().prepare("SELECT consumed_quota FROM usage_daily WHERE account_id=?").get(id)?.consumed_quota)).toBe(100);
    const manual = await editAccount(req(`/api/accounts/${id}`, "PATCH", { adapter: "manual", replaceSource: true }), ctx);
    expect(manual.status).toBe(200);
    const manualId = (await manual.json()).account.id;
    expect(inWorkspace(1, () => pendingSyncRequests(10))).toHaveLength(0);
    inWorkspace(1, () => saveManualAccountUsage(manualId, { consumedQuota: 100, balanceQuota: 900, remainingQuota: null }));
    const outcome = await inWorkspace(1, () => syncAccount(manualId, "manual"));
    expect(outcome.status).toBe("error");
    expect(inWorkspace(1, () => getAccount(manualId)?.usage?.status)).not.toBe("error");

    // Secret straddling the 300-char truncation boundary must be fully redacted before truncation.
    const longSecret = "zhipu-secret-part1.part2-9999999999";
    const boundaryError = new Error(`${"x".repeat(290)}${longSecret} trailing`);
    const sanitized = sanitizeAdapterError(boundaryError, longSecret);
    expect(sanitized).not.toContain("zhipu-secret");
    expect(sanitized).toContain("[已隐藏]");
    expect(sanitized.length).toBeLessThanOrEqual(300);
  });

  it("validates pre-save probe-draft, redacts secrets, and guides users who paste sk- keys into New API", async () => {
    expect(
      (await probeDraftAccount(req("/api/accounts/probe-draft", "POST", { adapter: "newapi", baseUrl: "https://relay.example", credential: "tok-1234" }, "https://evil.example"))).status,
    ).toBe(403);

    fetchMock.mockImplementation(async (url) => {
      if (String(url).includes("/api/status")) {
        return { status: 200, data: { success: true, data: { quota_per_unit: 500000 } } };
      }
      return { status: 401, data: { success: false, message: "invalid sk-live-secret-999999" } };
    });

    const wrongKeyRes = await probeDraftAccount(req("/api/accounts/probe-draft", "POST", {
      adapter: "newapi",
      baseUrl: "https://relay.example",
      credential: "sk-live-secret-999999",
    }));
    expect(wrongKeyRes.status).toBe(400);
    const wrongKeyBody = (await wrongKeyRes.json()) as { error: string };
    expect(wrongKeyBody.error).not.toContain("sk-live-secret");
    expect(wrongKeyBody.error).toContain("系统访问令牌");

    fetchMock.mockImplementation(async (url) => {
      if (String(url).includes("/api/status")) {
        return { status: 200, data: { success: true, data: { quota_per_unit: 500000 } } };
      }
      if (String(url).includes("/api/user/self")) {
        return { status: 200, data: { success: true, data: { quota: 100000 } } };
      }
      if (String(url).includes("/api/log/self/stat")) {
        return { status: 200, data: { success: true, data: { quota: 2500 } } };
      }
      return { status: 404, data: {} };
    });

    const okRes = await probeDraftAccount(req("/api/accounts/probe-draft", "POST", {
      adapter: "newapi",
      baseUrl: "https://relay.example",
      credential: "access-token-valid-1234",
    }));
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as { ok: boolean; capabilities: Record<string, boolean> };
    expect(okBody.ok).toBe(true);
    expect(okBody.capabilities.account).toBe(true);
    expect(okBody.capabilities.todayUsage).toBe(true);
  });
});

import { linuxArchive, linuxSha256 } from "@/lib/codex-week";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import sharp from "sharp";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST as signIn } from "@/app/api/auth/login/route";
import { POST as signOut } from "@/app/api/auth/logout/route";
import { POST as editCredentials } from "@/app/api/auth/credentials/route";
import { GET as overview } from "@/app/api/overview/route";
import { GET as readAccounts, POST as addAccount } from "@/app/api/accounts/route";
import { PATCH as saveSettings } from "@/app/api/settings/route";
import { POST as backup } from "@/app/api/backup/route";
import { GET as configTemplate } from "@/app/api/settings/template/route";
import { GET as finance, POST as editFinance } from "@/app/api/finance/route";
import { GET as libraryDetail } from "@/app/api/library/[id]/route";
import { GET as library, POST as editLibrary } from "@/app/api/library/route";
import { GET as usage } from "@/app/api/usage-analytics/route";
import { GET as teamUsage } from "@/app/api/team-usage/route";
import { GET as championStatus } from "@/app/api/me/champion-status/route";
import { GET as championQuotes, POST as saveQuote } from "@/app/api/me/quote/route";
import { GET as syncRequest } from "@/app/api/sync-requests/[id]/route";
import { GET as connectorState, POST as manageConnector } from "@/app/api/codex-connector/route";
import { POST as postQuota } from "@/app/api/codex-connector/snapshots/route";
import { GET as downloadConnector } from "@/app/api/codex-connector/download/route";
import { closeDb, getDb } from "@/db/client";
import { readSharedEntry } from "@/db/library";
import { getBoardProfiles, setUserAvatar, setUserDisabled, closeIdentity, getNotificationEmail, getTodayChampion, getUserProfile, sessionUser, setLogin, setTodayChampion, updateTeamAlias } from "@/db/identity";
import { createAccount, createSubscription, listSubscriptions, queueSyncRequest, updateSettings, updateSubscription } from "@/db/repositories";
import { saveUsageScan } from "@/db/usage-analytics";
import { todayInTimezone } from "@/lib/time";
import { ANALYTICS_TIMEZONE, shiftUsageDate, usageRange } from "@/lib/usage-analytics";
import { inWorkspace } from "@/lib/workspace";
import { GET as profile, PATCH as editProfile } from "@/app/api/profile/route";
import { POST as editAvatar } from "@/app/api/me/avatar/route";
import { GET as readAvatar } from "@/app/api/users/[id]/avatar/route";
import { GET as getReleases, POST as readRelease } from "@/app/api/releases/route";
import { freshnessMs, quotaIsStale, reportPath, type QuotaReport } from "@/lib/codex-connector";
import { latestReleaseId, releaseNotes } from "@/lib/release-notes";
import { acknowledgeRelease } from "@/db/release-reads";
import { AVATAR_MAX_BYTES } from "@/lib/avatar";
import { decryptBackupFile, isEncryptedBackupFile } from "@/lib/backup-crypto";

const origin = "http://127.0.0.1:3100";
const password = "fixture-only-password";
let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "aiw-auth-"));
  vi.stubEnv("AIW_DATA_DIR", directory);
});

afterEach(() => {
  closeIdentity();
  closeDb();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

function request(path: string, options: { method?: string; cookie?: string; body?: object; origin?: string } = {}) {
  return new Request(origin + path, { method: options.method, headers: { host: "127.0.0.1:3100", origin: options.origin ?? origin,
    cookie: options.cookie ?? "", "content-type": "application/json" }, body: options.body ? JSON.stringify(options.body) : undefined });
}

async function cookieFor(username: string, loginPassword = password) {
  const response = await signIn(request("/api/auth/login", { method: "POST", body: { username, password: loginPassword } }));
  expect(response.status).toBe(200);
  const header = response.headers.get("set-cookie")!;
  expect(header).toContain("HttpOnly");
  expect(header).toContain("SameSite=lax");
  return header.split(";")[0];
}

it("rejects an old tab's payment when the cookie now belongs to another account", async () => {
  const oldId = await setLogin("old-tab", password);
  const current = await setLogin("switched-account", password);
  const cookie = await cookieFor("switched-account");
  const body = { action: "cash", title: "draft", paidOn: todayInTimezone(), amountMinor: 300, currency: "CNY", kind: "other" };
  const save = (id: number) => {
    const req = request("/api/finance", { method: "POST", body, cookie });
    req.headers.set("X-AIW-Workspace", String(id));
    return editFinance(req);
  };
  expect((await save(oldId)).status).toBe(401);
  expect((await (await finance(request("/api/finance", { cookie }))).json()).cash).toEqual([]);
  expect((await save(current)).status).toBe(200);
});

it("creates a linked card and plan atomically and retries a lost response only once", async () => {
  await setLogin("signup-test", password);
  const cookie = await cookieFor("signup-test");
  const key = crypto.randomUUID();
  const save = (includedAccountId?: number) => {
    const req = request("/api/accounts", { method: "POST", cookie, body: {
      name: "Card", adapter: "manual", kind: "relay",
      subscription: { name: "Plan", currency: "CNY", priceMinor: 1999, billingCycle: "monthly", includedAccountId },
    } });
    req.headers.set("Idempotency-Key", key);
    return addAccount(req);
  };
  const catalog = async () => (await (await finance(request("/api/finance?include=subscriptions", { cookie }))).json()).catalog;
  expect((await save(999)).status).toBe(400);
  expect(await catalog()).toMatchObject({ accounts: [], subscriptions: [] });
  expect((await save()).status).toBe(201);
  expect((await save()).status).toBe(201);
  const result = await catalog();
  expect(result.accounts).toHaveLength(1);
  expect(result.subscriptions).toMatchObject([{ accountId: result.accounts[0].id, priceMinor: 1999 }]);
});

it("keeps the selected local source empty before upload and respects the Pi feature switch", async () => {
  const user = await setLogin("source-user", password);
  const cookie = await cookieFor("source-user");
  inWorkspace(user, () => createAccount({ name: "Relay", kind: "relay", adapter: "sub2api" }));
  const read = (account: number) => usage(request("/api/usage-analytics?account=" + account, { cookie }));
  vi.stubEnv("AIW_PI_CONNECTOR_ENABLED", "false");
  expect((await read(-5)).status).toBe(404);
  vi.stubEnv("AIW_PI_CONNECTOR_ENABLED", "true");
  for (const accountId of [-3, -4, -5]) {
    const result = await read(accountId);
    expect(await result.json()).toMatchObject({ accountId, days: [] });
  }
});

it("persists one resource order for home and accounts without changing sync frequency or another user's cards", async () => {
  const user = await setLogin("sort-owner", password);
  await setLogin("sort-guest", password);
  const cookie = await cookieFor("sort-owner");
  const guest = await cookieFor("sort-guest");
  inWorkspace(user, () => {
    createAccount({ name: "First", kind: "relay", adapter: "manual" });
    createAccount({ name: "Second", kind: "relay", adapter: "manual" });
  });
  const save = (body: object) => saveSettings(request("/api/settings", { cookie, body, method: "PATCH" }));
  const read = async (cookie: string) => (await (await overview(request("/api/overview?section=core", { cookie }))).json()).resourceOrder;
  const order = ["account:2", "account:1"];
  expect((await save({ usdRate: 15 })).status).toBe(400);
  expect((await (await save({ usdRate: 7.45 })).json()).settings.usdRate).toBe("7.45");
  expect((await save({ syncIntervalMinutes: 25 })).status).toBe(200);
  expect((await (await save({ resourceOrder: order })).json()).settings.syncIntervalMinutes).toBe("25");
  expect((await save({ resourceOrder: ["account:1", "account:1"] })).status).toBe(400);
  expect(await read(cookie)).toEqual(order);
  expect((await (await readAccounts(request("/api/accounts", { cookie }))).json()).resourceOrder).toEqual(order);
  expect(await read(guest)).toEqual([]);
  await save({ resourceOrder: [] });
  expect(await read(cookie)).toEqual([]);
});

it("keeps existing data for the first login and isolates same-numbered records in separate workspaces", async () => {
  vi.setSystemTime(new Date("2026-11-20T05:00:00Z"));
  const today = todayInTimezone(ANALYTICS_TIMEZONE);
  const outsidePeriod = shiftUsageDate(today, -50);
  const { existing, job } = inWorkspace(1, () => {
    const existing = createAccount({ name: "Owner relay", kind: "relay", adapter: "sub2api" });
    saveUsageScan(existing.id, [
      { date: today, requests: 3, tokens: 9, actualCost: 25, currency: "USD" },
      { date: "2026-10-01", requests: 1, tokens: 2, actualCost: 15, currency: "USD" },
    ], today, new Date().toISOString());
    const job = queueSyncRequest(existing.id);
    getDb().prepare("INSERT INTO tasks (title, type, due_date, created_at) VALUES ('Legacy task', 'deadline', ?, ?)").run(today, new Date().toISOString());
    return { existing, job };
  });
  expect(await setLogin("owner", password)).toBe(1);
  const guest = await setLogin("guest", password);
  const idle = await setLogin("idle", password);
  const noUsage = await setLogin("no-usage", password);
  expect(idle).toBeGreaterThan(guest);
  expect(noUsage).toBeGreaterThan(idle);
  updateTeamAlias(1, "星河");
  inWorkspace(guest, () => {
    updateTeamAlias(guest, "灯塔");
    const guestAccount = createAccount({ name: "Guest relay", kind: "relay", adapter: "sub2api" });
    expect(guestAccount.id).toBe(existing.id);
    saveUsageScan(guestAccount.id, [
      { date: today, requests: 4, tokens: 16, actualCost: 250, currency: "CNY" },
      { date: outsidePeriod, requests: null, tokens: 0, actualCost: null, currency: "USD" },
    ], today, new Date().toISOString());
    const secondary = createAccount({ name: "Guest USD relay", kind: "relay", adapter: "sub2api" });
    saveUsageScan(secondary.id, [{ date: today, requests: 1, tokens: 7, actualCost: 75, currency: "USD" }], today, new Date().toISOString());
    const additional = createAccount({ name: "Guest CNY relay", kind: "relay", adapter: "sub2api" });
    saveUsageScan(additional.id, [{ date: today, requests: null, tokens: 0, actualCost: 25, currency: "CNY" }], today, new Date().toISOString());
    createSubscription({ accountId: null, name: "Plus", priceMinor: 2_000, currency: "USD", billingCycle: "monthly", renewDate: null, autoRenew: true, manualUsed: "", notes: "" });
    createSubscription({ accountId: null, name: "API only", priceMinor: 999, currency: "CNY", billingCycle: "custom", renewDate: null, autoRenew: true, manualUsed: "", notes: "" });
    updateSettings({ syncIntervalMinutes: "15" });
  });
  inWorkspace(idle, () => {
    const idleAccount = createAccount({ name: "Idle user relay", kind: "relay", adapter: "sub2api" });
    saveUsageScan(idleAccount.id, [
      { date: today, requests: 0, tokens: 0, actualCost: 0, currency: "USD" },
      { date: outsidePeriod, requests: null, tokens: null, actualCost: null, currency: "USD" },
    ], today, new Date().toISOString());
  });
  const [ownerCookie, guestCookie] = await Promise.all([cookieFor("owner"), cookieFor("guest")]);
  const forged = `aiw_session=${randomBytes(32).toString("base64url")}`;
  expect((await overview(request("/api/overview"))).status).toBe(401);
  expect((await overview(request("/api/overview", { cookie: forged }))).status).toBe(401);
  const [ownerReport, guestReport] = await Promise.all([ownerCookie, guestCookie].map(async (cookie) => {
    const response = await overview(request("/api/overview", { cookie }));
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    return response.json();
  }));
  expect(ownerReport.accounts.map((account: { name: string }) => account.name)).toEqual(["Owner relay"]);
  expect(ownerReport.usage.periods[0]).toMatchObject({ costs: [["USD", 25]], requests: 3, tokens: 9 });
  const readSection = async (section: string) => (await overview(request(`/api/overview?section=${section}`, { cookie: ownerCookie }))).json();
  const core = await readSection("core");
  expect(core.usage).toEqual(ownerReport.usage);
  expect(core).not.toHaveProperty("bill");
  expect(core).not.toHaveProperty("latestNews");
  expect(core.workspaceId).toBe(1);
  expect(await readSection("billing")).toEqual({ workspaceId: core.workspaceId, bill: ownerReport.bill, subscriptions: ownerReport.subscriptions });
  expect(await readSection("news")).toEqual({ latestNews: ownerReport.latestNews });
  expect(guestReport.accounts.map((account: { name: string }) => account.name)).toEqual(["Guest relay", "Guest USD relay", "Guest CNY relay"]);
  expect(ownerReport).not.toHaveProperty("tasks");
  expect(inWorkspace(1, () => getDb().prepare("SELECT title FROM tasks").get()?.title)).toBe("Legacy task");
  expect(guestReport.usage.accountCount).toBe(3);
  expect(ownerReport.usage.previousMonth).toMatchObject({ start: "2026-10-01", end: "2026-10-31", coverage: {
    slots: 31, reported: 1, priced: 1, verified: 0, complete: false,
    gaps: [{ name: "Owner relay", issues: { unverifiedModels: ["2026-10-01"] } }],
  } });
  expect(guestReport.usage.previousMonth.coverage).toMatchObject({ slots: 93, reported: 1, priced: 0, complete: false });
  const ownerProfile = await profile(request("/api/profile", { cookie: ownerCookie }));
  expect(await ownerProfile.json()).toEqual({ profile: { userId: 1, username: "owner", teamAlias: "星河", notificationEmail: "", emailVerifiedAt: null, hideTeamSpend: false, avatarData: null }, workspace: { accounts: 1, subscriptions: 0 } });
  const renamed = await editProfile(request("/api/profile", { method: "PATCH", cookie: ownerCookie, body: { teamAlias: "  New Star  " } }));
  expect(await renamed.json()).toEqual({ profile: { username: "owner", teamAlias: "New Star" } });
  const duplicate = await editProfile(request("/api/profile", { method: "PATCH", cookie: guestCookie, body: { teamAlias: "new star" } }));
  expect(duplicate.status).toBe(400);
  expect(await duplicate.json()).toEqual({ error: "这个团队代号已经被使用" });
  expect((await editProfile(request("/api/profile", { method: "PATCH", cookie: guestCookie, body: { teamAlias: "成员 ０３" } }))).status).toBe(400);
  expect((await editProfile(request("/api/profile", { method: "PATCH", cookie: guestCookie, body: { teamAlias: " x".repeat(34) } }))).status).toBe(400);
  const invalidOrigin = await editProfile(request("/api/profile", { method: "PATCH", cookie: guestCookie, origin: "https://example.com", body: { teamAlias: "bad origin" } }));
  expect(invalidOrigin.status).toBe(403);
  expect((await teamUsage(request("/api/team-usage"))).status).toBe(401);
  const leaderboard = await teamUsage(request("/api/team-usage?period=month", { cookie: guestCookie }));
  expect(leaderboard.headers.get("cache-control")).toBe("private, no-store");
  const teamReport = await leaderboard.json();
  expect(teamReport).toMatchObject({ start: `${today.slice(0, 7)}-01`, end: today });
  expect(teamReport.users).toEqual([
    { label: "New Star", userId: 1, avatarData: undefined, currentQuote: undefined, unpricedApiRows: 0, partialRequests: true, partialTokens: true, requests: 3, requestDays: 1, tokens: 9, tokenDays: 1, costs: [{ currency: "CNY", apiCost: 25, apiDays: 1, apiMissingRows: 0, subscriptionDailyAverage: null, subscriptionCost: null, subscriptionCount: 0, unpricedSubscriptions: 0, knownTotal: 25, isPartial: true }] },
    { label: "灯塔", userId: 2, avatarData: undefined, currentQuote: undefined, unpricedApiRows: 0, partialRequests: true, partialTokens: true, requests: 5, requestDays: 1, tokens: 23, tokenDays: 1, costs: expect.arrayContaining([
      expect.objectContaining({ currency: "CNY", apiCost: 350, apiDays: 1, subscriptionCost: null, unpricedSubscriptions: 1, knownTotal: 350, isPartial: true }),
      expect.objectContaining({ currency: "USD", apiCost: null, apiDays: 0, subscriptionDailyAverage: 66_666_667, subscriptionCost: 66_666_667, subscriptionCount: 1, knownTotal: 66_666_667, isPartial: true }),
    ]) },
    expect.objectContaining({ label: "成员 03", userId: 3, partialRequests: true, partialTokens: true, requests: 0, requestDays: 1, tokens: 0, tokenDays: 1, costs: [expect.objectContaining({ currency: "CNY", apiCost: 0, knownTotal: 0 })] }),
    expect.objectContaining({ label: "成员 04", userId: 4, partialRequests: false, partialTokens: false, requests: null, requestDays: 0, tokens: null, tokenDays: 0, costs: [] }),
  ]);
  expect(JSON.stringify(teamReport)).not.toContain("Guest relay");
  expect(JSON.stringify(teamReport)).not.toContain("Owner relay");
  expect(JSON.stringify(teamReport)).not.toContain("guest");
  expect(JSON.stringify(teamReport)).not.toContain("owner");
  const aggregate = await (await teamUsage(request("/api/team-usage?period=day", { cookie: ownerCookie }))).json();
  expect(aggregate).toMatchObject({ period: "day", periodDays: 1, start: today, end: today });
  expect(aggregate.users[1].costs).toMatchObject([{ currency: "CNY", knownTotal: 350 }, { currency: "USD", knownTotal: 66_666_667 }]);
  expect(aggregate.users[1]).toMatchObject({ partialRequests: true, partialTokens: false });
  const historic = await (await teamUsage(request(`/api/team-usage?date=${outsidePeriod}`, { cookie: ownerCookie }))).json();
  expect(historic.users[1].costs).toMatchObject([{ currency: "CNY", apiCost: null, apiDays: 0, apiMissingRows: 1, knownTotal: null }]);
  const weekly = await (await teamUsage(request("/api/team-usage?period=week", { cookie: guestCookie }))).json();
  expect(weekly).toMatchObject({ period: "week", ...usageRange("week", today, today) });
  expect(weekly.users[1]).toMatchObject({ label: "灯塔", requests: 5, tokens: 23 });
  expect((await teamUsage(request("/api/team-usage?date=2099-02-31", { cookie: ownerCookie }))).status).toBe(400);
  const fallback = await (await teamUsage(request("/api/team-usage?period=constructor", { cookie: ownerCookie }))).json();
  expect(fallback).toMatchObject({ error: "统计周期无效" });
  expect((await teamUsage(request("/api/team-usage?period=constructor", { cookie: ownerCookie }))).status).toBe(400);
  const privateUsage = await usage(request(`/api/usage-analytics?account=${existing.id}&period=day`, { cookie: guestCookie }));
  expect(privateUsage.status).toBe(200);
  expect((await privateUsage.json()).days).toMatchObject([{ requests: 4, tokens: 16, actualCost: 250, currency: "CNY" }]);
  expect((await syncRequest(request(`/api/sync-requests/${job}`, { cookie: guestCookie }), { params: Promise.resolve({ id: String(job) }) })).status).toBe(404);
});

it.each(["Asia/Shanghai", "America/Los_Angeles", "UTC"])("keeps Beijing award dates after midnight under %s", async zone => {
  vi.stubEnv("AIW_TIMEZONE", zone);
  vi.setSystemTime(new Date("2026-12-12T15:55:00Z"));
  const winner = await setLogin("star", password);
  const next = await setLogin("next", password);
  const cookie = await cookieFor("star");
  const date = "2026-12-12";
  const status = async () => (await championStatus(request("/api/me/champion-status", { cookie }))).json();
  const save = (quote: string) => saveQuote(request("/api/me/quote", { cookie, method: "POST", body: { date, quote } }));
  setTodayChampion(date, winner);
  expect(await status()).toMatchObject({ isChampionToday: true, hasQuote: false, featured: { date, isMine: true, quote: null } });
  vi.setSystemTime(new Date("2026-12-12T16:05:00Z"));
  expect(await (await save("  来日\n   方长 \t ")).json()).toMatchObject({ success: true, date, quote: "来日 方长" });
  expect(await status()).toMatchObject({ isChampionToday: false, featured: { date, isMine: true, quote: "来日 方长" } });
  vi.setSystemTime(new Date("2026-12-13T15:52:00Z"));
  setTodayChampion("2026-12-13", next);
  expect(await status()).toMatchObject({ myLatestDate: date, featured: { date: "2026-12-13", isMine: false } });
  expect((await save("改写昨日名言")).status).toBe(200);
  expect(getTodayChampion(date)?.quote).toBe("改写昨日名言");
  expect(getTodayChampion("2026-12-13")?.quote).toBeNull();
  expect(getUserProfile(winner).currentQuote).toBe("改写昨日名言");
});

it("keeps inherited quotes in award order when editing older wins and reading historical rankings", async () => {
  vi.stubEnv("AIW_TIMEZONE", "Asia/Shanghai");
  vi.setSystemTime(new Date("2026-12-13T15:55:00Z"));
  const winner = await setLogin("star", password);
  const other = await setLogin("other", password);
  const cookie = await cookieFor("star");
  const [blank, first, second, third, latest] = ["2026-11-20", "2026-11-28", "2026-11-29", "2026-12-01", "2026-12-13"];
  for (const date of [blank, first, second, third, latest]) setTodayChampion(date, winner);
  setTodayChampion("2026-12-12", other, "其他人的名言");
  const save = async (date: string, quote: string) => {
    expect((await saveQuote(request("/api/me/quote", { method: "POST", cookie, body: { date, quote } }))).status).toBe(200);
  };
  await save(first, "第一句");
  await save(third, "最近的一句");
  await save(first, "改写第一句");
  const awards = await championQuotes(request("/api/me/quote", { cookie }));
  expect(awards.headers.get("cache-control")).toBe("private, no-store");
  expect(await awards.json()).toEqual({ awards: [
    { date: latest, quote: null, inheritedQuote: "最近的一句" },
    { date: third, quote: "最近的一句", inheritedQuote: null },
    { date: second, quote: null, inheritedQuote: "改写第一句" },
    { date: first, quote: "改写第一句", inheritedQuote: null },
    { date: blank, quote: null, inheritedQuote: null },
  ] });
  const card = async (date: string) => (await championStatus(request(`/api/me/champion-status?date=${date}`, { cookie }))).json();
  expect(await card(second)).toMatchObject({ featured: { date: second, isMine: true, quote: "改写第一句", inherited: true } });
  expect(await card(latest)).toMatchObject({ hasQuote: false, featured: { date: latest, quote: "最近的一句", inherited: true } });
  expect(await card(blank)).toMatchObject({ featured: { date: blank, quote: null, inherited: false } });
  const quoteAt = async (date: string, period = "day") => {
    const report = await teamUsage(request(`/api/team-usage?period=${period}&date=${date}`, { cookie }));
    return (await report.json()).users[0].currentQuote;
  };
  expect(await quoteAt(blank)).toBeUndefined();
  expect(await quoteAt(second)).toBe("改写第一句");
  expect(await quoteAt(blank, "month")).toBe("改写第一句");
  expect(await quoteAt(latest)).toBe("最近的一句");
  await save(second, "补写第二句");
  expect(await quoteAt(second)).toBe("补写第二句");
  expect(getUserProfile(winner).currentQuote).toBe("最近的一句");
});

it("restricts edits to the winning member and validates date, whitespace and the 50-code-point limit", async () => {
  vi.stubEnv("AIW_TIMEZONE", "Asia/Shanghai");
  vi.setSystemTime(new Date("2026-12-13T15:55:00Z"));
  const winner = await setLogin("star", password);
  const other = await setLogin("other", password);
  const cookie = await cookieFor("star");
  const date = "2026-12-13";
  setTodayChampion(date, winner);
  setTodayChampion("2026-12-12", other, "原文");
  const post = (body: object) => saveQuote(request("/api/me/quote", { method: "POST", cookie, body }));
  expect((await championQuotes(request("/api/me/quote"))).status).toBe(401);
  expect((await saveQuote(request("/api/me/quote", { method: "POST", body: { date, quote: "访客" } }))).status).toBe(401);
  expect((await post({ date: "2026-12-12", quote: "不能代写" })).status).toBe(403);
  expect((await post({ date: "2026-12-11", quote: "当天没有评奖" })).status).toBe(403);
  expect(getTodayChampion("2026-12-12")?.quote).toBe("原文");
  for (const invalid of ["2026-11-31", "2026-12-14", ""]) {
    expect((await post({ date: invalid, quote: "无效日期" })).status).toBe(400);
    expect((await championStatus(request(`/api/me/champion-status?date=${invalid}`, { cookie }))).status).toBe(400);
  }
  expect((await post({ date, quote: " \t\n　" })).status).toBe(400);
  expect((await post({ date, quote: "🏆".repeat(51) })).status).toBe(400);
  expect(getTodayChampion(date)?.quote).toBeNull();
  expect((await post({ quote: "旧版当天提交" })).status).toBe(200);
  expect((await post({ date, quote: "🏆".repeat(50) })).status).toBe(200);
  expect((await post({ quote: "另一个旧标签页里的草稿" })).status).toBe(409);
  expect(getTodayChampion(date)?.quote).toBe("🏆".repeat(50));
  expect(getUserProfile(winner).currentQuote).toBe("🏆".repeat(50));
});

it("rejects cross-origin login and logout, revokes sessions on logout and password reset", async () => {
  await setLogin("owner", password);
  expect((await signIn(request("/api/auth/login", { method: "POST", origin: "https://example.com", body: { username: "owner", password } }))).status).toBe(403);
  const cookie = await cookieFor("owner");
  expect((await signOut(request("/api/auth/logout", { method: "POST", origin: "https://example.com", cookie }))).status).toBe(403);
  expect((await signOut(request("/api/auth/logout", { method: "POST", cookie }))).status).toBe(303);
  expect((await overview(request("/api/overview", { cookie }))).status).toBe(401);
  const newer = await cookieFor("owner");
  await setLogin("owner", "fixture-new-password", true);
  expect((await overview(request("/api/overview", { cookie: newer }))).status).toBe(401);
});

it("keeps payments and budgets private and only shares deliberately published entries", async () => {
  vi.setSystemTime(new Date("2026-11-22T12:00:00Z"));
  await setLogin("owner", password);
  await setLogin("guest", password);
  const [owner, guest] = await Promise.all([cookieFor("owner"), cookieFor("guest")]);
  const write = (route: typeof editFinance, path: string, cookie: string, body: object, origin?: string) => route(request(path, { method: "POST", cookie, body, origin }));
  const cash = { action: "cash", paidOn: "2026-11-05", title: "Private payment", kind: "topup", currency: "USD", amountMinor: 1600 };
  expect((await finance(request("/api/finance"))).status).toBe(401);
  expect((await write(editFinance, "/api/finance", owner, cash, "https://example.com")).status).toBe(403);
  expect((await write(editFinance, "/api/finance", owner, cash)).status).toBe(200);
  expect((await write(editFinance, "/api/finance", owner, { action: "budget", month: "2026-11", currency: "usd", limitMinor: 2000 })).status).toBe(200);
  expect(await (await finance(request("/api/finance", { cookie: owner }))).json()).toMatchObject({ cash: [{ title: cash.title }], currencies: [{ budgetMinor: 2000 }] });
  expect(await (await finance(request("/api/finance", { cookie: guest }))).json()).toMatchObject({ cash: [], currencies: [] });
  expect((await write(editFinance, "/api/finance", guest, { action: "removeCash", id: 1 })).status).toBe(404);
  expect((await finance(request("/api/finance?month=2026-13", { cookie: guest }))).status).toBe(400);

  const { account, plan } = inWorkspace(1, () => {
    const account = createAccount({ name: "Owner API", kind: "relay", adapter: "sub2api" });
    const plan = createSubscription({ name: "Personal plan", priceMinor: null, currency: "", billingCycle: "custom", autoRenew: true,
      renewDate: null, accountId: account.id, manualUsed: "", notes: "Private note" });
    return { account, plan };
  });
  const charge = { ...cash, title: "Subscription charge", kind: "subscription", subscriptionId: plan.id };
  expect((await write(editFinance, "/api/finance", guest, charge)).status).toBe(400);
  expect((await write(editFinance, "/api/finance", owner, { ...charge, kind: "topup" })).status).toBe(400);
  expect((await write(editFinance, "/api/finance", owner, charge)).status).toBe(200);
  inWorkspace(1, () => updateSubscription(plan.id, { name: "Renamed plan" }));
  const { subscriptionId: expectedLink, ...legacyEdit } = charge;
  const beforeEdit = await (await finance(request("/api/finance", { cookie: owner }))).json();
  const savedCharge = beforeEdit.cash.find((entry: { title: string }) => entry.title === charge.title);
  expect(savedCharge.subscriptionId).toBe(expectedLink);
  expect((await write(editFinance, "/api/finance", owner, { ...legacyEdit, id: savedCharge.id, amountMinor: 1650 })).status).toBe(200);
  const afterEdit = await (await finance(request("/api/finance", { cookie: owner }))).json();
  expect(afterEdit.cash).toContainEqual(expect.objectContaining({ id: savedCharge.id, subscriptionId: expectedLink, amountMinor: 1650 }));
  const ledger = "/api/finance?month=2026-10&include=subscriptions";
  expect((await finance(request(ledger))).status).toBe(401);
  expect(await (await finance(request(ledger, { cookie: owner }))).json()).toMatchObject({ month: "2026-10", cash: [], currencies: [], catalog: {
    accounts: [{ id: account.id, name: "Owner API", adapter: "sub2api" }], subscriptions: [{ name: "Renamed plan", priceMinor: null }],
  } });
  expect(await (await finance(request(ledger, { cookie: guest }))).json()).toMatchObject({ catalog: { accounts: [], subscriptions: [] } });

  const resource = { action: "save", kind: "skill", title: "Documentation helper", body: "# Skill", url: "https://example.com/source", tags: "Docs", tool: "Codex", version: "1", license: "MIT" };
  const team = "/api/library?scope=team";
  const mine = "/api/library?scope=mine";
  const entries = async (path: string, cookie: string) => (await (await library(request(path, { cookie }))).json()).entries;
  const post = (cookie: string, body: object, origin?: string) => write(editLibrary, "/api/library", cookie, body, origin);
  expect((await library(request(team))).status).toBe(401);
  expect((await post(owner, { ...resource, url: "javascript:void(0)" })).status).toBe(400);
  expect((await post(owner, { ...resource, url: "https://secret@example.com/source" })).status).toBe(400);
  expect((await post(owner, resource)).status).toBe(200);
  expect(await entries(team, guest)).toEqual([]);
  expect(await entries(mine, guest)).toEqual([]);
  const [saved] = await entries(mine, owner);
  expect(saved).toMatchObject({ title: resource.title, publishedAt: null, editable: true });
  expect((await post(owner, { action: "publish", id: saved.id }, "https://example.com")).status).toBe(403);
  expect((await post(owner, { action: "publish", id: saved.id })).status).toBe(200);
  expect(await entries(team, guest)).toMatchObject([{ title: resource.title, author: "成员 01", editable: false, license: "MIT" }]);
  expect(await entries(`${team}&mode=information`, guest)).toEqual([]);
  expect((await post(guest, { ...resource, id: saved.id, title: "Incorrect author" })).status).toBe(404);
  expect((await post(guest, { action: "delete", id: saved.id })).status).toBe(404);
  expect((await post(owner, { action: "withdraw", id: saved.id })).status).toBe(200);
  expect(await entries(team, guest)).toEqual([]);
  expect(await entries(mine, owner)).toMatchObject([{ publishedAt: null }]);
  expect((await post(owner, { ...resource, kind: "notice", title: "Team news" })).status).toBe(200);
  const [news] = await entries(`${mine}&mode=information`, owner);
  expect((await post(owner, { action: "publish", id: news.id })).status).toBe(200);
  expect(await entries(`${team}&mode=all`, guest)).toMatchObject([{ kind: "notice", editable: false }]);
  expect(await entries(`${mine}&mode=all`, guest)).toEqual([]);
  expect(await entries(`${mine}&mode=all`, owner)).toHaveLength(2);
  expect((await post(owner, { action: "publish", id: saved.id })).status).toBe(200);
  expect(await entries(`${team}&mode=all`, guest)).toHaveLength(2);
}, 15_000);

it("keeps exchange rates across sessions but separate between workspaces", async () => {
  await setLogin("owner", password);
  await setLogin("guest", password);
  const cookie = await cookieFor("owner");
  const response = await saveSettings(request("/api/settings", { cookie, method: "PATCH", body: { usdRate: 8.25 } }));
  expect(response.status).toBe(200);
  for (const user of ["owner", "guest"]) {
    const session = await cookieFor(user);
    const rate = user === "owner" ? 8.25 : undefined;
    expect((await (await finance(request("/api/finance", { cookie: session }))).json()).usdRate).toBe(rate);
    expect((await (await overview(request("/api/overview?section=billing", { cookie: session }))).json()).bill.usdRate).toBe(rate);
  }
});

it("reuses avatar versions until an avatar or membership changes", async () => {
  await setLogin("owner", password);
  const id = await setLogin("guest", password);
  setUserAvatar(id, "first");
  const first = getBoardProfiles();
  expect(getBoardProfiles()).toBe(first);
  setUserAvatar(id, "second");
  expect(getBoardProfiles().get(id)?.avatarUrl).not.toBe(first.get(id)?.avatarUrl);
  setUserAvatar(id, null);
  expect(getBoardProfiles().get(id)?.avatarUrl).toBeUndefined();
  setUserDisabled(id, true);
  expect(getBoardProfiles().has(id)).toBe(false);
});

it("pages summaries before loading bodies, searches all pages and checks access after withdrawal", async () => {
  const owner = await setLogin("owner", password);
  await setLogin("guest", password);
  const cookie = await cookieFor("guest");
  const id = randomUUID();
  inWorkspace(owner, () => {
    const insert = getDb().prepare(`INSERT INTO library_entries
      (id,kind,title,body,url,tags,tool,version,license,published_at,updated_at)
      VALUES (?, 'prompt', ?, ?, '', '', '工具A', '', '', ?, ?)`);
    const date = "2026-11-01T12:00:00Z";
    for (let i = 0; i < 1000; i++) {
      insert.run(i === 999 ? id : randomUUID(), "条目" + i, i === 999 ? "查找全文 ABC" : "示例正文".repeat(600),
        i === 998 ? null : date, i === 999 ? "2026-10-01T12:00:00Z" : date);
    }
  });
  const get = async (suffix: string) => (await library(request("/api/library?mode=all" + suffix, { cookie }))).json();
  const summary = await get("&page=1");
  expect(summary.total).toBe(999);
  expect(summary.entries).toHaveLength(20);
  expect(summary.entries[0]).not.toHaveProperty("body");
  expect(JSON.stringify(summary).length).toBeLessThan(JSON.stringify(await get("")).length / 10);
  expect((await get("&page=50")).entries).toHaveLength(19);
  expect((await get("&page=1&q=全文%20ＡＢＣ")).entries).toMatchObject([{ id }]);
  expect((await get("&page=1&field=task&q=全文")).total).toBe(0);
  const byTool = await get("&page=50&field=tool&q=工具Ａ");
  expect(byTool.total).toBe(999);
  expect(byTool.entries.at(-1)).toMatchObject({ id, hasBody: true });
  expect(byTool.entries[0]).not.toHaveProperty("body");
  const detail = () => libraryDetail(request("/api/library/" + id, { cookie }), { params: Promise.resolve({ id }) });
  expect((await (await detail()).json()).body).toBe("查找全文 ABC");
  inWorkspace(owner, () => getDb().prepare("UPDATE library_entries SET published_at = NULL WHERE id = ?").run(id));
  expect((await detail()).status).toBe(404);
}, 15000);

const credentialsPath = "/api/auth/credentials";

it("remembers announcement acknowledgements per account across sessions", async () => {
  const ownerId = await setLogin("owner", password);
  await setLogin("guest", password);
  const [owner, guest] = await Promise.all([cookieFor("owner"), cookieFor("guest")]);
  const releases = "/api/releases";
  const state = async (cookie: string) => {
    const response = await getReleases(request(releases, { cookie }));
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    return response.json();
  };
  const markRead = (releaseId: number, origin?: string) => readRelease(request(releases, { method: "POST", cookie: owner, origin, body: { releaseId } }));
  expect((await getReleases(request(releases))).status).toBe(401);
  expect(await state(owner)).toEqual({ releaseId: latestReleaseId, readId: 0,
    notes: releaseNotes.map((note) => ({ ...note, date: note.publishedAt.slice(0, 10) })) });
  const summary = await getReleases(request(`${releases}?view=status`, { cookie: owner }));
  expect(summary.headers.get("X-AIW-Deploy-Id")).toBeTruthy();
  expect(await summary.json()).toEqual({ releaseId: latestReleaseId, readId: 0 });
  expect((await (await getReleases(request(`${releases}?view=latest`, { cookie: owner }))).json()).notes).toHaveLength(1);
  expect((await markRead(latestReleaseId + 1)).status).toBe(400);
  expect((await markRead(latestReleaseId, "https://example.com")).status).toBe(403);
  expect(await (await markRead(latestReleaseId)).json()).toEqual({ readId: latestReleaseId });
  expect(await state(await cookieFor("owner"))).toMatchObject({ releaseId: latestReleaseId, readId: latestReleaseId });
  expect(await state(guest)).toMatchObject({ releaseId: latestReleaseId, readId: 0 });
  acknowledgeRelease(ownerId, latestReleaseId + 1);
  expect(await (await markRead(latestReleaseId)).json()).toEqual({ readId: latestReleaseId + 1 });
});

it("shares structured cases, guides and channels only while published by their author", async () => {
  await setLogin("owner", password);
  const guestId = await setLogin("guest", password);
  const [owner, guest] = await Promise.all([cookieFor("owner"), cookieFor("guest")]);
  const path = "/api/library";
  const post = (cookie: string, body: object) => editLibrary(request(path, { method: "POST", cookie, body }));
  const source = { action: "save", kind: "case", title: "整理反馈", task: "客户反馈归类", body: "先脱敏，再按产品功能分类",
    outcome: "复核所有低置信度分类", tool: "ChatGPT", model: "示例模型", promptExample: "按主题整理下列反馈", channel: "官网", url: "", tags: "客服", license: "", version: "" };
  expect((await post(owner, { ...source, task: " " })).status).toBe(400);
  expect((await post(owner, { ...source, outcome: "" })).status).toBe(400);
  expect((await post(owner, { ...source, kind: "guide", body: "" })).status).toBe(400);
  expect((await post(owner, { ...source, kind: "channel" })).status).toBe(400);
  expect((await post(owner, { ...source, kind: "channel", url: "https://tools.example/?access_token=fixture" })).status).toBe(400);
  expect((await post(owner, source)).status).toBe(200);
  expect((await post(owner, { ...source, kind: "guide", outcome: "", channel: "桌面客户端" })).status).toBe(200);
  expect((await post(owner, { ...source, kind: "channel", url: "https://tools.example/", pricing: "按月，以官网为准", region: "见服务条款" })).status).toBe(200);
  const list = async (cookie: string, query: string) => (await (await library(request(`${path}?${query}`, { cookie }))).json()).entries;
  const mine = await list(owner, "scope=mine");
  expect(mine).toHaveLength(3);
  expect(await list(owner, "scope=mine&kind=channel")).toMatchObject([{ kind: "channel", body: source.body }]);
  expect(await list(guest, "scope=mine&kind=channel")).toEqual([]);
  expect(await list(guest, "scope=team&kind=channel")).toEqual([]);
  for (const invalid of ["mode=resources&kind=notice", "mode=information&kind=channel", "kind=constructor"]) {
    expect((await library(request(`${path}?${invalid}`, { cookie: owner }))).status).toBe(400);
  }
  expect(await list(guest, "scope=team")).toEqual([]);
  for (const entry of mine) {
    const { id, kind } = entry;
    const readLink = () => inWorkspace(guestId, () => readSharedEntry(id));
    expect(readLink()).toBeNull();
    expect((await post(guest, { action: "publish", id })).status).toBe(404);
    expect((await post(owner, { action: "publish", id })).status).toBe(200);
    expect(readLink()).toMatchObject({ id, kind, editable: false, author: "成员 01", task: source.task, model: source.model });
    expect(await list(guest, "scope=team&kind=channel")).toEqual(kind === "channel" ? [expect.objectContaining({ id, kind, editable: false })] : []);
    expect(await list(guest, "mode=information&scope=team")).toEqual([]);
    expect((await post(guest, { action: "withdraw", id })).status).toBe(404);
    if (kind === "case") {
      expect((await post(owner, { ...source, id, outcome: "检查原文中的日期" })).status).toBe(200);
      expect(readLink()).toMatchObject({ outcome: "检查原文中的日期", promptExample: source.promptExample });
    }
    expect((await post(owner, { action: "withdraw", id })).status).toBe(200);
    expect(readLink()).toBeNull();
    expect(await list(guest, "scope=team&kind=channel")).toEqual([]);
    expect((await post(owner, { action: "publish", id })).status).toBe(200);
    expect((await post(owner, { action: "delete", id })).status).toBe(200);
    expect(readLink()).toBeNull();
  }
});

it("renames a login in place, preserves its workspace and alias, and revokes only its old sessions", async () => {
  await setLogin("owner", password);
  await setLogin("guest", password);
  inWorkspace(1, () => createAccount({ name: "Existing AI account", kind: "relay", adapter: "sub2api" }));
  updateTeamAlias(1, "灯塔");
  const [cookie, otherSession, guestCookie] = await Promise.all([cookieFor("owner"), cookieFor("owner"), cookieFor("guest")]);
  const newPassword = "fixture-replacement-password";
  const response = await editCredentials(request(credentialsPath, { method: "POST", cookie,
    body: { username: "  XML  ", currentPassword: password, newPassword } }));
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
  for (const stale of [cookie, otherSession]) expect((await profile(request("/api/profile", { cookie: stale }))).status).toBe(401);
  expect((await profile(request("/api/profile", { cookie: guestCookie }))).status).toBe(200);
  for (const username of ["owner", "xml"]) {
    expect((await signIn(request("/api/auth/login", { method: "POST", body: { username, password } }))).status).toBe(401);
  }
  const newCookie = await cookieFor("xml", newPassword);
  expect(sessionUser(newCookie.split("=")[1])).toEqual({ id: 1, username: "xml", teamAlias: "灯塔" });
  expect(await (await profile(request("/api/profile", { cookie: newCookie }))).json()).toMatchObject({ workspace: { accounts: 1 } });
}, 15_000);

it("allows rename without a new password and accepts a six-character replacement without a rename", async () => {
  await setLogin("owner", password);
  const update = (cookie: string, body: object) => editCredentials(request(credentialsPath, { method: "POST", cookie, body }));
  expect((await update(await cookieFor("owner"), { username: "xml", currentPassword: password })).status).toBe(200);
  const newPassword = "t6Xr@9";
  expect((await update(await cookieFor("xml"), { username: "xml", currentPassword: password, newPassword })).status).toBe(200);
  await cookieFor("xml", newPassword);
}, 15_000);

it("rejects unauthenticated, cross-origin, invalid, and conflicting credential changes", async () => {
  await setLogin("owner", password);
  await setLogin("guest", password);
  const cookie = await cookieFor("owner");
  const body = { username: "xml", currentPassword: password };
  const update = (options: Parameters<typeof request>[1] = {}) => editCredentials(request(credentialsPath, { method: "POST", cookie, body, ...options }));
  expect((await update({ cookie: "" })).status).toBe(401);
  expect((await update({ origin: "https://example.com" })).status).toBe(403);
  const short = await update({ body: { ...body, newPassword: "t6Xr@" } });
  expect(short.status).toBe(400);
  expect(await short.json()).toEqual({ error: "新密码须为 6–256 个字符" });
  expect((await update({ body: { ...body, username: "x" } })).status).toBe(400);
  expect((await update({ body: { ...body, extra: "x".repeat(4096) } })).status).toBe(400);
  expect((await update({ body: { ...body, currentPassword: "wrong password" } })).status).toBe(403);
  expect((await update({ body: { ...body, username: " GUEST " } })).status).toBe(409);
  expect(sessionUser(cookie.split("=")[1])).toMatchObject({ id: 1, username: "owner" });
});

it("enforces the same six-character minimum for account creation and server-side reset", async () => {
  await expect(setLogin("owner", "t6Xr@")).rejects.toThrow("密码须为 6–256 个字符");
  await setLogin("owner", "t6Xr@9");
  await cookieFor("owner", "t6Xr@9");
  await expect(setLogin("owner", "v7Yp#", true)).rejects.toThrow("密码须为 6–256 个字符");
  await setLogin("owner", "v7Yp#3", true);
  await cookieFor("owner", "v7Yp#3");
}, 15_000);

it("shares password attempt limits between sign-in and credential changes", async () => {
  await setLogin("owner", password);
  const cookie = await cookieFor("owner");
  const body = { username: "owner", password: "incorrect-fixture-password" };
  const attempts = await Promise.all(Array.from({ length: 8 }, () => signIn(request("/api/auth/login", { method: "POST", body }))));
  expect(attempts.every((response) => response.status === 401)).toBe(true);
  expect((await editCredentials(request(credentialsPath, { method: "POST", cookie,
    body: { username: "xml", currentPassword: password } }))).status).toBe(429);
});

it("preserves an existing session and distinguishes legacy unset prices from explicit zero after migration", async () => {
  await setLogin("owner", password);
  const token = (await cookieFor("owner")).split("=")[1];
  closeIdentity();
  const oldIdentity = new DatabaseSync(join(directory, "identity.db"));
  oldIdentity.exec("DROP TABLE codex_connectors; DROP INDEX users_team_alias; ALTER TABLE users DROP COLUMN team_alias; ALTER TABLE users DROP COLUMN notification_email; DROP TABLE _identity_migrations;");
  oldIdentity.close();
  expect(sessionUser(token)).toEqual({ id: 1, username: "owner", teamAlias: "" });
  expect(getNotificationEmail(1)).toBeNull();

  const oldWorkspace = new DatabaseSync(join(directory, "workbench.db"));
  const schema = readFileSync("src/db/migrations/001_init.sql", "utf8");
  oldWorkspace.exec(schema);
  oldWorkspace.exec(`INSERT INTO subscriptions(name, price_minor, created_at) VALUES
    ('unconfirmed', 0, '2026-10-01T00:00:00Z'), ('confirmed', 2000, '2026-10-01T00:00:00Z');`);
  oldWorkspace.close();
  inWorkspace(1, () => {
    expect(listSubscriptions().map(({ priceMinor }) => priceMinor)).toEqual([null, 2000]);
    expect(updateSubscription(1, { priceMinor: 0 })).toMatchObject({ priceMinor: 0, pricingUpdatedAt: expect.any(String) });
    expect(updateSubscription(2, { priceMinor: null })).toMatchObject({ priceMinor: null });
    expect(getDb().prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
  });
});

it("lets members manage their own avatar and notification email without exposing email to the team", async () => {
  await setLogin("owner", password);
  const guestId = await setLogin("guest", password);
  const [owner, guest] = await Promise.all([cookieFor("owner"), cookieFor("guest")]);
  const email = "First.Member@example.test";
  const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6EgoAAAAASUVORK5CYII=";
  const patch = (cookie: string, body: object, origin?: string) => editProfile(request("/api/profile", { method: "PATCH", cookie, body, origin }));
  const upload = (cookie: string, avatarData: string | null, origin?: string) => editAvatar(request("/api/me/avatar", { method: "POST", cookie, body: { avatarData, userId: guestId }, origin }));

  expect((await patch("", { notificationEmail: email })).status).toBe(401);
  expect((await patch(owner, { notificationEmail: email }, "https://example.test")).status).toBe(403);
  expect((await patch(owner, { teamAlias: "星河", notificationEmail: "invalid" })).status).toBe(400);
  expect((await upload(owner, image, "https://example.test")).status).toBe(403);
  expect((await upload(owner, "data:image/svg+xml;base64,PHN2Zy8+")).status).toBe(400);
  expect((await upload(owner, "data:image/png;base64,aW52YWxpZA==")).status).toBe(400);
  const uploaded = await upload(owner, image);
  expect(uploaded.status).toBe(200);
  const stored = (await uploaded.json()).avatarData as string;
  expect(stored).toMatch(/^data:image\/webp;base64,/);
  expect((await patch(owner, { notificationEmail: ` ${email} `, userId: guestId })).status).toBe(200);
  expect((await patch(owner, { teamAlias: "星河" })).status).toBe(200);
  expect(getNotificationEmail(1)).toBe(email);
  expect(getNotificationEmail(guestId)).toBeNull();

  const own = await profile(request("/api/profile", { cookie: owner }));
  expect(own.headers.get("cache-control")).toBe("private, no-store");
  expect(await own.json()).toMatchObject({ profile: { username: "owner", teamAlias: "星河", avatarData: stored, notificationEmail: email } });
  expect(await (await profile(request("/api/profile", { cookie: guest }))).json()).toMatchObject({ profile: { avatarData: null, notificationEmail: "" } });
  const team = await (await teamUsage(request("/api/team-usage", { cookie: guest }))).json();
  expect(team.users[0]).toMatchObject({ userId: 1, avatarUrl: expect.stringMatching(/^\/api\/users\/1\/avatar\?v=[a-f0-9]{24}$/) });
  expect(team.users[0]).not.toHaveProperty("avatarData");
  const imageUrl = team.users[0].avatarUrl;
  const context = { params: Promise.resolve({ id: "1" }) };
  const avatar = await readAvatar(request(imageUrl, { cookie: guest }), context);
  expect(avatar.headers.get("cache-control")).toBe("private, no-cache");
  expect(avatar.headers.get("content-type")).toBe("image/webp");
  expect(Buffer.from(await avatar.arrayBuffer()).toString("base64")).toBe(stored.split(",")[1]);
  const revalidate = request(imageUrl, { cookie: guest });
  revalidate.headers.set("if-none-match", avatar.headers.get("etag")!);
  expect((await readAvatar(revalidate, context)).status).toBe(304);
  expect((await readAvatar(request(imageUrl), context)).status).toBe(401);
  expect(team.users[0]).not.toHaveProperty("notificationEmail");
  expect(await (await readAvatar(request("/api/users/1/avatar", { cookie: guest }), { params: Promise.resolve({ id: "1" }) })).json()).toEqual({ avatarData: stored, isDefault: false });

  expect((await upload(owner, null)).status).toBe(200);
  expect((await readAvatar(revalidate, context)).status).toBe(404);
  expect((await (await teamUsage(request("/api/team-usage", { cookie: guest }))).json()).users[0]).not.toHaveProperty("avatarUrl");
  expect((await patch(owner, { notificationEmail: " " })).status).toBe(200);
  expect(getNotificationEmail(1)).toBeNull();
  expect(await (await profile(request("/api/profile", { cookie: owner }))).json()).toMatchObject({ profile: { username: "owner", teamAlias: "星河", avatarData: null, notificationEmail: "" } });
}, 15_000);

it("accepts a 10 MB avatar, stores a thumbnail, and rejects an oversized replacement", async () => {
  await setLogin("owner", password);
  const cookie = await cookieFor("owner");
  const jpeg = await sharp({ create: { width: 640, height: 512, channels: 3, background: "#387389" } }).jpeg().toBuffer();
  // JPEG application segments let the fixture reach the exact byte limit without a large pixel buffer.
  const segments: Buffer[] = [];
  for (let remaining = AVATAR_MAX_BYTES - jpeg.length; remaining > 0;) {
    const length = Math.min(remaining, 65_500);
    const segment = Buffer.alloc(length);
    segment.writeUInt16BE(0xffef, 0);
    segment.writeUInt16BE(length - 2, 2);
    segments.push(segment);
    remaining -= length;
  }
  const image = Buffer.concat([jpeg.subarray(0, 2), ...segments, jpeg.subarray(2)]);
  const upload = (bytes: Buffer) => editAvatar(request("/api/me/avatar", { method: "POST", cookie,
    body: { avatarData: `data:image/jpeg;base64,${bytes.toString("base64")}` } }));
  const getAvatar = async () => (await (await profile(request("/api/profile", { cookie }))).json()).profile.avatarData as string;

  expect(image.length).toBe(AVATAR_MAX_BYTES);
  expect((await upload(image)).status).toBe(200);
  const thumbnail = await getAvatar();
  expect(thumbnail).toMatch(/^data:image\/webp;base64,/);
  expect(await sharp(Buffer.from(thumbnail.split(",")[1], "base64")).metadata()).toMatchObject({ width: 256, height: 205 });

  const oversized = await upload(Buffer.concat([image, Buffer.alloc(1)]));
  expect(oversized.status).toBe(413);
  expect(await oversized.json()).toEqual({ error: "头像大小不能超过 10 MB" });
  expect(await getAvatar()).toBe(thumbnail);
}, 15_000);

it("limits repeated login failures before performing another password check", async () => {
  await setLogin("owner", password);
  const attempts = await Promise.all(Array.from({ length: 9 }, () => signIn(request("/api/auth/login", {
    method: "POST", body: { username: "owner", password: "incorrect-fixture-password" },
  }))));
  expect(attempts.map((response) => response.status).sort()).toEqual([...Array(8).fill(401), 429]);
  expect(attempts.every((response) => !response.headers.has("set-cookie"))).toBe(true);
});

it("isolates Codex snapshots by member and mode and rejects revoked, expired and rotated report tokens", async () => {
  vi.setSystemTime(new Date("2026-11-23T12:00:00Z"));
  vi.stubEnv("AIW_CODEX_CONNECTOR_ENABLED", "false");
  vi.stubEnv("AIW_CODEX_CONNECTOR_ALLOW_MOCK", "false");
  await setLogin("owner", password);
  await setLogin("guest", password);
  const [owner, guest] = await Promise.all([cookieFor("owner"), cookieFor("guest")]);
  const path = "/api/codex-connector";
  const manage = (cookie: string, body: object, callerOrigin?: string) => manageConnector(request(path, { method: "POST", cookie, body, origin: callerOrigin }));
  const read = (cookie: string) => connectorState(request(path, { cookie }));
  const report: QuotaReport = { version: 1, mode: "local", eventId: randomUUID(), sampledAt: new Date().toISOString(),
    quota: { plan: "plus", limits: [{ id: "codex", primary: { usedPercent: 24, durationMinutes: 300, resetAt: null }, secondary: null }], credits: null },
  };
  const upload = (token: string, body: object, cookie = "") => postQuota(new Request(origin + reportPath, {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", cookie }, body: JSON.stringify(body),
  }));
  const mint = { action: "issue", mode: "local" };
  expect((await read("")).status).toBe(401);
  expect((await downloadConnector(new Request(origin + "/api/codex-connector/download"))).status).toBe(401);
  expect((await downloadConnector(request("/api/codex-connector/download", { cookie: owner }))).status).toBe(404);
  expect((await manage(owner, mint)).status).toBe(403);
  expect((await upload("unused", report)).status).toBe(404);
  vi.stubEnv("AIW_CODEX_CONNECTOR_ENABLED", "true");
  const linuxPath = "/api/codex-connector/download?platform=linux";
  expect((await downloadConnector(request(linuxPath))).status).toBe(401);
  const linux = await downloadConnector(request(linuxPath, { cookie: owner }));
  expect(linux.headers.get("content-disposition")).toContain(linuxArchive);
  expect(createHash("sha256").update(Buffer.from(await linux.arrayBuffer())).digest("hex")).toBe(linuxSha256);
  const download = await downloadConnector(request("/api/codex-connector/download", { cookie: owner }));
  expect(download.status).toBe(200);
  expect(download.headers.get("content-disposition")).toContain("ai-workbench-codex-quota.ps1");
  expect(download.headers.get("cache-control")).toBe("private, no-store");
  const script = Buffer.from(await download.arrayBuffer());
  expect(script.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
  expect(script.subarray(3, 6)).not.toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
  expect(script.subarray(3).toString("utf8").startsWith("[CmdletBinding()]")).toBe(true);
  expect(script.subarray(3).equals(readFileSync("scripts/codex-connector.windows.ps1"))).toBe(true);
  expect((await manage(owner, mint, "https://fixture.test")).status).toBe(403);
  expect((await manage(guest, { ...mint, userId: 1 })).status).toBe(400);
  const provision = await manage(owner, mint);
  expect(provision.status).toBe(201);
  expect(provision.headers.get("cache-control")).toBe("private, no-store");
  const { token } = await provision.json();
  const codexCard = async (cookie: string) => (await (await overview(request("/api/overview?section=core", { cookie }))).json()).personalCodex;
  expect(await codexCard(owner)).toEqual({ report: null });
  expect(await codexCard(guest)).toBeNull();
  expect((await upload("", report, owner)).status).toBe(401);
  expect((await upload(token, { ...report, mode: "mock" })).status).toBe(400);
  expect((await upload(token, { ...report, quota: { ...report.quota, email: "fixture@example.test" } })).status).toBe(400);
  expect((await upload(token, { ...report, sampledAt: new Date(Date.now() + 600_000).toISOString() })).status).toBe(400);
  expect((await upload(token, report, guest)).status).toBe(201);
  expect((await upload(token, report)).status).toBe(200);
  expect((await upload(token, { ...report, eventId: randomUUID(), sampledAt: new Date(Date.now() - 1000).toISOString() })).status).toBe(200);
  expect(await (await read(guest)).json()).toMatchObject({ connectors: [{ mode: "local", report: null }] });
  const home = async (cookie: string) => (await overview(request("/api/overview", { cookie }))).json();
  expect((await home(owner)).personalCodex).toEqual({ report });
  expect((await home(guest)).personalCodex).toEqual({ report: null });
  const ownerState = await read(owner);
  expect(await ownerState.clone().json()).toMatchObject({ connectors: [{ mode: "local", report }] });
  expect(await ownerState.text()).not.toContain(token);
  const rotated = (await (await manage(owner, mint)).json()).token;
  expect((await upload(token, report)).status).toBe(401);
  expect((await manage(guest, { action: "revoke", mode: "local" })).status).toBe(200);
  expect((await upload(rotated, report)).status).toBe(200);
  expect((await manage(owner, { action: "revoke", mode: "local" })).status).toBe(200);
  expect((await upload(rotated, report)).status).toBe(401);
  expect(await (await read(owner)).json()).toMatchObject({ connectors: [{ mode: "local", expiresAt: null, report }] });

  const resetToken = (await (await manage(owner, mint)).json()).token;
  await setLogin("owner", "fixture-reset-password", true);
  expect((await upload(resetToken, report)).status).toBe(401);
  const expiring = (await (await manage(await cookieFor("owner", "fixture-reset-password"), mint)).json()).token;
  vi.setSystemTime(Date.now() + 31 * freshnessMs);
  expect((await upload(expiring, { ...report, sampledAt: new Date().toISOString() })).status).toBe(401);
  expect(quotaIsStale(report.sampledAt, Date.parse(report.sampledAt) + freshnessMs)).toBe(true);
  expect(quotaIsStale(report.sampledAt, Date.parse(report.sampledAt) + 60_000, report.sampledAt)).toBe(true);
  const freshCookie = await cookieFor("owner", "fixture-reset-password");
  expect((await manage(freshCookie, { action: "issue", mode: "mock" })).status).toBe(400);
  vi.stubEnv("AIW_CODEX_CONNECTOR_ALLOW_MOCK", "true");
  const mockToken = (await (await manage(freshCookie, { action: "issue", mode: "mock" })).json()).token;
  expect((await upload(mockToken, { ...report, sampledAt: new Date().toISOString() })).status).toBe(401);
  expect((await upload(mockToken, { ...report, mode: "mock", sampledAt: new Date().toISOString() })).status).toBe(201);
  expect((await home(freshCookie)).personalCodex).toEqual({ report });
});

it("isolates encrypted manual backups from other workspaces and scheduled retention", async () => {
  const root = join(directory, "backups");
  vi.stubEnv("AIW_BACKUP_DIR", root);
  vi.stubEnv("AIW_MASTER_KEY", randomBytes(32).toString("base64"));
  mkdirSync(root);
  for (let day = 1; day <= 14; day++) writeFileSync(join(root, `workbench-202611${String(day).padStart(2, "0")}T030000Z-12.db`), "scheduled");
  await setLogin("owner", password);
  const guestId = await setLogin("guest", password);
  inWorkspace(1, () => createAccount({ name: "Owner only", kind: "relay", adapter: "manual" }));
  inWorkspace(guestId, () => createAccount({ name: "Guest only", kind: "relay", adapter: "manual" }));
  const [owner, guest] = await Promise.all([cookieFor("owner"), cookieFor("guest")]);
  const run = (cookie: string, callerOrigin = origin) => backup(request("/api/backup", { method: "POST", cookie, origin: callerOrigin }));
  expect((await run("")).status).toBe(401);
  expect((await run(owner, "https://example.com")).status).toBe(403);
  for (const [cookie, folder, name] of [[owner, root, "Owner only"], [guest, join(root, "workspaces", String(guestId)), "Guest only"]]) {
    const [a, b] = await Promise.all([run(cookie), run(cookie)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const first = await a.json();
    expect(await b.json()).toEqual(first);
    expect(first.file).not.toContain("/");
    expect(first.file).toMatch(/\.db\.enc$/);
    const file = join(folder, "manual", first.file);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(isEncryptedBackupFile(file)).toBe(true);
    const decryptedPath = join(directory, `decrypted-${randomUUID()}.db`);
    await decryptBackupFile(file, decryptedPath);
    const copy = new DatabaseSync(decryptedPath, { readOnly: true });
    try {
      expect(copy.prepare("SELECT name FROM accounts").all()).toEqual([{ name }]);
      expect(copy.prepare("SELECT target FROM _aiw_backup").get()?.target).toBe(folder === root ? "workspace:1" : `workspace:${guestId}`);
    } finally { copy.close(); }
  }
  for (let i = 0; i < 15; i++) expect((await run(owner)).status).toBe(200);
  expect(readdirSync(join(root, "manual")).filter((file) => file.endsWith(".db.enc"))).toHaveLength(14);
  expect(readdirSync(root).filter((file) => file.endsWith(".db"))).toHaveLength(14);
  expect((await configTemplate(request("/api/settings/template"))).status).toBe(401);
  const template = await configTemplate(request("/api/settings/template", { cookie: guest }));
  expect(await template.text()).toBe(readFileSync(".env.example", "utf8"));
});

it("shows only the signed-in member's Codex models from the last eight Beijing dates", async () => {
  vi.stubEnv("AIW_CODEX_CONNECTOR_ENABLED", "true");
  vi.setSystemTime(new Date("2026-12-15T16:10:00.000Z"));
  await setLogin("owner", password);
  await setLogin("guest", password);
  const [owner, guest] = await Promise.all([cookieFor("owner"), cookieFor("guest")]);
  const path = "/api/codex-connector";
  const { token } = await (await manageConnector(request(path, {
    method: "POST", cookie: owner, body: { action: "issue", mode: "local" },
  }))).json();
  const row = (date: string, model: string) => ({
    date, model, requests: 2, inputTokens: 80, cachedInputTokens: 60, outputTokens: 20, reasoningOutputTokens: 0, totalTokens: 100,
  });
  const report: QuotaReport = {
    version: 1, mode: "local", eventId: randomUUID(), sampledAt: new Date().toISOString(),
    quota: { plan: "prolite", credits: null, limits: [] }, deviceId: "fixture-device",
    usage: [row("2026-12-08", "outside"), row("2026-12-09", "first"), row("2026-12-16", "today")],
  };
  const uploaded = await postQuota(new Request(origin + reportPath, {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(report),
  }));
  expect(uploaded.status).toBe(201);
  const read = async (cookie: string) => (await connectorState(request(path, { cookie }))).json();
  const result = await read(owner);
  expect(result.today).toBe("2026-12-16");
  expect(result.days).toMatchObject([
    { date: "2026-12-09", models: [{ model: "first" }] },
    { date: "2026-12-16", models: [{ model: "today", requests: 2, tokens: 100, inputTokens: 20, cacheReadTokens: 60, outputTokens: 20 }] },
  ]);
  expect(JSON.stringify(result)).not.toContain("fixture-device");
  expect((await read(guest)).days).toEqual([]);
});

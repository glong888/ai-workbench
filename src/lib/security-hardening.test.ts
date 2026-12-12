import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as adminUsersPost } from "@/app/api/admin/users/route";
import { POST as signIn } from "@/app/api/auth/login/route";
import { PATCH as editProfile } from "@/app/api/profile/route";
import { GET as teamUsage } from "@/app/api/team-usage/route";
import { GET as modelUsage } from "@/app/api/discover/model-usage/route";
import { closeDb, getDb } from "@/db/client";
import {
  closeIdentity,
  findWorkspaceUser,
  getIdentityDb,
  issueCodexConnector,
  issueWorkbuddyConnector,
  listWorkspaceUsers,
  login,
  setLogin,
  setUserDisabled,
  workspaceIds,
} from "@/db/identity";
import { createAccount, getCredential } from "@/db/repositories";
import { resolveSiteAiConfig, saveSiteAiConfig, normalizeSiteAiBaseUrl } from "@/db/site-ai";
import { submitSurveyResponse } from "@/db/survey";
import { saveUsageModels } from "@/db/usage-analytics";
import { fetchJson } from "@/lib/adapters/http";
import { decryptBackupBuffer, encryptBackupBuffer } from "@/lib/backup-crypto";
import { resolveClientIp } from "@/lib/client-ip";
import { decryptSecret, decryptSecretWithMeta, encryptSecret } from "@/lib/crypto";
import { scrubSensitiveForAi } from "@/lib/redact";
import { assertSafeFeedUrl } from "@/lib/rss";
import { todayInTimezone } from "@/lib/time";
import { ANALYTICS_TIMEZONE } from "@/lib/usage-analytics";
import { safeUrl } from "@/lib/validation";
import { inWorkspace, optionalWorkspaceId, workspaceId } from "@/lib/workspace";
import { readSafeBridgeJson } from "../../scripts/agy-quota-sync/sync.mjs";

const origin = "http://127.0.0.1:3100";
let tempDir = "";

function makeReq(path: string, options: { method?: string; cookie?: string; body?: object; headers?: Record<string, string> } = {}) {
  return new Request(`${origin}${path}`, {
    method: options.method ?? "GET",
    headers: {
      host: "127.0.0.1:3100",
      origin,
      "content-type": "application/json",
      ...(options.cookie ? { cookie: options.cookie } : {}),
      ...(options.headers ?? {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "aiw-hardening-"));
  vi.stubEnv("AIW_DATA_DIR", join(tempDir, "data"));
  vi.stubEnv("AIW_BACKUP_DIR", join(tempDir, "backups"));
  vi.stubEnv("AIW_MASTER_KEY", randomBytes(32).toString("base64"));
  closeDb();
  closeIdentity();
});

afterEach(() => {
  closeDb();
  closeIdentity();
  vi.unstubAllEnvs();
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

describe("Security hardening & encryption guarantees", () => {
  it("fails closed when workspaceId() is called outside inWorkspace()", () => {
    expect(optionalWorkspaceId()).toBeUndefined();
    expect(() => workspaceId()).toThrow("缺少工作区上下文");
    expect(inWorkspace(2, () => workspaceId())).toBe(2);
    expect(inWorkspace(2, () => optionalWorkspaceId())).toBe(2);
  });

  it("supports master key rotation via AIW_MASTER_KEY_PREVIOUS and scripts/rotate-key.ts, plus authenticated backup encryption", async () => {
    const oldKey = randomBytes(32).toString("base64");
    const newKey = randomBytes(32).toString("base64");
    const backupKeyOld = randomBytes(32).toString("base64");
    const backupKeyNew = randomBytes(32).toString("base64");

    vi.stubEnv("AIW_MASTER_KEY", oldKey);
    await setLogin("owner", "owner-secret-123");
    const oldCipher = encryptSecret("sk-rotate-me-1234");
    saveSiteAiConfig(1, {
      enabled: true,
      baseUrl: "https://relay.example.com/v1",
      apiKey: "sk-site-ai-old-9999",
      model: "deepseek-chat",
      dailyUserLimit: 20,
    });
    const accId = inWorkspace(1, () =>
      createAccount({
        name: "Rotate Relay",
        kind: "relay",
        adapter: "newapi",
        baseUrl: "https://relay.example.com",
        credential: "newapi-token-old-8888",
      }).id,
    );

    // Switch to new master key with old key in PREVIOUS -> decrypts transparently and flags usedPreviousKey=true.
    vi.stubEnv("AIW_MASTER_KEY", newKey);
    vi.stubEnv("AIW_MASTER_KEY_PREVIOUS", oldKey);
    expect(decryptSecretWithMeta(oldCipher)).toEqual({ plaintext: "sk-rotate-me-1234", usedPreviousKey: true });

    // Close DB handles and run scripts/rotate-key.ts to re-encrypt all DB secrets in place.
    closeDb();
    closeIdentity();
    execFileSync("node", ["--import=tsx", join(process.cwd(), "scripts/rotate-key.ts")], {
      env: {
        ...process.env,
        AIW_DATA_DIR: join(tempDir, "data"),
        AIW_MASTER_KEY: newKey,
        AIW_MASTER_KEY_PREVIOUS: oldKey,
      },
    });

    // After removing AIW_MASTER_KEY_PREVIOUS, both identity and workspace secrets still decrypt cleanly!
    vi.stubEnv("AIW_MASTER_KEY_PREVIOUS", "");
    expect(resolveSiteAiConfig().apiKey).toBe("sk-site-ai-old-9999");
    expect(inWorkspace(1, () => getCredential(accId)?.secret)).toBe("newapi-token-old-8888");
    expect(inWorkspace(1, () => getDb().prepare("SELECT key_version FROM credentials WHERE account_id = ?").get(accId)?.key_version)).toBe(2);

    // Backup encryption with dedicated key, tamper rejection, and key rotation fallback.
    vi.stubEnv("AIW_BACKUP_KEY", backupKeyOld);
    const payload = Buffer.from("SQLite format 3\0sensitive-test-payload", "utf8");
    const encrypted = encryptBackupBuffer(payload);
    expect(encrypted.includes(Buffer.from("sensitive-test-payload"))).toBe(false);

    // Tampering with either header or ciphertext must fail GCM authentication.
    const tamperedHeader = Buffer.from(encrypted);
    tamperedHeader[10] ^= 0xff;
    expect(() => decryptBackupBuffer(tamperedHeader)).toThrow("备份解密失败");
    const tamperedBody = Buffer.from(encrypted);
    tamperedBody[tamperedBody.length - 1] ^= 0x01;
    expect(() => decryptBackupBuffer(tamperedBody)).toThrow("备份解密失败");

    // Rotating backup key keeps old backups readable via AIW_BACKUP_KEY_PREVIOUS.
    vi.stubEnv("AIW_BACKUP_KEY", backupKeyNew);
    vi.stubEnv("AIW_BACKUP_KEY_PREVIOUS", backupKeyOld);
    expect(decryptBackupBuffer(encrypted).equals(payload)).toBe(true);
    expect(decryptSecret(encryptSecret("fresh-secret"))).toBe("fresh-secret");
  });

  it("enforces HTTPS on public URLs for safeUrl, normalizeSiteAiBaseUrl, and fetchJson unless private hosts are enabled", async () => {
    expect(() => safeUrl("http://relay.example.com")).toThrow("HTTPS");
    expect(safeUrl("https://relay.example.com/")).toBe("https://relay.example.com");
    expect(() => normalizeSiteAiBaseUrl("http://api.deepseek.com/v1")).toThrow("HTTPS");
    expect(normalizeSiteAiBaseUrl("https://api.deepseek.com/v1/")).toBe("https://api.deepseek.com/v1");
    await expect(fetchJson("http://8.8.8.8/api/status")).rejects.toThrow("HTTPS");

    // Enabling AIW_ALLOW_PRIVATE_HOSTS permits http only for workspace 1 (and admin site AI), never workspace 2.
    vi.stubEnv("AIW_ALLOW_PRIVATE_HOSTS", "true");
    expect(normalizeSiteAiBaseUrl("http://127.0.0.1:8000/v1")).toBe("http://127.0.0.1:8000/v1");
    expect(inWorkspace(1, () => safeUrl("http://192.168.1.10:3000"))).toBe("http://192.168.1.10:3000");
    expect(() => inWorkspace(2, () => safeUrl("http://relay.example.com"))).toThrow("HTTPS");
  });

  it("scrubs secrets, private keys, JWTs, URL tokens, emails, and phones locally before outbound AI calls", () => {
    const raw = [
      "Authorization: Bearer super_secret_token_123456",
      "Key: sk-ant-api03-abcdef1234567890",
      "WorkBuddy: aiw_wb_123456789012345678901234567890",
      "URL: https://admin:pass@relay.example/v1?api_key=mysecret123&ok=1#token=hashsecret",
      "JWT: eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdef1234567890",
      "Contact: alice@example.com / 13812345678",
      "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG\n-----END PRIVATE KEY-----",
    ].join("\n");

    const { text, redactedCount } = scrubSensitiveForAi(raw);
    expect(redactedCount).toBeGreaterThanOrEqual(7);
    expect(text).not.toContain("super_secret_token_123456");
    expect(text).not.toContain("sk-ant-api03");
    expect(text).not.toContain("aiw_wb_123456");
    expect(text).not.toContain("admin:pass");
    expect(text).not.toContain("mysecret123");
    expect(text).not.toContain("hashsecret");
    expect(text).not.toContain("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");
    expect(text).not.toContain("alice@example.com");
    expect(text).not.toContain("13812345678");
    expect(text).not.toContain("MIIEvQIBADANBgkqhkiG");
    expect(text).toContain("ok=1");
  });

  it("blocks private/loopback/metadata literal IPs in assertSafeFeedUrl even when AIW_FEED_PROXY_URL is set", async () => {
    vi.stubEnv("AIW_FEED_PROXY_URL", "http://127.0.0.1:7890");
    for (const bad of [
      "http://127.0.0.1:3100/api/health",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.1/feed.xml",
      "http://192.168.1.1/rss",
      "http://[::1]:3100/",
      "http://[::ffff:127.0.0.1]/",
      "http://2130706433/",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://service.internal/rss",
    ]) {
      await expect(assertSafeFeedUrl(bad)).rejects.toThrow(/非公网|禁止/);
    }
    await expect(assertSafeFeedUrl("https://openai.com/news/rss.xml")).resolves.toBeNull();
  });

  it("isolates login rate limits by trusted client IP and fixes survey ms-expiry & overwrite protection", async () => {
    await setLogin("owner", "owner-secret-123");

    // Proxy IP resolution ignores spoofable leftmost X-Forwarded-For and respects AIW_TRUST_PROXY.
    const spoofedReq = makeReq("/api/auth/login", {
      method: "POST",
      headers: { "x-forwarded-for": "9.9.9.9, 203.0.113.55" },
    });
    expect(resolveClientIp(spoofedReq)).toBeUndefined();
    vi.stubEnv("AIW_TRUST_PROXY", "true");
    expect(resolveClientIp(spoofedReq)).toBe("203.0.113.55");
    expect(resolveClientIp(makeReq("/api/auth/login", { headers: { "x-real-ip": "198.51.100.8", "x-forwarded-for": "9.9.9.9" } }))).toBe("198.51.100.8");

    // Attacker on 198.51.100.99 hammers 21 distinct unknown usernames -> blocked by per-IP bucket at 21st request.
    for (let i = 0; i < 20; i++) {
      const res = await signIn(makeReq("/api/auth/login", {
        method: "POST",
        headers: { "x-real-ip": "198.51.100.99" },
        body: { username: `ghost-${i}`, password: "wrong-password" },
      }));
      expect(res.status).toBe(401);
    }
    const blocked = await signIn(makeReq("/api/auth/login", {
      method: "POST",
      headers: { "x-real-ip": "198.51.100.99" },
      body: { username: "ghost-21", password: "wrong-password" },
    }));
    expect(blocked.status).toBe(429);

    // Legitimate user on a different IP is completely unaffected!
    const ok = await signIn(makeReq("/api/auth/login", {
      method: "POST",
      headers: { "x-real-ip": "203.0.113.10" },
      body: { username: "owner", password: "owner-secret-123" },
    }));
    expect(ok.status).toBe(200);

    // Survey rate limit survives a login attempt (ms expiry matches login_limits) and blocks cross-name overwrite.
    const t0 = Date.now();
    submitSurveyResponse({
      name: "林同学",
      studentId: "20240001",
      monthlySpend: "31_100",
      models: ["deepseek"],
      willingToMaintain: "yes",
      rateBucket: "203.0.113.77",
    }, t0);
    await login("owner", "owner-secret-123", { clientIp: "203.0.113.10" });
    const limitStillActive = getIdentityDb()
      .prepare("SELECT count, expires_at FROM login_limits WHERE bucket = ?")
      .get("survey:203.0.113.77") as { count?: number; expires_at?: number } | undefined;
    expect(limitStillActive?.count).toBe(1);
    expect(Number(limitStillActive?.expires_at)).toBeGreaterThan(t0);

    expect(() =>
      submitSurveyResponse({
        name: "冒名同学",
        studentId: "20240001",
        monthlySpend: "500_plus",
        models: ["claude"],
        willingToMaintain: "no",
        rateBucket: "203.0.113.77",
      }, t0 + 1000),
    ).toThrow(/一致的姓名/);
  }, 30_000);

  it("cleans up deleted user backups, excludes disabled users from worker/team, honors hideTeamSpend, and tightens file modes", async () => {
    const ownerId = await setLogin("owner", "owner-secret-123");
    const memberId = await setLogin("member", "member-secret-123");
    const today = todayInTimezone(ANALYTICS_TIMEZONE);

    // Prepare workspace DB + backup directory for member and spend data for both users.
    inWorkspace(memberId, () => {
      const acc = createAccount({ name: "Member Relay", kind: "relay", adapter: "sub2api" });
      const usage = { date: today, requests: 12, tokens: 1200, actualCost: 500_000_000, currency: "USD" };
      saveUsageModels(acc.id, today, usage, [{ ...usage, model: "fixture-model", inputTokens: 1000, outputTokens: 200, cacheCreationTokens: 0, cacheReadTokens: 0 }], today, new Date().toISOString());
    });
    const memberBackupDir = join(tempDir, "backups", "workspaces", String(memberId));
    mkdirSync(memberBackupDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(memberBackupDir, "workbench-20261207T030000Z-1.db.enc"), "encrypted-backup");

    // Verify 0700 dir and 0600 SQLite file permissions on POSIX.
    expect(statSync(join(tempDir, "data")).mode & 0o777).toBe(0o700);
    expect(statSync(join(tempDir, "data", "identity.db")).mode & 0o777).toBe(0o600);
    expect(statSync(join(tempDir, "data", "workspaces", String(memberId), "workbench.db")).mode & 0o777).toBe(0o600);

    const ownerLogin = await login("owner", "owner-secret-123");
    const memberLogin = await login("member", "member-secret-123");
    if (ownerLogin.status !== "ok" || memberLogin.status !== "ok") throw new Error("login failed");
    const ownerCookie = `aiw_session=${ownerLogin.token}`;
    const memberCookie = `aiw_session=${memberLogin.token}`;
    const board = async (cookie: string) => (await (await modelUsage(makeReq("/api/discover/model-usage?period=day", { cookie }))).json()).rows;
    expect((await board(ownerCookie))[0].costs).toEqual({ USD: 500_000_000 });
    const warmTeam = await (await teamUsage(makeReq("/api/team-usage?period=day", { cookie: ownerCookie }))).json();
    expect(warmTeam.users.find((u: { userId: number }) => u.userId === memberId).costs[0].knownTotal).toBe(500_000_000);

    // Member enables hideTeamSpend -> owner sees spendHidden=true & empty costs, while member still sees own costs & both see requests/tokens.
    const hideRes = await editProfile(makeReq("/api/profile", { method: "PATCH", cookie: memberCookie, body: { hideTeamSpend: true } }));
    expect(hideRes.status).toBe(200);
    expect((await board(memberCookie))[0].costs).toEqual({ USD: 500_000_000 });
    expect((await board(ownerCookie))[0]).toMatchObject({ requests: 12, costs: {}, members: [{ userId: memberId, costs: {} }], daily: [{ costs: {} }] });

    const ownerTeam = await (await teamUsage(makeReq("/api/team-usage?period=day", { cookie: ownerCookie }))).json();
    const memberRowForOwner = ownerTeam.users.find((u: { userId: number }) => u.userId === memberId);
    expect(memberRowForOwner).toMatchObject({ requests: 12, tokens: 1200, costs: [], spendHidden: true });

    const memberTeam = await (await teamUsage(makeReq("/api/team-usage?period=day", { cookie: memberCookie }))).json();
    const memberRowForSelf = memberTeam.users.find((u: { userId: number }) => u.userId === memberId);
    expect(memberRowForSelf.spendHidden).toBeUndefined();
    expect(memberRowForSelf.costs.length).toBeGreaterThan(0);

    // Disabling member excludes them from worker workspaceIds(), listWorkspaceUsers(), findWorkspaceUser(), and revokes connector tokens.
    issueCodexConnector(memberId, "local");
    issueWorkbuddyConnector(memberId, "local");
    setUserDisabled(memberId, true);
    expect(workspaceIds()).toEqual([ownerId]);
    expect(workspaceIds({ includeDisabled: true })).toEqual([ownerId, memberId]);
    expect(listWorkspaceUsers().map((u) => u.id)).toEqual([ownerId]);
    expect(findWorkspaceUser(memberId)).toBeNull();

    // Deleting member via admin API deletes BOTH data/workspaces/<id> AND backups/workspaces/<id>!
    const delRes = await adminUsersPost(makeReq("/api/admin/users", {
      method: "POST",
      cookie: ownerCookie,
      body: { action: "delete", userId: memberId, confirmUsername: "member" },
    }));
    expect(delRes.status).toBe(200);
    expect(existsSync(join(tempDir, "data", "workspaces", String(memberId)))).toBe(false);
    expect(existsSync(memberBackupDir)).toBe(false);
  });

  it("rejects symlinks and group/world-writable bridge files in agy-quota-sync readSafeBridgeJson", () => {
    const safeFile = join(tempDir, "safe-bridge.json");
    writeFileSync(safeFile, JSON.stringify({ quota: { gemini: { remainingPercent: 80 } } }), { mode: 0o600 });
    chmodSync(safeFile, 0o600);
    expect(readSafeBridgeJson(safeFile)).toEqual({ quota: { gemini: { remainingPercent: 80 } } });

    const writableFile = join(tempDir, "world-writable.json");
    writeFileSync(writableFile, JSON.stringify({ quota: { gemini: { remainingPercent: 1 } } }));
    chmodSync(writableFile, 0o666);
    expect(readSafeBridgeJson(writableFile)).toBeNull();

    const linkFile = join(tempDir, "symlink-bridge.json");
    symlinkSync(safeFile, linkFile);
    expect(readSafeBridgeJson(linkFile)).toBeNull();
  });
});

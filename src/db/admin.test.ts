import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  closeIdentity,
  createInviteToken,
  createUserByAdmin,
  deleteUserByAdmin,
  generateReadablePassword,
  inspectInviteToken,
  listAdminUsers,
  listInviteTokens,
  login,
  redeemInviteToken,
  revokeInviteToken,
  revokeUserSessions,
  sessionUser,
  setLogin,
  setUserDisabled,
} from "@/db/identity";

let tempDir = "";
const prevEnv: Record<string, string | undefined> = {};

beforeEach(async () => {
  prevEnv.AIW_DATA_DIR = process.env.AIW_DATA_DIR;
  prevEnv.AIW_MASTER_KEY = process.env.AIW_MASTER_KEY;
  tempDir = mkdtempSync(join(tmpdir(), "aiw-admin-"));
  process.env.AIW_DATA_DIR = tempDir;
  process.env.AIW_MASTER_KEY = randomBytes(32).toString("base64");
  closeIdentity();
  await setLogin("owner", "owner-pass-123");
});

afterEach(() => {
  vi.useRealTimers();
  closeIdentity();
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

describe("admin user management", () => {
  it("creates, lists, disables (revoking sessions & blocking login), re-enables, and deletes members safely", async () => {
    const generated = generateReadablePassword(12);
    expect(generated).toHaveLength(12);

    const alice = await createUserByAdmin({ username: "alice", password: generated, teamAlias: "小爱" });
    expect(alice.id).toBeGreaterThan(1);

    const signedIn = await login("alice", generated);
    expect(signedIn.status).toBe("ok");
    if (signedIn.status !== "ok") throw new Error("expected ok");
    expect(sessionUser(signedIn.token)?.username).toBe("alice");

    const list1 = listAdminUsers();
    expect(list1.find((u) => u.username === "alice")).toMatchObject({
      teamAlias: "小爱",
      disabledAt: null,
      activeSessions: 1,
    });

    // Disabling immediately invalidates active session and blocks new sign-in.
    setUserDisabled(alice.id, true);
    expect(sessionUser(signedIn.token)).toBeNull();
    expect((await login("alice", generated)).status).toBe("invalid");

    // Re-enabling allows login again.
    setUserDisabled(alice.id, false);
    const reSigned = await login("alice", generated);
    expect(reSigned.status).toBe("ok");
    if (reSigned.status !== "ok") throw new Error("expected ok");
    expect(revokeUserSessions(alice.id)).toBe(1);
    expect(sessionUser(reSigned.token)).toBeNull();

    // Cannot disable or delete user #1.
    expect(() => setUserDisabled(1, true)).toThrow(/站长/);
    expect(() => deleteUserByAdmin(1, "owner")).toThrow(/站长/);

    // Deleting requires matching username confirmation.
    expect(() => deleteUserByAdmin(alice.id, "wrong")).toThrow(/不一致/);
    deleteUserByAdmin(alice.id, "alice");
    expect(listAdminUsers().some((u) => u.username === "alice")).toBe(false);
  });
});

describe("invite link lifecycle", () => {
  it("redeems valid invite atomically, auto-creates session, and rejects exhausted/expired/revoked tokens", async () => {
    const now = Date.parse("2026-12-04T02:00:00Z");
    vi.setSystemTime(now + 1000);
    const { token, invite } = createInviteToken(1, { note: "给前端同学", maxUses: 1, ttlHours: 24 }, now);
    expect(invite.status).toBe("active");
    expect(inspectInviteToken(token, now)).toMatchObject({ valid: true, remainingUses: 1, note: "给前端同学" });

    const redeemed = await redeemInviteToken(token, { username: "bob", password: "bob-password-123", teamAlias: "大博" }, now + 1000);
    expect(redeemed.status).toBe("ok");
    if (redeemed.status !== "ok") throw new Error("expected ok");
    expect(sessionUser(redeemed.sessionToken)).toMatchObject({ username: "bob", teamAlias: "大博" });

    // Second use of a 1-use invite must fail.
    expect(inspectInviteToken(token, now + 2000)).toMatchObject({ valid: false, status: "exhausted", remainingUses: 0 });
    const second = await redeemInviteToken(token, { username: "charlie", password: "charlie-password-123" }, now + 2000);
    expect(second.status).toBe("invalid_invite");

    // Revoked invite fails.
    const { token: revToken, invite: revInvite } = createInviteToken(1, { note: "撤销测试", maxUses: 5, ttlHours: 24 }, now);
    expect(revokeInviteToken(revInvite.id)).toBe(true);
    expect(inspectInviteToken(revToken, now + 1000)).toMatchObject({ valid: false, status: "revoked" });

    // Expired invite fails.
    const { token: expToken } = createInviteToken(1, { note: "过期测试", maxUses: 2, ttlHours: 1 }, now);
    expect(inspectInviteToken(expToken, now + 2 * 3_600_000)).toMatchObject({ valid: false, status: "expired" });
    expect(listInviteTokens(now).length).toBe(3);
  });

  it("explains username space errors clearly without burning rate-limit quota and reports exact wait time when rate-limited", async () => {
    const now = Date.parse("2026-12-04T03:00:00Z");
    const { token } = createInviteToken(1, { note: "体验测试", maxUses: 1, ttlHours: 24 }, now);

    // Repeating username-with-space typos 20 times must NEVER trigger rate limit.
    for (let i = 0; i < 20; i += 1) {
      const bad = await redeemInviteToken(token, { username: "zhang san", password: "valid-password-123" }, now + i * 1000);
      expect(bad.status).toBe("username");
      if (bad.status !== "ok") {
        expect(bad.message).toContain("空格");
        expect(bad.message).toContain("zhangsan");
      }
    }

    // Chinese username explains where to put Chinese nickname.
    const cn = await redeemInviteToken(token, { username: "张三丰", password: "valid-password-123" }, now + 25_000);
    expect(cn.status).toBe("username");
    if (cn.status !== "ok") expect(cn.message).toContain("团队显示代号");

    // Valid username still succeeds immediately on the same token.
    const ok = await redeemInviteToken(token, { username: "zhangsan", password: "valid-password-123", teamAlias: "张三" }, now + 30_000);
    expect(ok.status).toBe("ok");

    // Brute-forcing an invalid token DOES hit rate limit and reports exact retryAfterSeconds.
    let limitedResult: Awaited<ReturnType<typeof redeemInviteToken>> | null = null;
    for (let i = 0; i < 20; i += 1) {
      const res = await redeemInviteToken("invalid-token-123456789012345", { username: "tester1", password: "valid-password-123" }, now + 40_000 + i * 100);
      if (res.status === "limited") {
        limitedResult = res;
        break;
      }
    }
    expect(limitedResult?.status).toBe("limited");
    if (limitedResult?.status === "limited") {
      expect(limitedResult.retryAfterSeconds).toBeGreaterThan(0);
      expect(limitedResult.retryAfterSeconds).toBeLessThanOrEqual(300);
      expect(limitedResult.message).toMatch(/\d+\s*(分|秒)/);
    }
  });
});

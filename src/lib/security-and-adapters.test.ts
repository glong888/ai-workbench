import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as signIn } from "@/app/api/auth/login/route";
import { GET as health } from "@/app/api/health/route";
import { GET as teamUsage } from "@/app/api/team-usage/route";
import { closeDb, getDb } from "@/db/client";
import { closeIdentity, setLogin } from "@/db/identity";
import { readLibrary, readSharedEntry } from "@/db/library";
import { GlmCodingAdapter } from "@/lib/adapters/glmcoding";
import { fetchJson, fetchJsonExternal } from "@/lib/adapters/http";
import { NewApiAdapter } from "@/lib/adapters/newapi";
import { OpenCodeGoAdapter } from "@/lib/adapters/opencodego";
import { decryptBackupFile, isEncryptedBackupFile } from "@/lib/backup-crypto";
import type { Account } from "@/lib/types";
import { assertSameOrigin, SameOriginError } from "@/lib/validation";
import { inWorkspace } from "@/lib/workspace";

vi.mock("@/lib/adapters/http", { spy: true });

const origin = "http://127.0.0.1:3100";
let dir: string;

function loginReq(username: string, password: string) {
  return new Request(`${origin}/api/auth/login`, {
    method: "POST",
    headers: { host: "127.0.0.1:3100", origin, "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aiw-sec-adapters-"));
  vi.stubEnv("AIW_DATA_DIR", dir);
});

afterEach(() => {
  closeDb();
  closeIdentity();
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe("Login rate-limit isolation, proxy trust, lazy workspaces, adapters, and backup/restore scripts", () => {
  it("prevents zero-lockout username enumeration and prevents locked-account spam from draining global login quota", async () => {
    await setLogin("alice", "fixture-password-1");
    await setLogin("bob", "fixture-password-2");

    // Exhaust 8 attempts on a nonexistent username; 9th attempt is 429.
    for (let i = 0; i < 8; i++) {
      expect((await signIn(loginReq("ghost-one", "wrong-pass"))).status).toBe(401);
    }
    expect((await signIn(loginReq("ghost-one", "wrong-pass"))).status).toBe(429);

    // Another nonexistent username is NOT pre-exhausted (no shared "unknown" bucket oracle!).
    expect((await signIn(loginReq("ghost-two", "wrong-pass"))).status).toBe(401);

    // Hammer the already-locked bucket 70 times (> global limit 60/min): must NOT drain global bucket!
    for (let i = 0; i < 70; i++) {
      expect((await signIn(loginReq("ghost-one", "wrong-pass"))).status).toBe(429);
    }

    // Valid users can still log in without being DoSed.
    expect((await signIn(loginReq("alice", "fixture-password-1"))).status).toBe(200);
    expect((await signIn(loginReq("bob", "fixture-password-2"))).status).toBe(200);
  }, 20_000);

  it("ignores X-Forwarded-Proto unless AIW_TRUST_PROXY=true", () => {
    const req = new Request("http://workbench.example/api/accounts", {
      method: "POST",
      headers: {
        host: "workbench.example",
        origin: "https://workbench.example",
        "x-forwarded-proto": "https",
      },
    });
    expect(() => assertSameOrigin(req)).toThrow(SameOriginError);

    vi.stubEnv("AIW_TRUST_PROXY", "true");
    expect(() => assertSameOrigin(req)).not.toThrow();
  });

  it("avoids initializing unused workspace DBs across team-usage, library, and O(1) shared entry lookups", async () => {
    await setLogin("owner", "fixture-password-1");
    const unusedId = await setLogin("never-logged-in", "fixture-password-2");
    const cookie = (await signIn(loginReq("owner", "fixture-password-1"))).headers.get("set-cookie")!.split(";")[0];

    // Insert a legacy published entry directly in workspace 1 to test one-time backfill to published_shares.
    const legacyId = randomUUID();
    inWorkspace(1, () => {
      getDb().prepare(`INSERT INTO library_entries(id, kind, title, body, url, tags, tool, version, license, published_at, updated_at)
        VALUES (?, 'prompt', 'Legacy Share', 'Hello', '', '', '', '', '', '2026-11-20T00:00:00Z', '2026-11-20T00:00:00Z')`).run(legacyId);
    });

    const teamRes = await teamUsage(new Request(`${origin}/api/team-usage`, { headers: { cookie } }));
    expect(teamRes.status).toBe(200);
    expect(inWorkspace(1, () => readLibrary("all", "team"))).toHaveLength(1);
    expect(inWorkspace(1, () => readSharedEntry(legacyId))).toMatchObject({ id: legacyId, title: "Legacy Share" });
    expect(inWorkspace(1, () => readSharedEntry(randomUUID()))).toBeNull();

    // The unused workspace DB file must NEVER have been created.
    expect(existsSync(join(dir, "workspaces", String(unusedId), "workbench.db"))).toBe(false);

    // Health check passes with both DBs healthy.
    expect((await health()).status).toBe(200);
  });

  it("forces official endpoints for GLM/OpenCodeGo regardless of baseUrl and validates NewAPI/OpenCodeGo payloads", async () => {
    const extMock = vi.mocked(fetchJsonExternal);
    const customMock = vi.mocked(fetchJson);

    // GlmCodingAdapter ignores polluted baseUrl and never calls fetchJson.
    extMock.mockResolvedValueOnce({
      status: 200,
      data: { code: 200, success: true, data: { level: "pro", limits: [{ type: "TOKENS_LIMIT", unit: 3, number: 5, percentage: 10 }] } },
    });
    await new GlmCodingAdapter().fetchUsage({ baseUrl: "https://attacker.example" }, "glm-secret");
    expect(customMock).not.toHaveBeenCalled();
    expect(extMock).toHaveBeenCalledWith("https://open.bigmodel.cn/api/monitor/usage/quota/limit", expect.anything());

    // OpenCodeGoAdapter ignores polluted baseUrl and rejects non-object JSON safely.
    const fakeAccount = { baseUrl: "https://attacker.example" } as Account;
    extMock.mockResolvedValueOnce({ status: 200, data: null });
    await expect(new OpenCodeGoAdapter().fetchUsage(fakeAccount, "go-secret")).rejects.toThrow("响应格式不符合预期");
    expect(customMock).not.toHaveBeenCalled();

    extMock.mockResolvedValueOnce({ status: 200, data: { usage: { rolling: { percent: 25 }, weekly: { percent: 40 }, monthly: { percent: 10 } } } });
    const goResult = await new OpenCodeGoAdapter().fetchUsage(fakeAccount, "go-secret");
    expect(goResult).toMatchObject({ rollingPercent: 25, weeklyPercent: 40, planRemainingQuota: 90 });

    // NewApiAdapter handles millisecond next_reset_time and rejects invalid timestamps cleanly.
    customMock
      .mockResolvedValueOnce({ status: 200, data: { success: true, data: { quota_per_unit: 500000 } } })
      .mockResolvedValueOnce({ status: 200, data: { success: true, data: { quota: 1000, used_quota: 200 } } })
      .mockResolvedValueOnce({ status: 200, data: { success: true, data: { quota: 50 } } })
      .mockResolvedValueOnce({
        status: 200,
        data: {
          success: true,
          data: {
            reset_at: 1e20, // invalid huge timestamp -> must return null, not throw RangeError
            subscriptions: [
              { subscription: { amount_total: 1000, amount_used: 250, next_reset_time: 1795002362844 } },
            ],
          },
        },
      });
    const newapiResult = await new NewApiAdapter().fetchUsage({ baseUrl: "https://relay.example" } as Account, "secret-token");
    expect(newapiResult.planRemainingQuota).toBe(750);
    expect(newapiResult.planResetAt).toBe(new Date(1795002362844).toISOString());
  });

  it("encrypts backups in backup.sh, restores both encrypted and legacy snapshots in restore.sh, preserves WAL in pre-restore backup, and prunes portably", async () => {
    const repoRoot = process.cwd();
    const dataDir = join(dir, "data");
    const backupDir = join(dir, "backups");
    const callerDir = join(dir, "caller");
    const masterKey = randomBytes(32).toString("base64");
    const backupKey = randomBytes(32).toString("base64");
    vi.stubEnv("AIW_MASTER_KEY", masterKey);
    vi.stubEnv("AIW_BACKUP_KEY", backupKey);
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(backupDir, { recursive: true });
    mkdirSync(callerDir, { recursive: true });

    // Stay isolated even on a developer machine running a real instance.
    for (const executable of ["systemctl", "pgrep"]) {
      writeFileSync(join(callerDir, executable), '#!/bin/sh\necho called >> "$AIW_DATA_DIR/service-calls"\nexit 1\n', { mode: 0o700 });
    }
    vi.stubEnv("AIW_DATA_DIR", dataDir);
    const scriptEnv = {
      ...process.env, PATH: callerDir + ":" + process.env.PATH,
      AIW_BACKUP_DIR: backupDir,
      AIW_ALLOW_PLAINTEXT_BACKUP: "false",
    };
    const script = (name: string, ...args: string[]) => execFileSync("bash", [join(repoRoot, "scripts", name), ...args], {
      cwd: callerDir, env: scriptEnv, stdio: "pipe", encoding: "utf8",
    });
    expect(() => script("backup.sh")).toThrow(/no databases/);
    await setLogin("owner", "test-fixture-password");
    inWorkspace(1, getDb);
    inWorkspace(2, () => getDb().exec("CREATE TABLE notes (v TEXT); INSERT INTO notes VALUES ('member');"));
    closeIdentity();
    closeDb();
    // Create a WAL-mode DB with an active uncheckpointed write.
    const liveDbPath = join(dataDir, "workbench.db");
    const liveDb = new DatabaseSync(liveDbPath);
    liveDb.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE notes (v TEXT); INSERT INTO notes VALUES ('from-wal');");
    expect(existsSync(`${liveDbPath}-wal`)).toBe(true);

    // Run backup.sh with 15 existing older backup files to verify portable retention keeps 14 and produces encrypted .db.enc.
    for (let i = 1; i <= 15; i++) {
      writeFileSync(join(backupDir, `workbench-202601${String(i).padStart(2, "0")}T030000Z-1.db`), "old");
    }
    script("backup.sh");
    const retained = readdirSync(backupDir).filter((f) => f.startsWith("workbench-") && (f.endsWith(".db") || f.endsWith(".db.enc")));
    expect(retained).toHaveLength(14);
    const encName = retained.find((f) => f.endsWith(".db.enc"));
    expect(encName).toBeDefined();
    const encPath = join(backupDir, encName!);
    expect(statSync(encPath).mode & 0o777).toBe(0o600);
    expect(isEncryptedBackupFile(encPath)).toBe(true);
    expect(statSync(liveDbPath).mode & 0o777).toBe(0o600);

    // Create a clean backup file in callerDir to restore using a RELATIVE path.
    const restoreSource = join(callerDir, "snapshot.db");
    liveDb.prepare("VACUUM INTO ?").run(restoreSource);
    const snap = new DatabaseSync(restoreSource);
    snap.exec("UPDATE notes SET v = 'restored-value'");
    snap.close();

    writeFileSync(join(callerDir, "empty.db"), "");
    expect(() => script("restore.sh", "empty.db", "workbench")).toThrow();
    const bad = new DatabaseSync(join(callerDir, "broken-links.db"));
    bad.exec("PRAGMA foreign_keys = OFF; CREATE TABLE notes (v TEXT);");
    bad.close();
    liveDb.prepare("VACUUM INTO ?").run(join(callerDir, "orphan.db"));
    const orphan = new DatabaseSync(join(callerDir, "orphan.db"));
    orphan.exec("PRAGMA foreign_keys = OFF; INSERT INTO usage_daily(account_id, usage_date, updated_at) VALUES (9876,'2026-12-01','2026-12-01')");
    orphan.close();
    expect(() => script("restore.sh", "orphan.db", "workbench")).toThrow(/外键/);
    expect(() => script("restore.sh", "broken-links.db", "workbench")).toThrow(/不匹配/);
    const identityPath = join(backupDir, readdirSync(backupDir).find(name => name.startsWith("identity-"))!);
    expect(() => script("restore.sh", identityPath, "workbench")).toThrow(/不匹配/);
    expect(() => script("restore.sh", encPath, "identity")).toThrow(/不匹配/);
    expect(() => script("restore.sh", encPath, "workspace:2")).toThrow(/来源与恢复目标/);
    expect(() => script("restore.sh", "snapshot.db")).toThrow(/明确指定/);
    expect(script("restore.sh", identityPath, "identity", "--dry-run")).toContain("identity");
    expect(existsSync(join(dataDir, "service-calls"))).toBe(false);
    expect(liveDb.prepare("SELECT v FROM notes").get()?.v).toBe("from-wal");
    script("restore.sh", "snapshot.db", "workbench");
    liveDb.close();

    // Verify encrypted pre-restore safety backup captured the WAL transaction ('from-wal') with 0600 permissions!
    const preBackupName = readdirSync(dataDir).find((f) => f.startsWith("workbench.db.before-restore-") && f.endsWith(".db.enc"));
    expect(preBackupName).toBeDefined();
    const preBackupPath = join(dataDir, preBackupName!);
    expect(statSync(preBackupPath).mode & 0o777).toBe(0o600);
    expect(isEncryptedBackupFile(preBackupPath)).toBe(true);
    const preDecryptedPath = join(callerDir, "pre-decrypted.db");
    await decryptBackupFile(preBackupPath, preDecryptedPath);
    const preCopy = new DatabaseSync(preDecryptedPath, { readOnly: true });
    expect(preCopy.prepare("SELECT v FROM notes").all()).toEqual([{ v: "from-wal" }]);
    preCopy.close();

    // Verify restored DB has 'restored-value' and 0600 permissions!
    expect(statSync(liveDbPath).mode & 0o777).toBe(0o600);
    const restored = new DatabaseSync(liveDbPath, { readOnly: true });
    expect(restored.prepare("SELECT v FROM notes").all()).toEqual([{ v: "restored-value" }]);
    restored.close();

    // An encrypted member backup can be restored only to its own workspace.
    const memberDir = join(backupDir, "workspaces", "2");
    const memberPath = join(memberDir, readdirSync(memberDir).find(name => name.endsWith(".db.enc"))!);
    script("restore.sh", memberPath, "workspace:2");
    const ws2 = new DatabaseSync(join(dataDir, "workspaces", "2", "workbench.db"), { readOnly: true });
    expect(ws2.prepare("SELECT v FROM notes").all()).toEqual([{ v: "member" }]);
    expect(ws2.prepare("SELECT name FROM sqlite_schema WHERE name = '_aiw_backup'").get()).toBeUndefined();
    ws2.close();

    // Corrupt backup must fail integrity check without creating a stray workspace directory.
    writeFileSync(join(callerDir, "corrupt.db"), "not-a-sqlite-file");
    expect(() => execFileSync("bash", [join(repoRoot, "scripts/restore.sh"), "corrupt.db", "workspace:99"], {
      cwd: callerDir,
      env: scriptEnv,
      stdio: "pipe",
    })).toThrow();
    expect(existsSync(join(dataDir, "workspaces", "99"))).toBe(false);
  }, 45_000);

  it("blocks SSRF private/loopback/link-local/CGNAT/IPv6 targets and scopes AIW_ALLOW_PRIVATE_HOSTS to workspace 1 only", async () => {
    vi.mocked(fetchJson).mockRestore();
    const blockedUrls = [
      "http://localhost:3100/api/health",
      "http://sub.localhost/api",
      "http://printer.local/api",
      "http://127.0.0.1:8080/v1",
      "http://10.0.0.1/v1",
      "http://172.16.0.1/v1",
      "http://192.168.1.1/v1",
      "http://169.254.169.254/latest/meta-data/",
      "http://100.64.0.1/v1",
      "http://[::1]:3100/v1",
      "http://[::ffff:127.0.0.1]/v1",
      "http://[fc00::1]/v1",
      "file:///etc/passwd",
    ];
    for (const url of blockedUrls) {
      await expect(fetchJson(url)).rejects.toThrow();
    }

    // Even with AIW_ALLOW_PRIVATE_HOSTS=true, workspace 2 MUST still reject private hosts!
    vi.stubEnv("AIW_ALLOW_PRIVATE_HOSTS", "true");
    await inWorkspace(2, async () => {
      await expect(fetchJson("http://127.0.0.1:3100/api/health")).rejects.toThrow(/非公网地址/);
      await expect(fetchJson("http://localhost:3100/api/health")).rejects.toThrow(/禁止访问/);
    });
  });
});
